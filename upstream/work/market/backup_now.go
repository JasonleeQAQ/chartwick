package market

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

// What the backup sources leave out is the present: Sina's daily lists of US
// stocks end with the day before, its 5-minute bars of the S&P 500 come half an
// hour late. This file puts the running session at their end, from the same
// quote the watchlist shows or from fresher minutes, and keeps account of what
// is late or missing, so that the chart can say so.
//
// The rule for every join: a price only goes into the bar of the time it was
// traded at, and a bar is only made of prices of its own session. A source that
// answers with an old session, with nothing or with zeros adds nothing.

const (
	quoteAge   = 5 * time.Second // how old a quote may be to stand for the price now
	minutesAge = 4 * time.Second
	histAge    = time.Minute
	daysAge    = 10 * time.Minute
	opensAge   = time.Hour // of the bars that tell how the days before today began
)

// backupNow is what the copies of a Backup share of its last answers.
type backupNow struct {
	mu     sync.Mutex
	kept   map[string]*keptAnswer
	quotes map[string]sessionQuote
	notes  map[string]backupNote
	ranges map[string]*seenRanges // by symbol, backup_ranges.go; nil for none, see NoRanges

	refused time.Time // see Refused
}

type keptAnswer struct {
	mu   sync.Mutex
	at   time.Time
	used time.Time
	v    any
}

func newBackupNow() *backupNow {
	return &backupNow{kept: map[string]*keptAnswer{}, quotes: map[string]sessionQuote{}, notes: map[string]backupNote{}, ranges: map[string]*seenRanges{}}
}

// keptMost bounds the answers kept: a list of days takes some 300 KB.
const keptMost = 300

// makeRoom lets go of what was not used for long, and of the least used in any
// case. The caller holds n.mu.
func (n *backupNow) makeRoom(now time.Time) {
	if len(n.kept) < keptMost {
		return
	}
	oldest := ""
	for key, x := range n.kept {
		if now.Sub(x.used) > 15*time.Minute {
			delete(n.kept, key)
		} else if o := n.kept[oldest]; o == nil || x.used.Before(o.used) {
			oldest = key
		}
	}
	if len(n.kept) >= keptMost {
		delete(n.kept, oldest)
	}
}

func (b Backup) time() time.Time {
	if b.Clock != nil {
		return b.Clock()
	}
	return time.Now()
}

// kept is ask's answer, or its last one while that is younger than age: a chart
// asks every few seconds, for lists that change once a day. Those who want the
// same at once wait for one request. What it gives is shared: not to be changed.
func kept[T any](b Backup, key string, age time.Duration, ask func() (T, error)) (T, error) {
	if b.now == nil {
		return ask()
	}
	now := b.time()
	b.now.mu.Lock()
	k := b.now.kept[key]
	if k == nil {
		b.now.makeRoom(now)
		k = &keptAnswer{}
		b.now.kept[key] = k
	}
	k.used = now
	b.now.mu.Unlock()

	k.mu.Lock()
	defer k.mu.Unlock()
	if got, ok := k.v.(T); ok && b.time().Sub(k.at) < age {
		return got, nil
	}
	got, err := ask()
	if err == nil {
		k.v, k.at = got, b.time()
	}
	return got, err
}

// A sessionQuote is a price with what its source says of the session it is of.
type sessionQuote struct {
	Ticker           // Open is the close before the session
	day        int64 // midnight of the session's day on the market's clock, 0 unknown
	o, h, l, v float64
	got        time.Time
	source     string
}

// whole is whether q has the prices a bar takes.
func (q sessionQuote) whole() bool {
	for _, p := range []float64{q.Last, q.o, q.h, q.l} {
		if !(p > 0) || math.IsInf(p, 0) {
			return false
		}
	}
	return q.day != 0
}

func (q sessionQuote) bar() Bar {
	return Bar{T: q.day, O: q.o, H: max(q.h, q.o, q.Last), L: min(q.l, q.o, q.Last), C: q.Last, V: q.v}
}

// remember keeps q for the charts. One traded before the last one known is not
// news: sources take turns when one of them fails.
func (b Backup) remember(q sessionQuote) sessionQuote {
	if b.now == nil {
		return q
	}
	q.got = b.time()
	if q.At > q.got.Add(2*time.Minute).UnixMilli() {
		q.At = 0 // no trade is of the future: the source's clock is not to be read so
	}
	b.now.mu.Lock()
	defer b.now.mu.Unlock()
	old, ok := b.now.quotes[q.Symbol]
	if ok && q.At > 0 && q.At < old.At {
		old.got = q.got
		b.now.quotes[q.Symbol] = old
		return old
	}
	b.now.see(old, q)
	b.now.quotes[q.Symbol] = q
	return q
}

func (b Backup) known(id string) (sessionQuote, bool) {
	if b.now == nil {
		return sessionQuote{}, false
	}
	b.now.mu.Lock()
	defer b.now.mu.Unlock()
	q, ok := b.now.quotes[id]
	return q, ok
}

// session is the quote of m as the watchlist has it, asked for if that is old.
func (b Backup) session(ctx context.Context, m backupMarket) (sessionQuote, error) {
	if q, ok := b.known(m.id); ok && b.time().Sub(q.got) < quoteAge {
		return q, nil
	}
	return kept(b, "quote "+m.id, quoteAge, func() (sessionQuote, error) {
		got, err := b.sessions(ctx, []backupMarket{m})
		if len(got) != 1 {
			return sessionQuote{}, cmp.Or(err, fmt.Errorf("backup %s: no quote", m.id))
		}
		return got[0], nil
	})
}

// midnight is when the day holding t begins on loc's clock.
func midnight(t time.Time, loc *time.Location) int64 {
	d := t.In(loc)
	return time.Date(d.Year(), d.Month(), d.Day(), 0, 0, 0, 0, loc).UnixMilli()
}

// nextDay is the midnight days after the one at t.
func nextDay(t int64, days int, loc *time.Location) int64 {
	d := time.UnixMilli(t).In(loc)
	return time.Date(d.Year(), d.Month(), d.Day()+days, 0, 0, 0, 0, loc).UnixMilli()
}

// futureDay is the trading day of a CME contract at t: it begins at 18:00 the
// evening before; 0 while the market is closed for the weekend.
func futureDay(t time.Time) int64 {
	d := t.In(newYork)
	if d.Hour() >= 18 {
		d = time.Date(d.Year(), d.Month(), d.Day()+1, 0, 0, 0, 0, newYork)
	}
	if wd := d.Weekday(); wd == time.Saturday || wd == time.Sunday {
		return 0
	}
	return midnight(d, newYork)
}

// sinaSession reads one hq.sinajs.cn field list with the session it is of.
func (b Backup) sinaSession(m backupMarket, f []string) (sessionQuote, bool) {
	t, ok := sinaTicker(m.id, f)
	if !ok {
		return sessionQuote{}, false
	}
	q := sessionQuote{Ticker: t, source: "Sina"}
	switch {
	case len(f) >= 27: // gb_aapl: open, high, low at 5, volume at 10, the last regular trade's minute at 25
		q.o, q.h, q.l, q.v = backupNum(f[5]), backupNum(f[6]), backupNum(f[7]), backupNum(f[10])
		if at, ok := sinaUSTime(f[25], b.time()); ok {
			q.At, q.day = at.UnixMilli(), midnight(at, newYork)
		}
		if IsUSStock(m.id) {
			q.Volume, q.Ext = q.v, sinaExtended(f, b.time())
		}
	case len(f) >= 17: // a currency pair: its day is Sina's own, left alone
	case len(f) >= 13: // hf_NQ: high, low at 4, 5, Beijing's time and date at 6, 12, open at 8
		q.o, q.h, q.l = backupNum(f[8]), backupNum(f[4]), backupNum(f[5])
		if at, err := time.ParseInLocation("2006-01-02 15:04:05", f[12]+" "+f[6], shanghai); err == nil {
			q.At, q.day = at.UnixMilli(), futureDay(at)
		}
	}
	return q, true
}

// sinaExtended is the price before or after the regular hours of a gb_ line:
// at 21, its minute at 24. The line keeps it when those hours are over, and the
// one of the evening through the next morning: it counts in its own hours only.
func sinaExtended(f []string, now time.Time) ExtQuote {
	s, from, to, ok := USExtended(now.UnixMilli())
	price := backupNum(f[21])
	at, known := sinaUSTime(f[24], now)
	if !ok || !known || !(price > 0) || at.UnixMilli() < from || at.UnixMilli() >= to || at.After(now.Add(2*time.Minute)) {
		return ExtQuote{}
	}
	return ExtQuote{Session: s, Price: price, Base: backupNum(f[1]), At: at.UnixMilli()}
}

// sinaUSTime reads "Dec 22 11:12AM EST", which leaves out the year: the latest
// that is not to come.
func sinaUSTime(s string, now time.Time) (time.Time, bool) {
	f := strings.Fields(s)
	if len(f) < 3 {
		return time.Time{}, false
	}
	y := now.In(newYork).Year()
	for _, y := range []int{y + 1, y, y - 1} {
		t, err := time.ParseInLocation("2006 Jan 2 03:04PM", strconv.Itoa(y)+" "+strings.Join(f[:3], " "), newYork)
		if err == nil && !t.After(now.Add(24*time.Hour)) {
			return t, true
		}
	}
	return time.Time{}, false
}

// naverIndex is an index's page: the price, its time and the session's prices.
type naverIndex struct {
	naverQuote
	Open   looseNum `json:"openPriceRaw"`
	High   looseNum `json:"highPriceRaw"`
	Low    looseNum `json:"lowPriceRaw"`
	Volume looseNum `json:"accumulatedTradingVolumeRaw"`
}

func (b Backup) naverSession(ctx context.Context, m backupMarket) (sessionQuote, error) {
	body, err := b.get(ctx, "https://api.stock.naver.com/index/"+url.PathEscape(m.code)+"/basic", naverRef)
	if err != nil {
		return sessionQuote{}, fmt.Errorf("naver %s: %w", m.code, err)
	}
	var r naverIndex
	if err := json.Unmarshal(body, &r); err != nil {
		return sessionQuote{}, fmt.Errorf("naver %s: %w", m.code, err)
	}
	q, ok := r.session(m)
	if !ok {
		return sessionQuote{}, fmt.Errorf("naver %s: no price", m.code)
	}
	return q, nil
}

func (r naverIndex) session(m backupMarket) (sessionQuote, bool) {
	t, ok := r.ticker(m.id)
	if !ok {
		return sessionQuote{}, false
	}
	q := sessionQuote{Ticker: t, o: r.Open.f(), h: r.High.f(), l: r.Low.f(), v: r.Volume.f(), source: "Naver"}
	if at, err := time.Parse(time.RFC3339, r.LocalTradedAt); err == nil {
		q.At, q.day = at.UnixMilli(), midnight(at, m.loc)
	}
	return q, true
}

// sinaSessions are the quotes of several markets of Sina's in one request.
func (b Backup) sinaSessions(ctx context.Context, by map[string]backupMarket) ([]sessionQuote, error) {
	codes := make([]string, 0, len(by))
	for code := range by {
		codes = append(codes, code)
	}
	sortStrings(codes)
	body, err := b.get(ctx, "https://hq.sinajs.cn/list="+strings.Join(codes, ","), sinaRef)
	if err != nil {
		return nil, fmt.Errorf("sina quotes: %w", err)
	}
	var out []sessionQuote
	for _, ln := range strings.Split(gbkText(body), "\n") {
		f := sinaLine.FindStringSubmatch(strings.TrimSpace(ln))
		if len(f) != 3 {
			continue
		}
		m, ok := by[f[1]]
		if !ok {
			continue
		}
		if q, ok := b.sinaSession(m, strings.Split(f[2], ",")); ok {
			out = append(out, q)
		}
	}
	return out, nil
}

// indexSession is an index's quote from Naver, New York's from Sina when Naver
// does not answer.
func (b Backup) indexSession(ctx context.Context, m backupMarket) (sessionQuote, error) {
	q, err := b.naverSession(ctx, m)
	if err == nil || sinaIndices[m.id] == "" || ctx.Err() != nil {
		return q, err
	}
	got, serr := b.sinaSessions(ctx, map[string]backupMarket{sinaIndices[m.id]: m})
	if serr != nil || len(got) != 1 {
		return q, errors.Join(err, serr)
	}
	return got[0], nil
}

// A backupNote is what was found about a market's bars when they were last read.
type backupNote struct {
	source  string
	at      int64 // up to when they tell the prices, Unix ms, 0 unknown
	missing bool  // the running session is not there
	// tradesFrom is the first bar whose open, high and low are sure, Unix ms, 0
	// where all are as good as the source has them.
	tradesFrom int64
}

func (b Backup) note(id, kind string, n backupNote) {
	if b.now == nil {
		return
	}
	b.now.mu.Lock()
	defer b.now.mu.Unlock()
	b.now.notes[id+" "+kind] = n
}

// BackupFeed is what the backup knows of a market's data as it gives them.
type BackupFeed struct {
	Source string        // "Sina", "Naver + Sina"
	Delay  time.Duration // behind the market: the source's own delay and what was found on top
	// Missing is whether the running session has no bar.
	Missing bool
	// TradesFrom is when the opens, highs and lows of the bars begin to be those
	// of the trades, Unix ms: before, they are of the closes of the minutes. 0
	// where that is not so.
	TradesFrom int64
	// OnePrice is whether the bars are of one price a minute, their highs too low
	// and their lows too high, and RangesFrom the day from which on the prices
	// between were seen, Unix ms, 0 none.
	OnePrice   bool
	RangesFrom int64
	// Smoothed is whether the prices are made by the source and no trades, as
	// Sina's of futures are within the day: off the tick, and mostly outside of
	// bid and ask. The closes of days are trades.
	Smoothed bool
}

// delay is how far behind the market a source always tells the prices of m.
func (m backupMarket) delay() time.Duration {
	switch {
	case m.id == "CBOE:VIX":
		return 15 * time.Minute
	case m.kind == backupNaverIndex, strings.HasPrefix(m.id, "TSE:"):
		in, _ := InstrumentOf(m.id)
		return in.Delay
	}
	return 0
}

// Feed tells where the bars of interval come from now and how late they are;
// interval "" is the quote's.
func (b Backup) Feed(id, interval string) (BackupFeed, bool) {
	m, ok := backupMarketOf(id)
	if !ok {
		return BackupFeed{}, false
	}
	f := BackupFeed{Source: "Naver", Delay: m.delay()}
	if m.kind == backupUS || m.kind == backupFuture || m.kind == backupFX {
		f.Source = "Sina"
	}
	if b.now == nil {
		return f, true
	}
	b.now.mu.Lock()
	defer b.now.mu.Unlock()
	q, quoted := b.now.quotes[id]
	if quoted && q.source != "" {
		f.Source = q.source
	}
	iv, ok := ParseInterval(interval)
	f.Smoothed = m.kind == backupFuture && (!ok || iv.Intraday())
	if !ok {
		return f, true
	}
	kind := "days"
	if iv.Intraday() {
		kind = "minutes"
		if f.OnePrice = OnePrice(id); f.OnePrice && b.now.ranges[id] != nil {
			f.RangesFrom = b.now.ranges[id].Since
		}
	}
	n, ok := b.now.notes[id+" "+kind]
	if !ok {
		return f, true
	}
	f.Source, f.Missing = n.source, n.missing
	if kind == "minutes" && iv.Ms()%300_000 == 0 { // the shorter are made of minutes
		f.TradesFrom = n.tradesFrom
	}
	// Late is what ends well before the last trade the quote knows of.
	traded := q.At
	if m.newYork() && traded > 0 {
		traded = lastTraded(traded)
	}
	if late := time.Duration(traded-n.at) * time.Millisecond; quoted && kind == "minutes" && n.at > 0 && traded > 0 && late >= 3*time.Minute {
		f.Delay += late
	}
	return f, true
}

// lastTraded is at while New York trades, else the close before it: an index is
// told again for up to an hour after the close, and its minutes end there.
func lastTraded(at int64) int64 {
	if open, closes, ok := USSessionOf(at); ok && at >= open && at <= closes {
		return at
	}
	return LastUSClose(at)
}

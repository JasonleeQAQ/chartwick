package market

import (
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
)

// Around an opening the source of an index can tell prices of the session before
// under the new date: all of them, or its close as the open, the high, the low and
// the last price, or that close alone beside a range that is right already. None of
// them may get into a bar. So the prices of a session are its own only two minutes
// after the first that were good: paid after the opening, with a high above the
// low, moving, and neither the prices of the session before nor its close. One that
// is not good starts the two minutes again. While the prices of the session before
// are not known none can be told from them, and none is good.

// settles is how long the prices of a session must have been good before one of
// them is noted.
const settles = 2 * minuteMs

// sourcesApart is how far two sources' highs or lows of a session may be apart.
const sourcesApart = 3e-4

// toldPrices are the open, the high, the low and the last price of a session.
type toldPrices [4]float64

func (q sessionQuote) prices() toldPrices { return toldPrices{q.o, q.h, q.l, q.Last} }

func (t toldPrices) none() bool { return t == toldPrices{} }

// alike is whether at least two of a session's open, high and low are those of
// the one before. One alone can be so by chance: the VIX has two decimals.
func alike(told, before toldPrices) bool {
	n := 0
	for i := range 3 {
		if within(told[i], before[i], 1e-6) {
			n++
		}
	}
	return n >= 2
}

// What is made of a quote, as the log of an opening says it.
const (
	judgedOver    = "of a session that is over"
	judgedEmpty   = "no range yet"
	judgedOld     = "the prices of the last session"
	judgedClose   = "the close of the last session"
	judgedStill   = "not moving yet"
	judgedUnknown = "the last session is not known"
	judgedWaiting = "waiting"
	judgedSettled = "settled"
)

// opens is when the session of an index opens on the day holding t, Unix ms, on
// its market's clock, false on a day without one. Only New York's holidays are known.
func (m backupMarket) opens(t int64) (int64, bool) {
	in, ok := InstrumentOf(m.id)
	if !ok || m.loc == nil {
		return 0, false
	}
	d := time.UnixMilli(t).In(m.loc)
	if w := d.Weekday(); w == time.Saturday || w == time.Sunday {
		return 0, false
	}
	from := int(in.Opens / time.Minute)
	if _, _, _, trades := CalendarOf(m.id).Cut(d, from, max(from, 16*60)); !trades {
		return 0, false
	}
	return time.Date(d.Year(), d.Month(), d.Day(), 0, from, 0, 0, m.loc).UnixMilli(), true
}

// FirstPrice is when the first price of an index's session comes on the day holding
// t: at its opening, or later where the source has none before (Instrument.First).
func FirstPrice(id string, t int64) (int64, bool) {
	m, ok := backupMarketOf(id)
	if !ok || m.kind != backupNaverIndex {
		return 0, false
	}
	opens, ok := m.opens(t)
	if in, _ := InstrumentOf(id); ok && in.First > in.Opens {
		opens += (in.First - in.Opens).Milliseconds()
	}
	return opens, ok
}

// before is the midnight of the last day with a session before the one at day.
func (m backupMarket) before(day int64) int64 {
	for range 10 {
		day = nextDay(day, -1, m.loc)
		if _, ok := m.opens(day); ok {
			break
		}
	}
	return day
}

// judge says whether the prices of q, the quote after old, are those of the session
// of its day, and keeps account of it.
func (s *seenRanges) judge(m backupMarket, old, q sessionQuote) string {
	if q.At <= 0 || q.day == 0 {
		return judgedEmpty
	}
	ranged := q.whole() && q.h > q.l
	opens, trades := m.opens(q.day)
	begun := trades && q.paid() >= opens
	if !begun || q.day < midnight(q.got, m.loc) {
		// The last prices of the last session. Under the date of a day without one, or
		// not yet, they only stand for prices that were not told under their own.
		day := q.day
		if !begun {
			day = m.before(day)
		}
		if ranged && (day > s.Day || day == s.Day && begun) {
			if day > s.Day {
				s.begin(m, day)
			}
			s.Told, s.By = q.prices(), q.source
		}
		return judgedOver
	}
	if q.day < s.Day {
		return judgedOver
	}

	told, before := q.prices(), s.Before
	if q.day > s.Day {
		before = s.last(m, q.day)
	}
	not := ""
	switch {
	case !ranged:
		not = judgedEmpty
	case alike(told, before):
		not = judgedOld
	case told[3] == before[3] && !(q.day == s.Day && s.Settled): // later on it is a price like any other
		not = judgedClose
	}
	if not != "" {
		if q.day == s.Day {
			s.wait()
		}
		return not
	}
	moved := old.day == q.day && old.source == q.source && old.paid() >= opens && old.whole() && old.h > old.l && old.prices() != told
	if q.day > s.Day {
		if !moved {
			return judgedStill
		}
		s.begin(m, q.day)
	}
	if s.By != "" && s.By != q.source {
		s.wait()
		if q.source == "Naver" { // whose range is of now: another's highs may be a point off
			s.takeBack(q.h*(1+sourcesApart), q.l*(1-sourcesApart))
		}
	} else if !s.Told.none() && (told[0] != s.Told[0] || told[1] < s.Told[1] || told[2] > s.Told[2]) {
		s.takeBack(q.h, q.l)
	}
	s.Told, s.By = told, q.source
	if s.Before.none() {
		s.wait()
		return judgedUnknown
	}
	if s.Start == 0 {
		if !moved {
			s.wait()
			return judgedStill
		}
		s.Start = q.paid()
	}
	if s.Settled = q.paid() >= s.Start+settles; !s.Settled {
		return judgedWaiting
	}
	if s.From == 0 {
		s.From = q.got.UnixMilli()
	}
	return judgedSettled
}

// last are the prices of the session before the one of day, a later one than the
// newest known; none if one between them was not seen.
func (s *seenRanges) last(m backupMarket, day int64) toldPrices {
	if skipped(m.id, s.Day, day) {
		return toldPrices{}
	}
	return s.Told
}

// begin has the session of day follow on the newest known.
func (s *seenRanges) begin(m backupMarket, day int64) {
	if !s.well() || skipped(m.id, s.Day, day) {
		s.Since = 0
	}
	if s.From > 0 {
		s.Days = append(s.Days[max(len(s.Days)-daysKept+1, 0):], seenDay{Day: s.Day, From: s.From, H: s.Told[1], L: s.Told[2]})
	}
	s.Before = s.last(m, day)
	s.Prev, s.Day = s.Day, day
	s.Mins = slices.DeleteFunc(s.Mins, func(r minuteRange) bool { return r.T < s.Prev })
	s.Back = slices.DeleteFunc(s.Back, func(t int64) bool { return t < s.Prev })
	s.Told, s.By, s.From, s.Seen, s.All = toldPrices{}, "", 0, 0, 0
	s.wait()
}

// A seenDay is a session whose prices were known to be its own from From on, and its
// range as it was told last.
type seenDay struct {
	Day  int64   `json:"day"`
	From int64   `json:"from"`
	H    float64 `json:"h"`
	L    float64 `json:"l"`
}

// daysKept is how many of them are: more than a host keeps minutes of.
const daysKept = 200

// SessionSeen is the session of an index that holds t, Unix ms: from when on, by our
// clock, its prices were known to be its own, 0 never, and its high and low as they
// were told last. A host that keeps bars can tell from it which of them may have a
// price of another session.
func (b Backup) SessionSeen(id string, t int64) (from int64, high, low float64) {
	m, ok := backupMarketOf(id)
	if b.now == nil || !ok || m.loc == nil {
		return 0, 0, 0
	}
	day := midnight(time.UnixMilli(t), m.loc)
	b.now.mu.Lock()
	defer b.now.mu.Unlock()
	s := b.now.ranges[id]
	if s == nil {
		return 0, 0, 0
	}
	if s.Day == day {
		return s.From, s.Told[1], s.Told[2]
	}
	if i := slices.IndexFunc(s.Days, func(d seenDay) bool { return d.Day == day }); i >= 0 {
		return s.Days[i].From, s.Days[i].H, s.Days[i].L
	}
	return 0, 0, 0
}

// wait starts the two minutes again.
func (s *seenRanges) wait() { s.Start, s.Settled = 0, false }

// skipped is whether a day of trading lies between two, midnight each, of which
// nothing was seen. Only New York's holidays are known.
func skipped(id string, from, to int64) bool {
	m, ok := backupMarketOf(id)
	if !ok || CalendarOf(id) == "" || m.loc == nil {
		return false
	}
	return m.before(to) > from
}

// WantsLast is whether the prices of the session before today's are not known,
// though a quote asked for now may tell them.
func (b Backup) WantsLast(id string) bool {
	m, ok := backupMarketOf(id)
	if b.now == nil || !ok || m.kind != backupNaverIndex {
		return false
	}
	today := midnight(b.time(), m.loc)
	b.now.mu.Lock()
	defer b.now.mu.Unlock()
	if b.now.ranges == nil {
		return false
	}
	s := b.now.ranges[id]
	return s == nil || s.Day < today && s.last(m, today).none()
}

// A ToldSession is what the source of an index said of its session last, and what
// was made of it.
type ToldSession struct {
	At, Got               int64 // the source's time and ours, Unix ms
	Open, High, Low, Last float64
	Source, Judged        string
	Good                  bool // its prices are those of its session, as far as can be told
}

// ToldSession asks no one.
func (b Backup) ToldSession(id string) (ToldSession, bool) {
	if b.now == nil {
		return ToldSession{}, false
	}
	b.now.mu.Lock()
	defer b.now.mu.Unlock()
	q, ok := b.now.quotes[id]
	s := b.now.ranges[id]
	if !ok || s == nil {
		return ToldSession{}, false
	}
	return ToldSession{
		At: q.At, Got: q.got.UnixMilli(), Open: q.o, High: q.h, Low: q.l, Last: q.Last, Source: q.source,
		Judged: s.judged, Good: s.judged == judgedWaiting || s.judged == judgedSettled,
	}, true
}

// ofIndices is whether u is asked for the prices of indices, or is at a host that is.
// Sina's and Tencent's answer for shares too, and may refuse those alone.
func ofIndices(u *url.URL) bool {
	switch u.Host {
	case "polling.finance.naver.com", "api.stock.naver.com":
		return true
	case "hq.sinajs.cn":
		for _, code := range sinaIndices {
			if strings.Contains(u.Path, code) {
				return true
			}
		}
	}
	return strings.Contains(u.Path, "/UsMinute/") && strings.HasPrefix(u.Query().Get("code"), "us.")
}

// answered notes a refusal of one of them.
func (b Backup) answered(u *url.URL, status int) {
	if b.now == nil || status != http.StatusForbidden && status != http.StatusTooManyRequests || !ofIndices(u) {
		return
	}
	b.now.mu.Lock()
	defer b.now.mu.Unlock()
	b.now.refused = b.time()
}

// Refused is when a host last refused to answer for the prices of indices, zero for
// never.
func (b Backup) Refused() time.Time {
	if b.now == nil {
		return time.Time{}
	}
	b.now.mu.Lock()
	defer b.now.mu.Unlock()
	return b.now.refused
}

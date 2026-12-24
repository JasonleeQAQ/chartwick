// Package markets keeps one table of the largest US stocks for the pages that
// compare them: the screener and the heatmap. It is read in few requests, only
// while someone looks, and kept on disk.
package markets

import (
	"cmp"
	"context"
	"errors"
	"log"
	"maps"
	"net/url"
	"slices"
	"sync"
	"time"

	"candle/market"

	"chartwick/internal/provider"
)

const (
	// Most is how many stocks the table has, the largest by market value:
	// eight requests a round.
	Most = 1500

	openAge    = 5 * time.Minute  // of a price while the exchanges are open
	settle     = 20 * time.Minute // after the close until the prices are the day's last
	allTraded  = 2 * time.Hour    // and until the volumes are whole: half an hour after it some lack a third
	factsAge   = 15 * time.Minute
	rankAge    = 7 * 24 * time.Hour
	incomeAge  = 7 * 24 * time.Hour
	rest       = time.Hour // for a source that failed, doubled each time
	restMost   = 12 * time.Hour
	retry      = 2 * time.Minute // for one that gave no answer at all, doubled each time up to rest
	batchPause = 6 * time.Second
	extraMost  = 300
)

// Quote is a stock's numbers with when they were read.
type Quote struct {
	market.StockQuote
	Got int64 // Unix ms
	// ExtBase is the regular price that was read together with ExtPrice.
	ExtBase float64 `json:",omitempty"`
}

// Config configures a Store.
type Config struct {
	Source Source
	Dir    string
	Now    func() time.Time // nil for the real clock
	// Watchlist are the symbols of the owner's lists: those that are stocks are
	// in the table whatever their size.
	Watchlist func() []string
	// Stocks makes this the table of the funds, beside that of the stocks: both
	// are read from the same hosts, by turns, and a refusal is of both.
	Stocks *Store
	// PerShare is what a stock earned a share by the company's own list of
	// filings, in today's shares; false when it is not known. May be nil.
	PerShare func(ctx context.Context, symbol string) (PerShare, bool)
	// Reported is what a stock earned a share in the last four quarters by a
	// source that is neither the filings nor the quotes, and how many of the
	// four are known; false when it does not answer. May be nil.
	Reported func(ctx context.Context, symbol string) (sum float64, quarters int, ok bool)
	// Reports are for the columns of what the companies report and pay; nil for
	// a table without them.
	Reports Reports
	// Index has the days of the S&P 500 that are over, for beta. May be nil.
	Index func(ctx context.Context) ([]provider.Bar, error)
	// Pause is the time between two requests to a source, below 0 for none.
	Pause time.Duration
}

// Store has the table.
type Store struct {
	src   Source
	twin  *Store        // the stocks' table, of the funds' one
	turn  chan struct{} // has room for the one that asks for quotes
	dir   string
	name  string // of the file
	now   func() time.Time
	watch func() []string
	pause time.Duration

	perShare func(context.Context, string) (PerShare, bool)
	reported func(context.Context, string) (float64, int, bool)
	index    func(context.Context) ([]provider.Bar, error)

	ctx  context.Context
	stop context.CancelFunc
	wg   sync.WaitGroup

	disk    sync.Mutex    // held while a state is written
	listing sync.Mutex    // held while the list is read
	asking  chan struct{} // full while one symbol is asked for by itself

	mu       sync.Mutex
	kept     kept
	listed   map[string]Listed
	order    []string // all that are listed, about by size
	extra    map[string]Quote
	step     chan struct{} // closed when something was read or a run ended
	busy     bool
	filing   bool // the earnings and the numbers of shares are being read
	counting bool // the second numbers of shares are

	days   *daily  // nil when the source has none
	papers *papers // nil without Reports

	beats    beats
	trails   map[string]*trail // the stocks that are followed
	trailing bool              // their quotes are being read
}

// kept is what is on disk.
type kept struct {
	Quotes   map[string]Quote    `json:"quotes"`
	Ranked   []string            `json:"ranked"`             // the table, the largest first
	RankAt   int64               `json:"rankAt"`             // Unix ms, when all that are listed were last compared
	SweptTo  int                 `json:"sweptTo"`            // how many of them a comparison that did not end has read
	Round    int64               `json:"round"`              // Unix ms, when the prices were last read from end to end
	ExtRound int64               `json:"extRound,omitempty"` // the same of those outside the regular hours
	Earned   map[int]Earned      `json:"earned"`
	FiledAt  int64               `json:"earnedAt"` // Unix ms; filedAt was that of the net income alone
	Shown    map[string]PerShare `json:"shown,omitempty"`
	Told     map[string]Told     `json:"told,omitempty"`
	Shares   map[int]Filed       `json:"shares"`
	SharesAt int64               `json:"sharesAt"`
	Counts   map[string]Count    `json:"counts"`
	Down     map[string]Outage   `json:"down"`
}

// Outage is a source that failed and is left alone.
type Outage struct {
	Until int64 `json:"until"` // Unix ms
	Times int   `json:"times"`
}

const (
	quotesDown = "quotes"
	filedDown  = "filings"
	listDown   = "list"
	countsDown = "counts"
)

// Open reads what is kept in dir.
func Open(c Config) (*Store, error) {
	if c.Now == nil {
		c.Now = time.Now
	}
	if c.Watchlist == nil {
		c.Watchlist = func() []string { return nil }
	}
	if c.Pause == 0 {
		c.Pause = batchPause
	}
	name, turn := stocksFile, make(chan struct{}, 1)
	if c.Stocks != nil {
		name, turn = fundsFile, c.Stocks.turn
	}
	k, err := readKept(c.Dir, name)
	if err != nil {
		return nil, err
	}
	ctx, stop := context.WithCancel(context.Background())
	s := &Store{
		src: c.Source, twin: c.Stocks, turn: turn, name: name, dir: c.Dir, now: c.Now, watch: c.Watchlist, pause: max(c.Pause, 0),
		perShare: c.PerShare, reported: c.Reported, index: c.Index,
		ctx: ctx, stop: stop, kept: k, extra: map[string]Quote{}, step: make(chan struct{}), asking: make(chan struct{}, 1),
	}
	s.openDays(c.Source)
	if s.twin == nil {
		s.openSheets(c.Reports)
	}
	return s, nil
}

// Close ends what is running.
func (s *Store) Close() {
	s.stop()
	s.wg.Wait()
}

// fresh is whether a price read at got, Unix ms, is still what a new one would
// be about: during the regular hours for age, after them until the next ones,
// but for one more reading when the volumes are whole.
func fresh(got int64, now time.Time, age time.Duration) bool {
	t := now.UnixMilli()
	if open, closes, ok := market.USSessionOf(t); ok && t >= open && t < closes+settle.Milliseconds() {
		return t-got < age.Milliseconds()
	}
	last := market.LastUSClose(t)
	if t >= last+allTraded.Milliseconds() {
		return got >= last+allTraded.Milliseconds()
	}
	return got >= last+settle.Milliseconds()
}

func (s *Store) down(what string, now time.Time) bool {
	return now.UnixMilli() < s.outage(what).Until
}

// outage is when what is asked again. The caller holds s.mu; the stocks' table
// never waits for that of the funds.
func (s *Store) outage(what string) Outage {
	if s.twin != nil {
		s.twin.mu.Lock()
		defer s.twin.mu.Unlock()
		return s.twin.kept.Down[what]
	}
	return s.kept.Down[what]
}

// failed leaves a source alone, longer each time.
func (s *Store) failed(what string, err error) {
	if s.ctx.Err() != nil {
		return
	}
	if s.twin != nil {
		s.twin.failed(what, err)
		s.twin.write()
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	o := s.kept.Down[what]
	wait := waitAfter(err, o.Times)
	s.kept.Down[what] = Outage{Until: s.now().Add(wait).UnixMilli(), Times: o.Times + 1}
	log.Printf("markets %s err=%v next=%s", what, err, wait)
}

// waitAfter is restAfter, but short when nobody refused: the way there failed.
func waitAfter(err error, times int) time.Duration {
	if none := new(url.Error); errors.As(err, &none) {
		return min(retry<<min(max(times, 0), 8), rest)
	}
	return restAfter(times)
}

// restAfter is how long a source is left alone that has refused so many times
// before. The number may come from a file: nothing below 0 is shifted by.
func restAfter(times int) time.Duration { return min(rest<<min(max(times, 0), 8), restMost) }

func (s *Store) works(what string) {
	if s.twin != nil {
		s.twin.works(what)
		return
	}
	s.mu.Lock()
	delete(s.kept.Down, what)
	s.mu.Unlock()
}

// told wakes those who wait for something to show.
func (s *Store) told() {
	close(s.step)
	s.step = make(chan struct{})
}

// look starts a run when the table is old: someone wants to see it.
func (s *Store) look() { s.lookFor(false) }

// lookFor is look, with ext for the prices outside the regular hours too.
func (s *Store) lookFor(ext bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	due := !fresh(s.kept.Round, now, openAge) || now.UnixMilli()-s.kept.RankAt > rankAge.Milliseconds()
	ext = ext && !due && s.kept.extDue(now)
	if !s.busy && (due || ext) && !s.down(quotesDown, now) && (s.listed != nil || !s.down(listDown, now)) && s.ctx.Err() == nil {
		s.busy = true
		s.wg.Go(func() { s.run(ext) })
	}
	if s.twin == nil {
		s.file(now)
		s.count(now)
	}
}

// file reads the filings' earnings and numbers of shares when they are old.
// The caller holds s.mu.
func (s *Store) file(now time.Time) {
	old := func(at int64) bool { return now.UnixMilli()-at >= incomeAge.Milliseconds() }
	earnings, shares := old(s.kept.FiledAt), old(s.kept.SharesAt)
	if s.filing || !earnings && !shares || s.down(filedDown, now) || s.ctx.Err() != nil {
		return
	}
	s.filing = true
	s.wg.Go(func() {
		err := s.readFilings(earnings, shares)
		if err != nil {
			s.failed(filedDown, err)
		} else {
			s.works(filedDown)
		}
		s.mu.Lock()
		s.filing = false
		s.told()
		s.mu.Unlock()
		s.write()
	})
}

// readFilings keeps what was read before a refusal.
func (s *Store) readFilings(earnings, shares bool) error {
	if earnings {
		got, err := s.src.Earnings(s.ctx)
		if err != nil {
			return err
		}
		s.mu.Lock()
		s.kept.Earned, s.kept.FiledAt = got, s.now().UnixMilli()
		s.told()
		s.mu.Unlock()
	}
	if shares {
		got, err := s.src.Shares(s.ctx)
		if err != nil {
			return err
		}
		s.mu.Lock()
		s.kept.Shares, s.kept.SharesAt = got, s.now().UnixMilli()
		s.mu.Unlock()
	}
	return nil
}

func (s *Store) run(ext bool) {
	err := s.refresh(ext)
	if err != nil && !errors.Is(err, errResting) && !s.listFails() {
		s.failed(quotesDown, err)
	}
	s.mu.Lock()
	s.busy = false
	s.told()
	s.mu.Unlock()
	s.write()
}

// listFails is whether a run ended for want of the list, which has a rest of its own.
func (s *Store) listFails() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.listed == nil
}

// refresh reads the table's quotes, with ext only what they say of the hours
// outside the regular ones.
func (s *Store) refresh(ext bool) error {
	if s.resting() {
		return errResting
	}
	if err := s.readList(); err != nil {
		return err
	}
	s.mu.Lock()
	compare := !ext && s.now().UnixMilli()-s.kept.RankAt > rankAge.Milliseconds()
	symbols, from := s.wanted(s.kept.Ranked), 0
	if compare {
		symbols, from = s.wanted(s.order), s.kept.SweptTo
		if from >= len(symbols) {
			from = 0
		}
	}
	s.mu.Unlock()
	began := s.now().UnixMilli()
	for i := from; i < len(symbols); i += market.StockBatch {
		got, err := s.batch(symbols[i:min(i+market.StockBatch, len(symbols))], i > from)
		if err != nil {
			return err
		}
		s.mu.Lock()
		if ext {
			s.takeExt(got)
		} else {
			s.take(got)
		}
		if compare {
			s.kept.SweptTo = i + market.StockBatch
			s.rank()
		}
		s.told()
		s.mu.Unlock()
	}
	s.works(quotesDown) // not before: a source may answer once and refuse the next
	s.mu.Lock()
	defer s.mu.Unlock()
	if compare {
		s.kept.RankAt, s.kept.SweptTo = began, 0
	}
	s.kept.ExtRound = began
	if ext {
		return nil
	}
	s.kept.Round = began
	s.drop()
	return nil
}

// batch asks for a few quotes. The tables take turns with every batch, so that
// one that is opened need not wait until the whole of another has been read.
func (s *Store) batch(symbols []string, pause bool) ([]market.StockQuote, error) {
	select {
	case s.turn <- struct{}{}:
		defer func() { <-s.turn }()
	case <-s.ctx.Done():
		return nil, s.ctx.Err()
	}
	if s.resting() { // refused while this waited
		return nil, errResting
	}
	if pause && !s.sleep() {
		return nil, s.ctx.Err()
	}
	ctx, cancel := context.WithTimeout(s.ctx, 30*time.Second)
	defer cancel()
	return s.src.Quotes(ctx, symbols)
}

func (s *Store) sleep() bool {
	select {
	case <-s.ctx.Done():
		return false
	case <-time.After(s.pause):
		return true
	}
}

var errResting = errors.New("failed lately")

// resting is whether the quotes were refused while this waited for its turn.
func (s *Store) resting() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.down(quotesDown, s.now())
}

// readList has the source's list of stocks read, once.
func (s *Store) readList() error {
	s.listing.Lock()
	defer s.listing.Unlock()
	s.mu.Lock()
	have, down := s.listed != nil, s.down(listDown, s.now())
	s.mu.Unlock()
	if have {
		return nil
	}
	if down {
		return errResting
	}
	read := s.src.Stocks
	if s.twin != nil {
		read = s.src.Funds
	}
	list, err := read(s.ctx)
	if err != nil {
		s.failed(listDown, err)
		return err
	}
	s.works(listDown)
	listed := make(map[string]Listed, len(list))
	order := make([]string, 0, len(list))
	for _, l := range list {
		if _, twice := listed[l.Symbol]; !twice {
			order = append(order, l.Symbol)
		}
		listed[l.Symbol] = l
	}
	rank := func(symbol string) int { return cmp.Or(classes()[codeOf(symbol)].rank, 1<<20) }
	slices.SortStableFunc(order, func(a, b string) int { return cmp.Compare(rank(a), rank(b)) })
	s.mu.Lock()
	s.listed, s.order = listed, order
	s.mu.Unlock()
	return nil
}

// Name is what symbol is listed as, "" when it is not; the list is read when it
// is not at hand yet.
func (s *Store) Name(symbol string) (string, error) {
	if err := s.readList(); err != nil {
		return "", err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.listed[symbol].Name, nil
}

// wanted is list with the stocks of the watchlist in front, those that are not
// in it. The caller holds s.mu.
func (s *Store) wanted(list []string) []string {
	in := make(map[string]bool, len(list))
	for _, sym := range list {
		in[sym] = true
	}
	var own []string
	for _, sym := range s.watch() {
		if _, ok := s.listed[sym]; ok && !in[sym] {
			in[sym] = true
			own = append(own, sym)
		}
	}
	return slices.Concat(own, list)
}

func (s *Store) take(got []market.StockQuote) {
	now := s.now().UnixMilli()
	for _, q := range got {
		s.kept.Quotes[q.Symbol] = Quote{StockQuote: q, Got: now, ExtBase: q.Price}
		s.beats.add(s.kept.Quotes[q.Symbol])
	}
}

// rank makes the table of the largest that are known.
func (s *Store) rank() {
	all := slices.Collect(maps.Keys(s.kept.Quotes))
	all = slices.DeleteFunc(all, func(sym string) bool { _, ok := s.listed[sym]; return !ok || s.weight(s.kept.Quotes[sym]) <= 0 })
	slices.SortFunc(all, func(a, b string) int {
		return cmp.Or(cmp.Compare(s.weight(s.kept.Quotes[b]), s.weight(s.kept.Quotes[a])), cmp.Compare(a, b))
	})
	s.kept.Ranked = slices.Clone(all[:min(len(all), Most)])
}

// drop lets go of the quotes that are not of the table.
func (s *Store) drop() {
	in := map[string]bool{}
	for _, sym := range s.wanted(s.kept.Ranked) {
		in[sym] = true
	}
	maps.DeleteFunc(s.kept.Quotes, func(sym string, _ Quote) bool { return !in[sym] })
	s.beats.drop(in)
	maps.DeleteFunc(s.kept.Counts, func(sym string, _ Count) bool { return !in[sym] })
}

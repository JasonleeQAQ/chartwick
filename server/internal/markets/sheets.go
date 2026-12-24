package markets

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"math"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"chartwick/internal/company"
	"chartwick/internal/events"
	"chartwick/internal/fsutil"
)

// Reports tells the table what a stock's company reported and handed out.
type Reports interface {
	// Report is company.ErrNone for one that files nothing that can be read,
	// company.ErrRefused when the source does not want to be asked.
	Report(ctx context.Context, symbol string) (Report, error)
	// Dividends are those announced, and those of the last weeks, of all stocks.
	Dividends(ctx context.Context) []Dividend
}

// Report is the newest figures of a company and the dividends of a stock.
type Report struct {
	Figures company.Latest
	// Handed is nil when no source told.
	Handed *events.Handed
}

// Dividend is one of the calendar.
type Dividend struct {
	Symbol, Ex string
	Amount     float64 // in dollars, 0 for not known
}

const (
	sheetsPause = 15 * time.Second // between two companies
	sheetsIdle  = 5 * time.Minute
	sheetsRest  = 24 * time.Hour // after a refusal
	sheetsRetry = time.Hour      // when no answer came
	sheetsSoon  = time.Hour      // between two looks at the calendar
	// A company is read again when the frames know of a newer quarter, and
	// after so many days in any case: dividends come without a report.
	sheetAgain = 40
	newerAgain = 3
	noneAgain  = 30
	partAgain  = 7
	// splitOff is how far the number of shares may go before it is a split.
	splitOff  = 1.2
	sheetMost = 64 << 10 // bytes of a file
)

// papers keeps the figures of the companies in the table, read one at a time.
type papers struct {
	src   Reports
	dir   string
	began time.Time

	mu      sync.Mutex
	sheets  map[string]*sheet // none is changed once it is in here
	soon    map[string]soon
	soonAt  time.Time
	state   daysState
	running bool
	wake    chan struct{}        // there may be something to read now
	failed  map[string]time.Time // what could not be read, and when

	disk sync.Mutex
}

// soon is what the calendar has of a stock.
type soon struct {
	next string           // the next ex-date
	paid []events.Payment // the past ones
}

// openSheets reads what is kept and goes on with it.
func (s *Store) openSheets(src Reports) {
	if src == nil {
		return
	}
	p := &papers{src: src, dir: filepath.Join(s.dir, "sheets"), began: s.now(), wake: make(chan struct{}, 1), sheets: map[string]*sheet{}, soon: map[string]soon{}, failed: map[string]time.Time{}}
	if err := os.MkdirAll(p.dir, 0o700); err != nil {
		log.Printf("warn markets sheets err=%v", err)
		return
	}
	now := s.now()
	if err := readJSON(filepath.Join(p.dir, daysStateFile), &p.state); err != nil {
		p.state = daysState{}
	}
	p.state.Until = min(p.state.Until, now.Add(sheetsRest).UnixMilli())
	files, _ := os.ReadDir(p.dir)
	for _, f := range files {
		code, ok := strings.CutSuffix(f.Name(), ".sheet.json")
		if info, err := f.Info(); !ok || err != nil || info.Size() > sheetMost {
			continue
		}
		x := &sheet{}
		// One of a day to come would never be read anew.
		if err := readJSON(filepath.Join(p.dir, f.Name()), x); err != nil || x.Read <= 0 || x.Read > now.UnixMilli() {
			continue
		}
		x.settle(now)
		p.sheets["US:"+code] = x
	}
	s.papers = p
	if now.UnixMilli()-p.state.Asked < daysForgotten.Milliseconds() {
		s.keepSheets()
	}
}

func (p *papers) file(symbol string) string {
	return filepath.Join(p.dir, codeOf(symbol)+".sheet.json")
}

// put keeps x, which has all its values yet.
func (p *papers) put(symbol string, x *sheet, now time.Time) error {
	data, err := json.Marshal(x)
	if err == nil {
		err = fsutil.WriteFileAtomic(p.file(symbol), data)
	}
	if err != nil {
		return err
	}
	x.settle(now)
	p.mu.Lock()
	p.sheets[symbol] = x
	delete(p.failed, symbol)
	p.mu.Unlock()
	return nil
}

func (p *papers) writeState() {
	p.disk.Lock()
	defer p.disk.Unlock()
	p.mu.Lock()
	data, err := json.Marshal(p.state)
	p.mu.Unlock()
	if err == nil {
		err = fsutil.WriteFileAtomic(filepath.Join(p.dir, daysStateFile), data)
	}
	if err != nil {
		log.Printf("warn markets sheets err=%v", err)
	}
}

// wantSheets notes that somebody looks at the table.
func (s *Store) wantSheets() {
	p := s.papers
	if p == nil {
		return
	}
	now := s.now().UnixMilli()
	p.mu.Lock()
	old := now-p.state.Asked > 24*time.Hour.Milliseconds()
	if old {
		p.state.Asked = now
	}
	p.mu.Unlock()
	if old {
		p.writeState()
	}
	s.keepSheets()
}

func (s *Store) keepSheets() {
	p := s.papers
	if list, _ := s.followed(); len(list) == 0 && !s.ranked() {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.running || s.ctx.Err() != nil {
		return
	}
	p.running = true
	s.wg.Go(func() {
		for {
			wait, more := s.sheetsStep()
			if !more {
				return
			}
			if s.pause == 0 && wait <= sheetsPause { // a test does not wait
				wait = 0
			}
			wake := p.wake
			if wait <= sheetsPause { // the source has its pause
				wake = nil
			}
			select {
			case <-s.ctx.Done():
				return
			case <-wake:
			case <-time.After(wait):
			}
		}
	})
}

// sheetsStep reads the next company there is to read and says when to come
// again. more is false when nobody has looked at the table for long and no
// stock is followed.
func (s *Store) sheetsStep() (wait time.Duration, more bool) {
	p, now := s.papers, s.now()
	first, reported := s.followed()
	p.mu.Lock()
	forgotten := now.UnixMilli()-p.state.Asked > daysForgotten.Milliseconds()
	if forgotten && len(first) == 0 {
		p.running = false
		p.mu.Unlock()
		return 0, false
	}
	until, calendar := p.state.Until, now.Sub(p.soonAt) >= sheetsSoon
	p.mu.Unlock()
	if calendar {
		s.readSoon(now)
	}
	var list []Listed
	if !forgotten {
		list = s.daysWanted()
	}
	next, ok := s.nextSheet(firstOf(first, list), reported, now)
	s.mu.Lock()
	busy, down := s.filing, s.down(filedDown, now)
	s.mu.Unlock()
	switch {
	case !ok:
		if len(list) > 0 {
			s.dropSheets(firstOf(first, list), now)
		}
		return sheetsIdle, true
	case now.UnixMilli() < until || down:
		return sheetsIdle, true
	case busy || s.pause != 0 && now.Sub(p.began) < sheetsPause: // the frames are of the same host
		return sheetsPause, true
	}
	return s.readSheet(next, now), true
}

// readSoon takes the dividends of the calendar.
func (s *Store) readSoon(now time.Time) {
	p := s.papers
	ctx, cancel := context.WithTimeout(s.ctx, 30*time.Second)
	defer cancel()
	today := dateText(newYorkDay(now.UnixMilli()))
	all := map[string]soon{}
	for _, d := range p.src.Dividends(ctx) {
		x := all[d.Symbol]
		if d.Ex >= today && (x.next == "" || d.Ex < x.next) {
			x.next = d.Ex
		}
		if d.Ex <= today {
			x.paid = append(x.paid, events.Payment{Date: d.Ex, Amount: d.Amount})
		}
		all[d.Symbol] = x
	}
	p.mu.Lock()
	p.soon, p.soonAt = all, now
	p.mu.Unlock()
}

// sharesOf is the quote's number of a stock's shares, 0 for not known.
func (s *Store) sharesOf(symbol string) float64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	if q, _ := s.lately(symbol); q.Cap > 0 && q.Price > 0 && !math.IsInf(q.Cap/q.Price, 0) {
		return q.Cap / q.Price
	}
	return 0
}

// split is whether the number of shares is another one than when x was read.
func (x *sheet) split(shares float64) bool {
	return x.Shares > 0 && shares > 0 && off(x.Shares, shares) >= splitOff
}

// nextSheet is the company to be read next: one that was not yet, the largest
// first, then one that may have something new.
func (s *Store) nextSheet(list []Listed, reported map[string]string, now time.Time) (Listed, bool) {
	newest := make(map[string]string, len(list))
	shares := make(map[string]float64, len(list))
	for _, l := range list {
		shares[l.Symbol] = s.sharesOf(l.Symbol)
	}
	s.mu.Lock()
	for _, l := range list {
		newest[l.Symbol] = s.kept.Earned[classOf(l.Symbol).CIK].End
	}
	s.mu.Unlock()
	p := s.papers
	p.mu.Lock()
	defer p.mu.Unlock()
	resting := func(l Listed) bool {
		at, ok := p.failed[l.Symbol]
		return ok && now.Sub(at) < sheetsRest
	}
	i := slices.IndexFunc(list, func(l Listed) bool { return p.sheets[l.Symbol] == nil && !resting(l) })
	if i < 0 {
		i = slices.IndexFunc(list, func(l Listed) bool {
			x := p.sheets[l.Symbol]
			if x == nil || resting(l) {
				return false
			}
			days := int(now.Sub(time.UnixMilli(x.Read)).Hours() / 24)
			_, alert := reported[l.Symbol]
			switch {
			case x.None:
				return days >= noneAgain
			case alert && x.Has < sheetHas:
				return true
			case x.split(shares[l.Symbol]), x.unfiled(reported[l.Symbol], now):
				return days >= 1
			case x.SplitsOpen || !x.Dividends:
				return days >= partAgain
			}
			return days >= newerAgain && newest[l.Symbol] > x.Periods["TTM"].End && x.Quarterly || days >= sheetAgain
		})
	}
	if i < 0 {
		return Listed{}, false
	}
	return list[i], true
}

func (s *Store) leaveReports(until time.Time, symbol, why string) {
	p := s.papers
	p.mu.Lock()
	p.state.Until, p.state.Why, p.state.Last = until.UnixMilli(), why, symbol
	p.mu.Unlock()
	log.Printf("markets sheets %s: %s, next=%s", symbol, why, until.Format(time.RFC3339))
	p.writeState()
}

func (s *Store) readSheet(l Listed, now time.Time) time.Duration {
	p := s.papers
	ctx, cancel := context.WithTimeout(s.ctx, 90*time.Second)
	defer cancel()
	got, err := p.src.Report(ctx, l.Symbol)
	if s.ctx.Err() != nil {
		return 0
	}
	x := &sheet{None: true}
	none := new(url.Error)
	switch {
	case errors.Is(err, company.ErrNone):
	case errors.Is(err, company.ErrRefused):
		s.leaveReports(now.Add(sheetsRest), l.Symbol, err.Error())
		return sheetsIdle
	case errors.As(err, &none) || errors.Is(err, context.DeadlineExceeded):
		s.leaveReports(now.Add(sheetsRetry), l.Symbol, "no answer: "+err.Error())
		return sheetsIdle
	case err != nil: // of this one alone: the others are asked for
		log.Printf("warn markets sheets %s err=%v", l.Symbol, err)
		p.mu.Lock()
		p.failed[l.Symbol] = now
		n := 0
		for _, at := range p.failed {
			n += b2i(now.Sub(at) < sheetsRetry)
		}
		p.mu.Unlock()
		if n >= mostUnknown {
			s.leaveReports(now.Add(sheetsRetry), l.Symbol, "several in a row failed")
			return sheetsIdle
		}
		return sheetsPause
	default:
		x = sheetOf(got.Figures)
	}
	x.Read, x.Shares = now.UnixMilli(), s.sharesOf(l.Symbol)
	if h := got.Handed; h != nil {
		x.Dividends, x.Payments, x.Raised = true, h.Payments, h.Raised
	}
	if err := p.put(l.Symbol, x, now); err != nil {
		log.Printf("warn markets sheets %s err=%v", l.Symbol, err)
		return sheetsIdle
	}
	return sheetsPause
}

// Filed has the table take the figures of a page that was just looked at,
// where they were read later than its own: both show the same.
func (s *Store) Filed(symbol string, asOf int64, figures func() company.Latest) {
	p := s.papers
	if p == nil {
		return
	}
	p.mu.Lock()
	old := p.sheets[symbol]
	p.mu.Unlock()
	if old == nil || old.Read >= asOf*1000 { // one that is not in the table, or whose dividends are not known yet
		return
	}
	x := sheetOf(figures())
	x.Read, x.Shares = asOf*1000, s.sharesOf(symbol)
	x.Dividends, x.Payments, x.Raised = old.Dividends, old.Payments, old.Raised
	if err := p.put(symbol, x, s.now()); err != nil {
		log.Printf("warn markets sheets %s err=%v", symbol, err)
	}
}

// dropSheets removes what is kept of stocks that left the table long ago.
func (s *Store) dropSheets(list []Listed, now time.Time) {
	if len(list) == 0 {
		return
	}
	in := map[string]bool{}
	for _, l := range list {
		in[l.Symbol] = true
	}
	p := s.papers
	p.mu.Lock()
	defer p.mu.Unlock()
	for sym, x := range p.sheets {
		if !in[sym] && now.UnixMilli()-x.Read > (daysAgain*24*time.Hour).Milliseconds() {
			if err := os.Remove(p.file(sym)); err != nil {
				log.Printf("warn markets sheets %s err=%v", sym, err)
			}
			delete(p.sheets, sym)
		}
	}
}

// fundamentalsOf says how many of the rows have reports that are read, and
// when the rest will be.
func (s *Store) fundamentalsOf(rows []Row) *Fundamentals {
	p, now := s.papers, s.now()
	out := &Fundamentals{}
	p.mu.Lock()
	defer p.mu.Unlock()
	for i := range rows {
		if x := p.sheets[rows[i].Symbol]; x == nil {
			out.Left++
		} else if !x.None {
			out.Stocks++
		}
	}
	switch {
	case out.Left == 0:
	case p.state.Until > now.UnixMilli():
		out.Next = p.state.Until / 1000
	default:
		out.Until = now.Add(time.Duration(out.Left) * sheetsPause).Unix()
	}
	return out
}

package markets

import (
	"context"
	"encoding/json"
	"errors"
	"hash/fnv"
	"log"
	"math"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"chartwick/internal/fsutil"
	"chartwick/internal/provider"
)

const (
	daysPause = 20 * time.Second // between two histories
	daysQuiet = 10 * time.Second // after a chart asked the same source; less than daysPause, as our own requests count too
	daysIdle  = 5 * time.Minute
	daysRest  = 24 * time.Hour // after a refusal
	daysRetry = time.Hour      // when no answer came at all
	// Nobody has looked at the table for so long: its days are left as they are.
	daysForgotten = 30 * 24 * time.Hour
	// A history is read again after 60 to 89 days, by the stock, so that no
	// mistake of a single day stays.
	daysAgain   = 60
	noDaysAgain = 7 // a stock that changed its exchange is on the list a week later
	mostUnknown = 5 // in a row: then the source has nothing for us at all
	preMarket   = 5*time.Hour + 30*time.Minute
	// fundDays is how many of the funds, the largest, have days: they are read
	// after those of the stocks, and each is one request.
	fundDays = 300
)

// daily keeps the daily bars of the table's stocks: the past is read once,
// slowly, and each day is put after it from the table's own quotes.
type daily struct {
	src   DaySource
	dir   string
	began time.Time

	mu      sync.Mutex
	notes   map[string]dayNote
	state   daysState
	running bool
	unknown int // answers in a row that a stock is not known

	figures map[string]figured
	index   []provider.Bar       // the days of the S&P 500, never changed in place
	indexed int                  // how often they were read
	indexAt time.Time            // when they were last asked for
	asked   map[string]time.Time // lines, when they were last looked at
	working chan struct{}        // closed when the worker ends that works figures out; nil without one
	written int                  // files, for their versions
	course  *course              // the breadth of a year, never changed in place; nil before it is known

	disk sync.Mutex // held while the state is written
}

// dayNote is what a file holds.
type dayNote struct {
	n          int
	upTo, read int32
	gap        bool
	version    int
}

type daysState struct {
	Asked int64  `json:"asked"` // Unix ms, when somebody last looked at the table
	Until int64  `json:"until"` // the source is left alone until then
	Why   string `json:"why,omitempty"`
	// Last is the stock that was refused. The next time another one is asked for
	// first: it may be the only one the source cannot answer.
	Last string `json:"last,omitempty"`
}

const daysStateFile = "state.json"

// openDays reads what is kept and goes on with it, if src has days.
func (s *Store) openDays(src Source) {
	from, ok := src.(DaySource)
	if !ok {
		return
	}
	d := &daily{src: from, dir: filepath.Join(s.dir, map[bool]string{true: "days", false: "fund-days"}[s.twin == nil]), began: s.now(), notes: map[string]dayNote{}, figures: map[string]figured{}, asked: map[string]time.Time{}}
	if err := os.MkdirAll(d.dir, 0o700); err != nil {
		log.Printf("warn markets days err=%v", err)
		return
	}
	if data, err := os.ReadFile(filepath.Join(d.dir, daysStateFile)); err == nil {
		_ = json.Unmarshal(data, &d.state) // a damaged one begins anew
	}
	// A file of a day to come is damaged, or the clock was: it would never be
	// read anew. So with the pause, which is a day at most.
	now := s.now()
	today := newYorkDay(now.UnixMilli())
	d.state.Until = min(d.state.Until, now.Add(daysRest).UnixMilli())
	for _, sym := range symbolsWithDays(d.dir) {
		if kept, err := readDays(d.dir, sym); err == nil && kept.upTo <= today && kept.read <= today {
			d.note(sym, kept)
		}
	}
	d.course = readCourse(filepath.Join(d.dir, courseFile), today)
	s.days = d
	if s.now().UnixMilli()-d.state.Asked < daysForgotten.Milliseconds() {
		s.workAhead()
		s.keepDays()
	}
}

func (d *daily) note(symbol string, kept *stockDays) {
	d.written++
	d.notes[symbol] = dayNote{len(kept.bars), kept.upTo, kept.read, kept.gap, d.written}
}

// forget has the days of a stock read anew.
func (d *daily) forget(symbol string) {
	d.mu.Lock()
	delete(d.notes, symbol)
	d.mu.Unlock()
}

func (d *daily) write(symbol string, kept *stockDays) error {
	if err := writeDays(d.dir, symbol, kept); err != nil {
		return err
	}
	d.mu.Lock()
	d.note(symbol, kept)
	d.mu.Unlock()
	return nil
}

// writeState saves the state. A look at the table and a refusal may come at the
// same time: one at a time, or the pause after the refusal could be lost.
func (d *daily) writeState() {
	d.disk.Lock()
	defer d.disk.Unlock()
	d.mu.Lock()
	data, err := json.Marshal(d.state)
	d.mu.Unlock()
	if err == nil {
		err = fsutil.WriteFileAtomic(filepath.Join(d.dir, daysStateFile), data)
	}
	if err != nil {
		log.Printf("warn markets days err=%v", err)
	}
}

// wantDays notes that somebody looks at the table.
func (s *Store) wantDays() {
	d := s.days
	if d == nil {
		return
	}
	now := s.now().UnixMilli()
	d.mu.Lock()
	old := now-d.state.Asked > 24*time.Hour.Milliseconds()
	if old {
		d.state.Asked = now
	}
	d.mu.Unlock()
	if old {
		d.writeState()
	}
	s.keepDays()
}

// ranked is whether the table has been filled: before it nobody knows which
// stocks need days.
func (s *Store) ranked() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.kept.RankAt > 0
}

// keepDays starts the work on the days if it does not run.
func (s *Store) keepDays() {
	d := s.days
	if !s.ranked() {
		return
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.running || s.ctx.Err() != nil {
		return
	}
	d.running = true
	s.wg.Go(func() {
		for {
			wait, more := s.daysStep()
			if !more {
				return
			}
			if s.pause == 0 && wait <= daysPause { // a test does not wait
				wait = 0
			}
			select {
			case <-s.ctx.Done():
				return
			case <-time.After(wait):
			}
		}
	})
}

// daysStep does the next thing there is to do and says when to come again. more
// is false when nobody has looked at the table for long.
func (s *Store) daysStep() (wait time.Duration, more bool) {
	d, now := s.days, s.now()
	d.mu.Lock()
	if now.UnixMilli()-d.state.Asked > daysForgotten.Milliseconds() {
		d.running = false
		d.mu.Unlock()
		return 0, false
	}
	until := d.state.Until
	d.mu.Unlock()

	over := lastOver(now)
	s.readIndex(now, over)
	if !s.addDay(now, over) {
		return daysPause, true
	}
	s.keepCourse(now, over)
	next, ok := s.nextHistory(now, over)
	if s.twin != nil && s.twin.readsDays(now, over) {
		return daysIdle, true
	}
	switch use := d.src.Others(); {
	case !ok:
		s.dropDays(now)
		return daysIdle, true
	case now.UnixMilli() < until:
		return daysIdle, true
	case now.Sub(use.Refused) < daysRest:
		s.leaveSource(use.Refused.Add(daysRest), "", "it refused another request")
		return daysIdle, true
	case now.Sub(use.Asked) < daysQuiet:
		return daysQuiet, true
	case s.pause != 0 && now.Sub(d.began) < daysPause: // the server before this one may have asked just now
		return daysPause, true
	}
	return s.readHistory(next, now, over), true
}

// readsDays is whether histories of the stocks are still to be read, or their
// source is left alone: those of the funds are from the same one.
func (s *Store) readsDays(now time.Time, over usDay) bool {
	d := s.days
	if d == nil {
		return false
	}
	d.mu.Lock()
	running, resting := d.running, now.UnixMilli() < d.state.Until
	d.mu.Unlock()
	return resting || running && s.toRead(now, over) > 0
}

// ReadsDays is whether the histories of this table are still to be read, or
// their source is left alone: work on others from there waits for it.
func (s *Store) ReadsDays() bool {
	now := s.now()
	return s.readsDays(now, lastOver(now))
}

const indexPause = 10 * time.Minute // between two looks for a day of the index that is not there yet

// readIndex has the days of the index up to the last one that is over. They are
// those of its chart; without them there is no beta.
func (s *Store) readIndex(now time.Time, over usDay) {
	d := s.days
	d.mu.Lock()
	n := len(d.index)
	due := s.index != nil && now.Sub(d.indexAt) >= indexPause && (n == 0 || d.index[n-1].T < int64(over.day)*dayMs)
	if due {
		d.indexAt = now
	}
	d.mu.Unlock()
	if !due {
		return
	}
	ctx, cancel := context.WithTimeout(s.ctx, 30*time.Second)
	defer cancel()
	list, err := s.index(ctx)
	if err != nil || len(list) == 0 {
		if s.ctx.Err() == nil {
			log.Printf("warn markets days of the index: %d, err=%v", len(list), err)
		}
		return
	}
	list = list[max(len(list)-DaysKept, 0):]
	if n > 0 && list[len(list)-1].T <= d.index[n-1].T { // only this goroutine changes it
		return
	}
	d.mu.Lock()
	d.index = list
	d.indexed++
	d.mu.Unlock()
	s.workAhead()
}

// daysWanted are the stocks of the table, the largest first; none before it is
// filled for the first time.
func (s *Store) daysWanted() []Listed {
	if !s.ranked() || s.readList() != nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	symbols := s.wanted(s.kept.Ranked)
	if s.twin != nil {
		symbols = symbols[:min(len(symbols), fundDays)]
	}
	out := make([]Listed, 0, len(symbols))
	for _, sym := range symbols {
		if l, ok := s.listed[sym]; ok {
			out = append(out, l)
		}
	}
	return out
}

// behind is whether a day is missing: one before the last that is over, or
// that one when its quotes can no longer be read, as the next has begun.
func (n dayNote) behind(now time.Time, over usDay) bool {
	return n.gap || n.upTo < sessionBefore(over.day).day || n.upTo < over.day && now.UnixMilli() >= sessionAfter(over.day).opens-preMarket.Milliseconds()
}

// usable is whether figures can be worked out of it.
func (n dayNote) usable(now time.Time, over usDay) bool { return n.n > 0 && !n.behind(now, over) }

// nextHistory is the stock whose past is to be read next: one that has none,
// or misses a day, then one that was read long ago.
func (s *Store) nextHistory(now time.Time, over usDay) (Listed, bool) {
	list := s.daysWanted()
	today := newYorkDay(now.UnixMilli())
	d := s.days
	d.mu.Lock()
	defer d.mu.Unlock()
	needed := func(l Listed) bool {
		n, ok := d.notes[l.Symbol]
		return !ok || n.n > 0 && n.read < today && n.behind(now, over)
	}
	i := slices.IndexFunc(list, func(l Listed) bool { return l.Symbol != d.state.Last && needed(l) })
	if i < 0 {
		i = slices.IndexFunc(list, needed)
	}
	if i < 0 {
		i = slices.IndexFunc(list, func(l Listed) bool {
			n := d.notes[l.Symbol]
			if n.n == 0 {
				return today-n.read >= noDaysAgain
			}
			h := fnv.New32a()
			h.Write([]byte(l.Symbol))
			return today-n.read >= daysAgain+int32(h.Sum32()%30)
		})
	}
	if i < 0 {
		return Listed{}, false
	}
	return list[i], true
}

// dropDays removes what is kept of stocks that left the table long ago.
func (s *Store) dropDays(now time.Time) {
	in := map[string]bool{}
	for _, l := range s.daysWanted() {
		in[l.Symbol] = true
	}
	if len(in) == 0 {
		return
	}
	d, today := s.days, newYorkDay(now.UnixMilli())
	var gone []string
	d.mu.Lock()
	for sym, n := range d.notes {
		if !in[sym] && today-max(n.read, n.upTo) > daysAgain {
			gone = append(gone, sym)
			delete(d.notes, sym)
			delete(d.figures, sym)
		}
	}
	d.mu.Unlock()
	for _, sym := range gone {
		if err := os.Remove(daysPath(d.dir, sym)); err != nil {
			log.Printf("warn markets days %s err=%v", sym, err)
		}
	}
}

// toRead is how many histories are still to be read.
func (s *Store) toRead(now time.Time, over usDay) int {
	list := s.daysWanted()
	d := s.days
	d.mu.Lock()
	defer d.mu.Unlock()
	left := 0
	for _, l := range list {
		if n, ok := d.notes[l.Symbol]; !ok || n.n > 0 && n.behind(now, over) {
			left++
		}
	}
	return left
}

func (s *Store) leaveSource(until time.Time, symbol, why string) {
	if s.twin != nil && s.twin.days != nil {
		s.twin.leaveSource(until, "", why)
	}
	d := s.days
	d.mu.Lock()
	d.state.Until, d.state.Why, d.state.Last = until.UnixMilli(), why, symbol
	d.mu.Unlock()
	log.Printf("markets days %s: %s, next=%s", symbol, why, until.Format(time.RFC3339))
	d.writeState()
}

func (s *Store) readHistory(l Listed, now time.Time, over usDay) time.Duration {
	d := s.days
	ctx, cancel := context.WithTimeout(s.ctx, 30*time.Second)
	defer cancel()
	bars, err := d.src.Days(ctx, l)
	if s.ctx.Err() != nil {
		return 0
	}
	kept := &stockDays{read: newYorkDay(now.UnixMilli())}
	switch {
	case errors.Is(err, ErrNoDays):
		if daysEnding[l.Venue] != "" || l.Venue == "" { // else nobody was asked
			d.unknown++
		}
		if d.unknown >= mostUnknown {
			d.unknown = 0
			s.leaveSource(now.Add(daysRest), l.Symbol, "it knows no stock any more")
			return daysIdle
		}
		var other error
		if bars, other = d.src.Elsewhere(ctx, l); s.ctx.Err() != nil {
			return 0
		} else if other != nil {
			log.Printf("markets days %s: %v; elsewhere: %v", l.Symbol, err, other)
			if !errors.Is(other, ErrNoDays) {
				kept.read -= noDaysAgain - 1 // no answer: again tomorrow
			}
		}
		kept.keep(bars, over)
	case errors.Is(err, context.DeadlineExceeded):
		s.leaveSource(now.Add(daysRetry), l.Symbol, "no answer: "+err.Error())
		return daysIdle
	case err != nil:
		s.leaveSource(now.Add(daysRest), l.Symbol, err.Error())
		return daysIdle
	default:
		d.unknown = 0
		kept.keep(bars, over)
	}
	if err := d.write(l.Symbol, kept); err != nil {
		log.Printf("warn markets days %s err=%v", l.Symbol, err)
		return daysIdle
	}
	d.mu.Lock()
	note := d.notes[l.Symbol]
	d.mu.Unlock()
	if note.usable(now, over) {
		s.mu.Lock()
		q := s.kept.Quotes[l.Symbol]
		s.mu.Unlock()
		d.figure(job{symbol: l.Symbol, note: note, quote: q})
	}
	return daysPause
}

// addDay puts the day that is over after the days of every stock that has
// those before, as soon as the table's quotes are of after its close. It is
// false while it waits for them.
func (s *Store) addDay(now time.Time, over usDay) bool {
	d := s.days
	before := sessionBefore(over.day).day
	ends := over.closes + allTraded.Milliseconds()
	if now.UnixMilli() >= sessionAfter(over.day).opens-preMarket.Milliseconds() {
		return true // too late, the quotes may be of the next day
	}
	d.mu.Lock()
	var due []string
	for sym, n := range d.notes {
		if n.n > 0 && !n.gap && n.upTo == before {
			due = append(due, sym)
		}
	}
	d.mu.Unlock()
	if len(due) == 0 {
		return true
	}
	quotes := make(map[string]Quote, len(due))
	s.mu.Lock()
	for _, sym := range due {
		if q, ok := s.kept.Quotes[sym]; ok && q.Got >= ends {
			quotes[sym] = q
		}
	}
	waits := s.kept.Round < ends && !s.down(quotesDown, now)
	s.mu.Unlock()
	if waits {
		s.look()
		return false
	}
	added, gaps := 0, 0
	for sym, q := range quotes {
		if s.ctx.Err() != nil {
			return true
		}
		kept, err := readDays(d.dir, sym)
		if err != nil {
			d.forget(sym)
			continue
		}
		switch b, scale, fit := dayFrom(q, over, kept.last()); fit {
		case fits:
			kept.append(b, scale)
			added++
		case notTraded:
			kept.upTo = over.day
		default:
			kept.gap = true
			if gaps++; gaps <= 5 {
				log.Printf("markets days %s: the quote does not fit to the days before (close %v, close before %v)", sym, kept.last().C, q.Prev)
			}
		}
		if err := d.write(sym, kept); err != nil {
			log.Printf("warn markets days %s err=%v", sym, err)
			return true
		}
	}
	if len(quotes) > 0 {
		log.Printf("markets days day=%s added=%d gaps=%d", dateText(over.day), added, gaps)
		s.workAhead()
	}
	return true
}

func dateText(day int32) string {
	return time.UnixMilli(int64(day) * dayMs).UTC().Format(time.DateOnly)
}

type fit int

const (
	fits fit = iota
	notTraded
	doesNotFit
)

// dayFrom makes the bar of a session out of a quote, and says what the prices
// before are to be multiplied by. The quote's close before has a dividend of
// the day taken out already, so that the two closes say how much it was. What
// is more than a dividend, a split or a mistake, does not fit: the days are
// then to be read from their source again.
func dayFrom(q Quote, session usDay, last DayBar) (b DayBar, scale float64, _ fit) {
	at := newYorkDay(q.At)
	if at < session.day {
		return b, 1, notTraded
	}
	b = DayBar{Day: session.day, O: float32(q.Open), H: float32(q.High), L: float32(q.Low), C: float32(q.Price), V: float32(q.Volume)}
	if at > session.day || !b.whole() || !(q.Prev > 0) || !(last.C > 0) {
		return b, 1, doesNotFit
	}
	before := float64(last.C)
	if math.Abs(q.Prev-before) <= 0.0051 { // the days are kept to the cent
		return b, 1, fits
	}
	scale = q.Prev / before
	if scale < 0.93 || scale > 1.002 {
		return b, 1, doesNotFit
	}
	return b, scale, fits
}

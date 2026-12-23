package markets

import (
	"cmp"
	"context"
	"math"
	"slices"
	"time"

	"chartwick/internal/stats"
)

// technicals are the columns that are worked out of a stock's daily bars, the
// day that runs among them with the price of now.
var technicals = map[string]func(f *stats.Figures) *float64{
	"rating": func(f *stats.Figures) *float64 { return &f.Rating }, "ratingAvg": func(f *stats.Figures) *float64 { return &f.Averages },
	"ratingOsc": func(f *stats.Figures) *float64 { return &f.Oscillators },
	"rsi":       func(f *stats.Figures) *float64 { return &f.RSI }, "stoch": func(f *stats.Figures) *float64 { return &f.Stochastic },
	"cci": func(f *stats.Figures) *float64 { return &f.CCI }, "adx": func(f *stats.Figures) *float64 { return &f.ADX },
	"momentum": func(f *stats.Figures) *float64 { return &f.Momentum }, "ao": func(f *stats.Figures) *float64 { return &f.AO },
	"macd": func(f *stats.Figures) *float64 { return &f.MACD }, "macdSignal": func(f *stats.Figures) *float64 { return &f.MACDSignal },
	"macdHist": func(f *stats.Figures) *float64 { return &f.MACDHist },
	"sma20":    func(f *stats.Figures) *float64 { return &f.SMA20 }, "sma50": func(f *stats.Figures) *float64 { return &f.SMA50 },
	"sma200": func(f *stats.Figures) *float64 { return &f.SMA200 }, "ema20": func(f *stats.Figures) *float64 { return &f.EMA20 },
	"ema50": func(f *stats.Figures) *float64 { return &f.EMA50 }, "ema200": func(f *stats.Figures) *float64 { return &f.EMA200 },
	"smaCross": func(f *stats.Figures) *float64 { return &f.Cross },
	"bollPos":  func(f *stats.Figures) *float64 { return &f.Bollinger }, "bollWidth": func(f *stats.Figures) *float64 { return &f.BollingerWidth },
	"keltPos": func(f *stats.Figures) *float64 { return &f.Keltner },
	"atr":     func(f *stats.Figures) *float64 { return &f.ATR }, "atrPct": func(f *stats.Figures) *float64 { return &f.ATRPercent },
	"perfW": func(f *stats.Figures) *float64 { return &f.Week }, "perfM": func(f *stats.Figures) *float64 { return &f.Month },
	"perf3M": func(f *stats.Figures) *float64 { return &f.Quarter }, "perf6M": func(f *stats.Figures) *float64 { return &f.Half },
	"perfYtd": func(f *stats.Figures) *float64 { return &f.YTD }, "perfY": func(f *stats.Figures) *float64 { return &f.Year },
	"volatW": func(f *stats.Figures) *float64 { return &f.WeekSwing }, "volatM": func(f *stats.Figures) *float64 { return &f.MonthSwing },
	"volatY":  func(f *stats.Figures) *float64 { return &f.YearSwing },
	"newHigh": func(f *stats.Figures) *float64 { return &f.NewHigh }, "newLow": func(f *stats.Figures) *float64 { return &f.NewLow },
	"beta":  func(f *stats.Figures) *float64 { return &f.Beta },
	candles: func(f *stats.Figures) *float64 { return &f.Lean },
}

// candles is the column of candlestick patterns. A stock has several at once:
// it is sorted by how bullish they are, a condition asks for one whose code is
// in the range, and a row gets them as the bits of stats.Patterns.
const candles = "candles"

func init() {
	for id, of := range technicals {
		numbers[id] = func(r *Row) *float64 {
			if r.figures == nil {
				return nil
			}
			return known(*of(r.figures))
		}
	}
}

// IsTechnical is whether a column is worked out of daily bars.
func IsTechnical(id string) bool { return technicals[id] != nil || IsLine(id) }

// Technical is what a reply says of the columns that come from daily bars.
type Technical struct {
	Stocks int    `json:"stocks"` // that have them
	Day    string `json:"day,omitempty"`
	Live   bool   `json:"live,omitempty"` // the session of Day is not over: its last price is so far
	Left   int    `json:"left,omitempty"` // stocks whose history is still to be read
	Until  int64  `json:"until,omitempty"`
	Next   int64  `json:"next,omitempty"` // when a source that refused is asked again
}

// of says what day the figures are of, if any are, and that left stocks still
// have none.
func (x *Technical) of(day int32, live bool, left int, now time.Time) *Technical {
	if day > 0 {
		x.Day, x.Live = dateText(day), live
	}
	if left > 0 {
		x.Stocks, x.Left = max(x.Stocks-left, 0), x.Left+left
		if x.Until == 0 {
			x.Until = now.Add(figuresFirst).Unix()
		}
	}
	return x
}

// technical is whether q asks for a column of daily bars.
func (q Query) technical() bool {
	return q.judges() || slices.ContainsFunc(q.Cols, IsTechnical)
}

// judges is whether q needs such columns of all stocks, to choose or to sort.
func (q Query) judges() bool {
	return slices.ContainsFunc(q.asks(), IsTechnical) || slices.ContainsFunc(q.Compare, Compare.crosses)
}

// meets is whether a row is in the range; known is false when it has no value.
func (w Between) meets(r *Row) (in, known bool) {
	if w.Column == candles {
		if r.figures == nil {
			return false, false
		}
		return slices.ContainsFunc(patternsOf(r.figures), func(code float64) bool { return code >= w.Min && code <= w.Max }), true
	}
	v := numberOf(w.Column)(r)
	return v != nil && *v >= w.Min && *v <= w.Max, v != nil
}

// patternsOf are the codes of the patterns in f.
func patternsOf(f *stats.Figures) []float64 {
	var out []float64
	for i, p := range stats.Patterns {
		if f.Candles>>i&1 == 1 {
			out = append(out, float64(p.Code))
		}
	}
	return out
}

// figured are the figures of a stock, the file and the quote they are of.
type figured struct {
	of      *stats.Figures       // nil when there are none
	lines   map[string][]float64 // those that were asked for; never changed
	version int
	got     int64
	day     int32 // of the last bar
	n       int   // bars
	indexed int   // of the index's days, for beta
	live    bool
}

const (
	// ownMost is how many stocks an answer works out by itself: a page of them.
	ownMost = 100
	// figuresWait is how long a whole table waits for figures of its newest
	// quotes while it has those of the quotes before.
	figuresWait = time.Second
	// figuresFirst is how long it waits when some have none at all, as after a
	// start. The answer then says how many are still to come.
	figuresFirst = 5 * time.Second
	// figuresOld is how much older those quotes may be: about two rounds.
	figuresOld = 15 * time.Minute
)

// addFigures gives the rows their figures, working out those that are not of
// the present quotes, and says of which day the newest are, whether it runs, and
// how many of the rows get none yet although their days are there; the lines are
// those that are needed besides. Many stocks are worked out by one worker for
// all who ask; no lock is held meanwhile.
func (s *Store) addFigures(ctx context.Context, rows []Row, lines []string) (day int32, live bool, left int) {
	d := s.days
	if d == nil {
		return 0, false, 0
	}
	now := s.now()
	over := lastOver(now)
	quotes := make([]Quote, len(rows))
	s.mu.Lock()
	for i := range rows {
		quotes[i] = s.kept.Quotes[rows[i].Symbol]
	}
	s.mu.Unlock()
	d.asksFor(lines, now)
	began := time.Now()
	// Once for what another has begun and once for the rest; days may change meanwhile.
	for range 3 {
		due, none := d.due(rows, quotes, lines, now, over)
		if len(due) <= ownMost {
			for _, j := range due {
				d.figure(j)
			}
			break
		}
		most := figuresWait
		if none {
			most = figuresFirst
		}
		select {
		case <-s.workOut(due):
			continue
		case <-time.After(most - time.Since(began)):
		case <-ctx.Done():
		case <-s.ctx.Done():
		}
		break
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	for i := range rows {
		note, noted := d.notes[rows[i].Symbol]
		f, ok := d.figures[rows[i].Symbol]
		if !ok || !f.serves(note, quotes[i]) || !f.has(lines) {
			left += b2i(noted && note.usable(now, over))
			continue
		}
		rows[i].figures, rows[i].lines = f.of, f.lines
		if f.of != nil && (f.day > day || f.day == day && !f.live) {
			day, live = f.day, f.live
		}
	}
	return day, live, left
}

// serves is whether f can be shown for q: it is of q, or of the same days and a
// quote not long before it.
func (f figured) serves(note dayNote, q Quote) bool {
	return f.got >= q.Got || f.version == note.version && q.Got-f.got <= figuresOld.Milliseconds()
}

// has is whether the lines are there, or cannot be.
func (f figured) has(lines []string) bool {
	return f.of == nil || !slices.ContainsFunc(lines, func(id string) bool { return f.lines[id] == nil })
}

// asksFor keeps in mind which lines are looked at, to have them for the next
// quotes too.
func (d *daily) asksFor(lines []string, now time.Time) {
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, id := range lines {
		d.asked[id] = now
	}
	for len(d.asked) > linesKept {
		oldest := ""
		for id, at := range d.asked {
			if oldest == "" || at.Before(d.asked[oldest]) {
				oldest = id
			}
		}
		delete(d.asked, oldest)
	}
}

// A job is a stock whose figures are to be worked out.
type job struct {
	symbol string
	note   dayNote
	quote  Quote
	lines  []string
}

// due are the stocks whose figures are not of the present days and quotes; none
// is whether one of them has nothing that could be shown meanwhile.
func (d *daily) due(rows []Row, quotes []Quote, lines []string, now time.Time, over usDay) (due []job, none bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	all := slices.Clone(lines)
	for id, at := range d.asked {
		if now.Sub(at) < figuresOld && !slices.Contains(all, id) {
			all = append(all, id)
		}
	}
	for i := range rows {
		symbol, q := rows[i].Symbol, quotes[i]
		note, ok := d.notes[symbol]
		if !ok || !note.usable(now, over) {
			delete(d.figures, symbol)
			continue
		}
		have, ok := d.figures[symbol]
		if ok && have.version == note.version && have.indexed == d.indexed && have.got >= q.Got && have.has(lines) {
			continue
		}
		due = append(due, job{symbol, note, q, all})
		none = none || !ok || !have.serves(note, q) || !have.has(lines)
	}
	return due, none
}

// workOut has the one worker do the jobs and gives what is closed when it ends.
// When it is at work already, that is the end of what it does.
func (s *Store) workOut(due []job) <-chan struct{} {
	d := s.days
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.working != nil || s.ctx.Err() != nil {
		return d.working
	}
	done := make(chan struct{})
	d.working = done
	s.wg.Go(func() {
		for _, j := range due {
			if s.ctx.Err() != nil {
				break
			}
			d.figure(j)
		}
		d.mu.Lock()
		d.working = nil
		d.mu.Unlock()
		close(done)
	})
	return done
}

// workAhead has the figures of all stocks worked out that are not of their
// present days and quotes, so that nobody has to wait for them.
func (s *Store) workAhead() {
	now := s.now()
	s.mu.Lock()
	rows, quotes := make([]Row, 0, len(s.kept.Quotes)), make([]Quote, 0, len(s.kept.Quotes))
	for sym, q := range s.kept.Quotes {
		rows, quotes = append(rows, Row{Symbol: sym}), append(quotes, q)
	}
	s.mu.Unlock()
	if due, _ := s.days.due(rows, quotes, nil, now, lastOver(now)); len(due) > 0 {
		s.workOut(due)
	}
}

// technicalOf says how many of the rows have days to work figures out of, and
// what is still to be read.
func (s *Store) technicalOf(rows []Row) *Technical {
	d := s.days
	if d == nil {
		return nil
	}
	now := s.now()
	over := lastOver(now)
	out, newest := &Technical{}, int32(0)
	d.mu.Lock()
	for i := range rows {
		n, ok := d.notes[rows[i].Symbol]
		if !ok || !n.usable(now, over) {
			continue
		}
		if f, ok := d.figures[rows[i].Symbol]; ok && f.of == nil && f.version == n.version {
			continue // its quote does not fit to its days
		}
		out.Stocks++
		newest = max(newest, n.upTo)
	}
	until := d.state.Until
	d.mu.Unlock()
	if newest > 0 {
		out.Day = dateText(newest)
	}
	if out.Left = s.toRead(now, over); out.Left == 0 {
		return out
	}
	if until > now.UnixMilli() {
		out.Next = until / 1000
	} else {
		out.Until = now.Add(time.Duration(out.Left) * daysPause).Unix()
	}
	return out
}

// figure works out one stock's figures. The caller holds no lock: a file is read.
func (d *daily) figure(j job) {
	d.mu.Lock()
	index := d.index
	out := figured{version: j.note.version, got: j.quote.Got, indexed: d.indexed, lines: map[string][]float64{}}
	have := d.figures[j.symbol]
	d.mu.Unlock()
	same := have.of != nil && have.indexed == out.indexed && have.version == out.version && have.got == out.got
	if kept, live, ok := d.withNow(j.symbol, j.quote); ok {
		bars := ofDay(kept.bars)
		out.day, out.n, out.live = kept.last().Day, len(bars), live
		if same { // only a line is missing
			out.of = have.of
			for _, id := range j.lines { // not all it has: each question may name others
				if line := have.lines[id]; line != nil {
					out.lines[id] = line
				}
			}
		} else {
			f := stats.FiguresOf(bars, !live)
			f.Beta = stats.YearBeta(bars, index, !live)
			out.of = &f
		}
		for _, id := range j.lines {
			if out.lines[id] == nil {
				line, n, chosen := lineOf(id)
				if !chosen {
					line, n = id, 14 // the RSI's; the others have no number
				}
				out.lines[id] = stats.Line(bars, line, n, crossBars+1)
			}
		}
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	// Another may have worked it out of something newer meanwhile.
	if have, ok := d.figures[j.symbol]; !ok || cmp.Or(cmp.Compare(have.version, out.version), cmp.Compare(have.indexed, out.indexed), cmp.Compare(have.got, out.got)) <= 0 {
		d.figures[j.symbol] = out
	}
}

// withNow are the days of a stock, and after them the one of its quote if that
// is a later one; live is whether it still runs. Without ok they cannot be
// used: what has happened is known when they are read again, which a file that
// is damaged asks for here. The caller holds no lock.
func (d *daily) withNow(symbol string, q Quote) (kept *stockDays, live, ok bool) {
	kept, err := readDays(d.dir, symbol)
	if err != nil {
		d.forget(symbol)
		return nil, false, false
	}
	session := sessionAfter(kept.upTo) // of the file: a day may have been added just now
	// The source empties its quotes twenty minutes before the open and gives them
	// the new date: until the first trade there is no day to add.
	began := q.Open > 0 || q.High > 0 || q.Low > 0 || q.Volume > 0
	if q.Price > 0 && began && newYorkDay(q.At) >= session.day {
		b, scale, fit := dayFrom(q, session, kept.last())
		if fit != fits {
			return nil, false, false
		}
		kept.append(b, scale)
		live = q.Got < session.closes+settle.Milliseconds()
	}
	return kept, live, true
}

// columns puts the columns that are asked for into the rows of a page.
func (q Query) columns(rows []Row) {
	for i := range rows {
		f := rows[i].figures
		if f == nil {
			continue
		}
		rows[i].Tech = make(map[string]float64, len(q.Cols))
		for _, id := range q.Cols {
			if id == candles {
				rows[i].Tech[id] = float64(f.Candles)
			} else if IsTechnical(id) {
				if v := numberOf(id)(&rows[i]); v != nil {
					rows[i].Tech[id] = math.Round(*v*1e4) / 1e4
				}
			}
		}
	}
}

package markets

import (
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
func IsTechnical(id string) bool { return technicals[id] != nil }

// Technical is what a reply says of the columns that come from daily bars.
type Technical struct {
	Stocks int    `json:"stocks"` // that have them
	Day    string `json:"day,omitempty"`
	Live   bool   `json:"live,omitempty"` // the session of Day is not over: its last price is so far
	Left   int    `json:"left,omitempty"` // stocks whose history is still to be read
	Until  int64  `json:"until,omitempty"`
	Next   int64  `json:"next,omitempty"` // when a source that refused is asked again
}

// of says what day the figures are of, if any are.
func (x *Technical) of(day int32, live bool) *Technical {
	if x != nil && day > 0 {
		x.Day, x.Live = dateText(day), live
	}
	return x
}

// technical is whether q asks for a column of daily bars.
func (q Query) technical() bool { return q.judges() || slices.ContainsFunc(q.Cols, IsTechnical) }

// judges is whether q needs such columns of all stocks, to choose or to sort.
func (q Query) judges() bool {
	return IsTechnical(q.Sort) || slices.ContainsFunc(q.Where, func(w Between) bool { return IsTechnical(w.Column) })
}

// meets is whether a row is in the range; known is false when it has no value.
func (w Between) meets(r *Row) (in, known bool) {
	if w.Column == candles {
		if r.figures == nil {
			return false, false
		}
		return slices.ContainsFunc(patternsOf(r.figures), func(code float64) bool { return code >= w.Min && code <= w.Max }), true
	}
	v := numbers[w.Column](r)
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
	of      *stats.Figures // nil when there are none
	version int
	got     int64
	day     int32 // of the last bar
	live    bool
}

// addFigures gives the rows their figures, working out those that are not of
// the present quotes, and says of which day the newest are and whether it runs.
func (s *Store) addFigures(rows []Row) (day int32, live bool) {
	d := s.days
	if d == nil {
		return 0, false
	}
	now := s.now()
	over := lastOver(now)
	quotes := make([]Quote, len(rows))
	s.mu.Lock()
	for i := range rows {
		quotes[i] = s.kept.Quotes[rows[i].Symbol]
	}
	s.mu.Unlock()
	d.work.Lock()
	defer d.work.Unlock()
	for i := range rows {
		f := d.figure(rows[i].Symbol, quotes[i], now, over)
		rows[i].figures = f.of
		if f.of != nil && (f.day > day || f.day == day && !f.live) {
			day, live = f.day, f.live
		}
	}
	return day, live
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
	d.work.Lock()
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
	d.work.Unlock()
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

// figure works out one stock's figures, or has them. The caller holds d.work.
func (d *daily) figure(symbol string, q Quote, now time.Time, over usDay) figured {
	d.mu.Lock()
	note, ok := d.notes[symbol]
	d.mu.Unlock()
	if !ok || !note.usable(now, over) {
		delete(d.figures, symbol)
		return figured{}
	}
	if have, ok := d.figures[symbol]; ok && have.version == note.version && have.got == q.Got {
		return have
	}
	out := figured{version: note.version, got: q.Got}
	if kept, live, ok := d.withNow(symbol, note, q); ok {
		f := stats.FiguresOf(ofDay(kept.bars), !live)
		out.of, out.day, out.live = &f, kept.last().Day, live
	}
	d.figures[symbol] = out
	return out
}

// withNow are the days of a stock, and after them the one of its quote if that
// is a later one; live is whether it still runs. Without ok they cannot be
// used: what has happened is known when they are read again, which a file that
// is damaged asks for here. The caller does not hold d.mu.
func (d *daily) withNow(symbol string, note dayNote, q Quote) (kept *stockDays, live, ok bool) {
	kept, err := readDays(d.dir, symbol)
	if err != nil {
		d.forget(symbol)
		return nil, false, false
	}
	session := sessionAfter(note.upTo)
	if q.Price > 0 && newYorkDay(q.At) >= session.day {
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
			} else if of := technicals[id]; of != nil {
				if v := known(math.Round(*of(f)*1e4) / 1e4); v != nil {
					rows[i].Tech[id] = *v
				}
			}
		}
	}
}

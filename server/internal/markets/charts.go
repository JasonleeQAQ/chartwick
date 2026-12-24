package markets

import (
	"math"
	"sort"
	"time"
)

// A Chart is a small chart of a stock out of the days that are kept.
type Chart struct {
	Closes  []float64 `json:"c"` // oldest first, the last one so far
	Opens   []float64 `json:"o,omitempty"`
	Highs   []float64 `json:"h,omitempty"`
	Lows    []float64 `json:"l,omitempty"`
	Volumes []float64 `json:"v,omitempty"`
	// Lines are the averages that were asked for, over days also where the bars
	// are weeks. Each ends at the last bar and begins where there are days enough.
	Lines map[string][]float64 `json:"lines,omitempty"`
	From  string               `json:"from"` // the first day and the last
	To    string               `json:"to"`
}

// ChartAsk is what a small chart is to have: the last Days days, or all since
// the first one of the year.
type ChartAsk struct {
	Days                   int
	ThisYear               bool
	Weeks, Candles, Volume bool
	Lines                  []string // like "sma.50"
}

// ChartOf has the last days of a stock. No source is asked. False when there
// are no days.
func (s *Store) ChartOf(symbol string, ask ChartAsk) (Chart, bool) {
	return chartOf(s.keptDays(symbol), ask)
}

func chartOf(kept []DayBar, ask ChartAsk) (Chart, bool) {
	if len(kept) < 2 {
		return Chart{}, false
	}
	n := min(ask.Days, len(kept))
	if ask.ThisYear {
		year := time.UnixMilli(int64(kept[len(kept)-1].Day) * dayMs).UTC().Year()
		first := dayOf(time.Date(year, 1, 1, 0, 0, 0, 0, time.UTC))
		n = len(kept) - sort.Search(len(kept), func(i int) bool { return kept[i].Day >= first })
		n = min(max(n+1, 2), len(kept)) // from the last close of the year before
	}
	days := kept[len(kept)-n:]
	out := Chart{From: dateText(days[0].Day), To: dateText(days[len(days)-1].Day)}
	ends := make([]int, 0, len(days)) // of each bar, the place of its last day among days
	for i := range days {
		if ask.Weeks && i > 0 && mondayOf(days[i].Day) == mondayOf(days[i-1].Day) {
			ends[len(ends)-1] = i
		} else {
			ends = append(ends, i)
		}
	}
	if len(ask.Lines) > 0 {
		out.Lines = map[string][]float64{}
		for _, id := range ask.Lines {
			line, of, ok := lineOf(id)
			if !ok {
				continue
			}
			var values []float64
			all := averages(kept, line == "ema", of)[len(kept)-n:]
			for _, at := range ends {
				if v := all[at]; !math.IsNaN(v) && !math.IsInf(v, 0) {
					values = append(values, math.Round(v*1e4)/1e4)
				}
			}
			out.Lines[id] = values
		}
	}
	if ask.Weeks {
		days = weeksOf(days)
	}
	for _, b := range days {
		out.Closes = append(out.Closes, price(b.C))
		if ask.Candles {
			out.Opens, out.Highs, out.Lows = append(out.Opens, price(b.O)), append(out.Highs, price(b.H)), append(out.Lows, price(b.L))
		}
		if ask.Volume {
			out.Volumes = append(out.Volumes, math.Round(float64(b.V)))
		}
	}
	return out, len(out.Closes) > 1
}

// averages are the simple or exponential averages of n closes at each day, NaN
// where there are fewer. stats.Line has the same values, but only the last 64.
func averages(days []DayBar, exp bool, n int) []float64 {
	out := make([]float64, len(days))
	sum, last := 0.0, math.NaN()
	for i, d := range days {
		sum += price(d.C)
		if i >= n {
			sum -= price(days[i-n].C)
		}
		switch {
		case i < n-1:
		case exp && i >= n:
			last += 2 / float64(n+1) * (price(d.C) - last)
		default:
			last = sum / float64(n)
		}
		out[i] = last
	}
	return out
}

// ChartOf has the last days of one of the largest stocks abroad.
func (a *Abroad) ChartOf(symbol string, ask ChartAsk) (Chart, bool) {
	d, name := a.days, marketOf(symbol)
	if d == nil || name == "" {
		return Chart{}, false
	}
	d.mu.Lock()
	n := d.notes[symbol]
	d.mu.Unlock()
	if !n.whole() {
		return Chart{}, false
	}
	a.mu.Lock()
	q := a.kept.Tables[name].Quotes[symbol]
	a.mu.Unlock()
	kept, err := readDays(d.dir, fileOf(symbol))
	if err != nil {
		return Chart{}, false
	}
	if h := abroadMarkets()[name].hours; q.At > 0 && h.dayAt(q.At) > kept.upTo {
		if kept.follows(q, h.dayAt(q.At)) == doesNotFit {
			return Chart{}, false
		}
	}
	return chartOf(kept.bars, ask)
}

// keptDays are the days of a stock with the one that runs, nil when they are
// not at hand or do not fit to its price.
func (s *Store) keptDays(symbol string) []DayBar {
	d := s.days
	if d == nil {
		return nil
	}
	now := s.now()
	d.mu.Lock()
	note, ok := d.notes[symbol]
	d.mu.Unlock()
	if !ok || !note.usable(now, lastOver(now)) {
		return nil
	}
	s.mu.Lock()
	q := s.kept.Quotes[symbol]
	s.mu.Unlock()
	kept, _, ok := d.withNow(symbol, q)
	if !ok {
		return nil
	}
	return kept.bars
}

func mondayOf(day int32) int32 {
	return day - (int32(time.Unix(int64(day)*86_400, 0).UTC().Weekday())+6)%7
}

// weeksOf puts the days of each week, from Monday on, into one bar, which has
// the day of the first of them.
func weeksOf(days []DayBar) []DayBar {
	var out []DayBar
	for _, b := range days {
		if n := len(out); n > 0 && mondayOf(out[n-1].Day) == mondayOf(b.Day) {
			w := &out[n-1]
			w.H, w.L, w.C, w.V = max(w.H, b.H), min(w.L, b.L), b.C, min(w.V+b.V, volumeMost)
			continue
		}
		out = append(out, b)
	}
	return out
}

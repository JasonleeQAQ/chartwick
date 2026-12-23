package markets

import "time"

// A Chart is a small chart of a stock out of the days that are kept.
type Chart struct {
	Closes []float64 `json:"c"` // oldest first, the last one so far
	Opens  []float64 `json:"o,omitempty"`
	Highs  []float64 `json:"h,omitempty"`
	Lows   []float64 `json:"l,omitempty"`
	From   string    `json:"from"` // the first day and the last
	To     string    `json:"to"`
}

// ChartOf has the last n days of a stock, as weeks where they are asked for;
// without candles there are the closes alone. No source is asked. False when
// there are no days.
func (s *Store) ChartOf(symbol string, n int, weeks, candles bool) (Chart, bool) {
	kept := s.keptDays(symbol)
	if len(kept) < 2 {
		return Chart{}, false
	}
	days := kept[max(len(kept)-n, 0):]
	out := Chart{From: dateText(days[0].Day), To: dateText(days[len(days)-1].Day)}
	if weeks {
		days = weeksOf(days)
	}
	for _, b := range days {
		out.Closes = append(out.Closes, price(b.C))
		if candles {
			out.Opens, out.Highs, out.Lows = append(out.Opens, price(b.O)), append(out.Highs, price(b.H)), append(out.Lows, price(b.L))
		}
	}
	return out, len(out.Closes) > 1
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

// weeksOf puts the days of each week, from Monday on, into one bar, which has
// the day of the first of them.
func weeksOf(days []DayBar) []DayBar {
	monday := func(day int32) int32 {
		return day - (int32(time.Unix(int64(day)*86_400, 0).UTC().Weekday())+6)%7
	}
	var out []DayBar
	for _, b := range days {
		if n := len(out); n > 0 && monday(out[n-1].Day) == monday(b.Day) {
			w := &out[n-1]
			w.H, w.L, w.C, w.V = max(w.H, b.H), min(w.L, b.L), b.C, w.V+b.V
			continue
		}
		out = append(out, b)
	}
	return out
}

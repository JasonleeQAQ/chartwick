package markets

import (
	"math"

	"chartwick/internal/stats"
)

// What was traded in the last 5 and 21 sessions, the one that runs among them.
func init() {
	for id, of := range map[string]func(*stats.Figures) *float64{
		"volumeW": func(f *stats.Figures) *float64 { return &f.WeekVolume }, "volumeM": func(f *stats.Figures) *float64 { return &f.MonthVolume },
		"turnoverW": func(f *stats.Figures) *float64 { return &f.WeekTurnover }, "turnoverM": func(f *stats.Figures) *float64 { return &f.MonthTurnover },
	} {
		technicals[id] = of
		numbers[id] = func(r *Row) *float64 {
			if r.figures == nil {
				return nil
			}
			return known(math.Round(*of(r.figures)))
		}
	}
}

// Line is a small chart of a stock.
type Line struct {
	Closes []float64 `json:"closes"` // of each day, oldest first, the last one so far
	From   string    `json:"from"`
	To     string    `json:"to"`
}

// Line has the closes of a stock's last n days out of what is kept: nobody is
// asked for them. False when there are none.
func (s *Store) Line(symbol string, n int) (Line, bool) {
	d := s.days
	if d == nil {
		return Line{}, false
	}
	now := s.now()
	s.mu.Lock()
	q := s.kept.Quotes[symbol]
	s.mu.Unlock()
	d.mu.Lock()
	note, ok := d.notes[symbol]
	d.mu.Unlock()
	if !ok || !note.usable(now, lastOver(now)) {
		return Line{}, false
	}
	kept, _, ok := d.withNow(symbol, q)
	if !ok || len(kept.bars) < 2 {
		return Line{}, false
	}
	days := kept.bars[max(len(kept.bars)-n, 0):]
	out := Line{Closes: make([]float64, len(days)), From: dateText(days[0].Day), To: dateText(days[len(days)-1].Day)}
	for i, b := range days {
		out.Closes[i] = price(b.C)
	}
	return out, true
}

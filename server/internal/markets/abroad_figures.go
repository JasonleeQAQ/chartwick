package markets

import (
	"log"
	"math"
	"time"

	"candle/market"

	"chartwick/internal/stats"
)

// follows puts the day of a quote after those that are kept. The close before
// that the quote tells must be the last one kept, but for a dividend: that is
// taken off the prices before, as the source does. Else a day is missing, or
// there was a split, and the days are to be read again.
func (s *stockDays) follows(q market.AbroadQuote, day int32) fit {
	b := DayBar{Day: day, O: float32(q.Open), H: float32(q.High), L: float32(q.Low), C: float32(q.Price), V: float32(q.Volume)}
	last := s.last()
	switch {
	case day <= max(last.Day, s.upTo):
		return notTraded
	case q.Volume <= 0: // it rests; the source repeats the price before
		return notTraded
	case !b.whole() || !(q.Prev > 0) || !(last.C > 0):
		return doesNotFit
	}
	before := price(last.C)
	off := q.Prev - before
	if math.Abs(off) <= max(0.0006, before*2e-5) {
		off = 0
	} else if off/before < -0.07 || off > 0 {
		return doesNotFit
	}
	out := make([]DayBar, 0, len(s.bars)+1)
	for _, d := range s.bars[max(len(s.bars)+1-DaysKept, 0):] {
		if off != 0 {
			by := func(v float32) float32 { return float32(float64(v) + off) }
			if d.O, d.H, d.L, d.C = by(d.O), by(d.H), by(d.L), by(d.C); !d.whole() {
				return doesNotFit
			}
		}
		out = append(out, d)
	}
	s.bars, s.upTo = append(out, b), day
	return fits
}

// addDays puts the day that is over after the days before, and says whether any
// was. The table has been read after its end.
func (a *Abroad) addDays(name string, over int32) bool {
	d, h := a.days, abroadMarkets()[name].hours
	quotes := map[string]market.AbroadQuote{}
	a.mu.Lock()
	d.mu.Lock()
	for s, n := range d.notes {
		if marketOf(s) != name || !n.whole() || n.upTo >= over {
			continue
		}
		if q, ok := a.kept.Tables[name].Quotes[s]; ok && h.dayAt(q.At) > n.upTo && h.dayAt(q.At) <= over {
			quotes[s] = q
		}
	}
	d.mu.Unlock()
	a.mu.Unlock()
	added, gaps := 0, 0
	for s, q := range quotes {
		if a.ctx.Err() != nil {
			return false
		}
		kept, err := readDays(d.dir, fileOf(s))
		if err != nil {
			d.mu.Lock()
			delete(d.notes, s)
			d.mu.Unlock()
			continue
		}
		switch kept.follows(q, h.dayAt(q.At)) {
		case fits:
			added++
		case notTraded:
			kept.upTo = max(kept.upTo, h.dayAt(q.At))
		default:
			kept.gap = true
			gaps++
		}
		if err := d.write(s, kept); err != nil {
			log.Printf("warn markets abroad days %s err=%v", s, err)
			return added > 0
		}
	}
	if len(quotes) > 0 {
		log.Printf("markets abroad days %s day=%s added=%d gaps=%d", name, dateText(over), added, gaps)
	}
	return len(quotes) > 0
}

// workOut works out the figures of a market that are not of its present days
// and quotes. No lock is held meanwhile that anybody waits for.
func (a *Abroad) workOut(name string) {
	d := a.days
	if d == nil {
		return
	}
	d.working.Lock()
	defer d.working.Unlock()
	quotes, notes, have := a.daysOf(name)
	for s, n := range notes {
		if a.ctx.Err() != nil {
			return
		}
		q, f := quotes[s], have[s]
		if n.whole() && (f.version != n.version || f.got != q.At) {
			a.figure(name, s, n, q, nil)
		} else if !n.whole() && f.version > 0 {
			d.mu.Lock()
			delete(d.figures, s)
			d.mu.Unlock()
		}
	}
}

func (a *Abroad) daysOf(name string) (quotes map[string]market.AbroadQuote, notes map[string]dayNote, have map[string]figured) {
	d := a.days
	quotes, notes, have = map[string]market.AbroadQuote{}, map[string]dayNote{}, map[string]figured{}
	a.mu.Lock()
	defer a.mu.Unlock()
	d.mu.Lock()
	defer d.mu.Unlock()
	for s, n := range d.notes {
		if marketOf(s) == name {
			quotes[s], notes[s], have[s] = a.kept.Tables[name].Quotes[s], n, d.figures[s]
		}
	}
	return quotes, notes, have
}

// figure works out one stock: all figures, and the lines besides. The caller
// holds no lock: a file is read.
func (a *Abroad) figure(name, symbol string, n dayNote, q market.AbroadQuote, lines []string) figured {
	d, h := a.days, abroadMarkets()[name].hours
	out := figured{version: n.version, got: q.At, lines: map[string][]float64{}}
	kept, err := readDays(d.dir, fileOf(symbol))
	if err == nil && q.At > 0 && h.dayAt(q.At) > kept.upTo {
		if out.live = kept.follows(q, h.dayAt(q.At)) == fits; !out.live && q.Volume > 0 {
			err = ErrNoDays // it fits when the days have been read again
		}
	}
	if err == nil {
		bars := ofDay(kept.bars)
		f := stats.FiguresOf(bars, !out.live)
		out.of, out.day, out.n = &f, kept.last().Day, len(bars)
		for _, id := range lines {
			line, of, chosen := lineOf(id)
			if !chosen {
				line, of = id, 14 // the RSI's; the others have no number
			}
			out.lines[id] = stats.Line(bars, line, of, crossBars+1)
		}
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.notes[symbol].version == n.version {
		d.figures[symbol] = out
	}
	return out
}

// addFigures gives the rows of a market their figures and the lines that are
// asked for, and says what there is.
func (a *Abroad) addFigures(name string, rows []Row, lines []string) *Technical {
	d := a.days
	if d == nil {
		return nil
	}
	quotes, notes, have := a.daysOf(name)
	if len(lines) > 0 {
		d.working.Lock() // two pages with the same question are answered by one work
		_, _, have = a.daysOf(name)
		for s, n := range notes {
			if n.whole() && !have[s].has(lines) {
				have[s] = a.figure(name, s, n, quotes[s], lines)
			}
		}
		d.working.Unlock()
	}
	out, day, live := &Technical{}, int32(0), false
	for i := range rows {
		f := have[rows[i].Symbol]
		if f.of == nil {
			continue
		}
		rows[i].figures, rows[i].lines = f.of, f.lines
		out.Stocks++
		if f.day > day || f.day == day && f.live {
			day, live = f.day, f.live
		}
	}
	if day > 0 {
		out.Day, out.Live = dateText(day), live
	}
	now := a.now()
	wanted := a.wantedDays([]string{name})
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, s := range wanted {
		if n, ok := d.notes[s]; !ok || n.gap {
			out.Left++
		}
	}
	if until := d.state.Until[laneOf(name)]; out.Left > 0 && until > now.UnixMilli() {
		out.Next = until / 1000
	} else if out.Left > 0 {
		out.Until = now.Add(time.Duration(out.Left) * daysPause).Unix()
	}
	return out
}

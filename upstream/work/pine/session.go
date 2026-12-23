package pine

import (
	"strings"
	"time"

	"candle/market"
)

// When bars are complete. A bar's size is not enough to tell: a stock's day
// that opens at 9:30 ends at 16:00, not a day later, and its last hour is half
// a one. What trades meanwhile elsewhere was not known at that close.

// tradingHours are when a symbol's bars are made: from and to are minutes of
// its day, to the end of the last hours; with from after to they begin the
// evening before. Without on it trades round the clock, or nobody knows.
type tradingHours struct {
	spec     string
	loc      *time.Location
	from, to int
	on       bool
	// The last answer of nextClose holds from since up to till.
	since, till int64
}

func hoursOf(env *Env) string {
	switch info := env.Info; {
	case info == nil:
		return ""
	case info.Trades != "" || info.Session == "extended":
		return info.Trades
	default:
		return info.Hours
	}
}

func readHours(spec string, loc *time.Location) tradingHours {
	none := tradingHours{spec: spec, loc: loc}
	z := none
	hours, _, _ := strings.Cut(spec, ":")
	for k, part := range strings.Split(hours, ",") {
		from, to, ok := sessionHours(part)
		if !ok || from == to {
			return none
		}
		if k == 0 {
			z.from = from
		}
		z.to, z.on = to, true
	}
	return z
}

// trades is when m's symbol does.
func (m *Machine) trades() *tradingHours {
	if spec := hoursOf(&m.env); m.traded.spec != spec || m.traded.loc != m.env.Loc {
		m.traded = readHours(spec, m.env.Loc)
	}
	return &m.traded
}

func (z *tradingHours) overnight() bool { return z.on && z.from > z.to }

// nextClose is the first end of trading after t.
func (z *tradingHours) nextClose(t int64) int64 {
	if t >= z.since && t < z.till {
		return z.till
	}
	d := time.UnixMilli(t).In(z.loc)
	for day := d.Day(); ; day++ {
		if c := time.Date(d.Year(), d.Month(), day, z.to/60, z.to%60, 0, 0, z.loc).UnixMilli(); c > t {
			z.since, z.till = t, c
			return c
		}
	}
}

// closeBefore is the end of the last day of trading before the day d.
func (z *tradingHours) closeBefore(d time.Time) int64 {
	d = d.AddDate(0, 0, -1)
	for d.Weekday() == time.Saturday || d.Weekday() == time.Sunday {
		d = d.AddDate(0, 0, -1)
	}
	return time.Date(d.Year(), d.Month(), d.Day(), z.to/60, z.to%60, 0, 0, z.loc).UnixMilli()
}

// dayStart is a DayOf by z: days begin as trading does, else at midnight.
func (z tradingHours) dayStart(t int64) int64 {
	d := time.UnixMilli(t).In(z.loc)
	if !z.on {
		return time.Date(d.Year(), d.Month(), d.Day(), 0, 0, 0, 0, z.loc).UnixMilli()
	}
	open := time.Date(d.Year(), d.Month(), d.Day(), z.from/60, z.from%60, 0, 0, z.loc)
	if z.overnight() && open.UnixMilli() > t {
		open = open.AddDate(0, 0, -1)
	}
	return open.UnixMilli()
}

// BarEnd is when the bar of env's chart opening at t is complete, by the
// clock and the hours of its symbol. It knows no holidays and no short days.
func BarEnd(env Env, t int64) int64 {
	if env.Loc == nil {
		env.Loc = time.UTC
	}
	return (&Machine{env: env}).barClose(t)
}

func (m *Machine) barClose(t int64) int64 {
	z := m.trades()
	if ms := m.env.IntervalMs; ms < dayMs {
		end := t + ms
		if dayMs%ms != 0 { // the day's last bar is shorter
			if d := m.dayOf(t); d <= t {
				if next := m.periodEnd("D", d); next > t {
					end = min(end, next)
				}
			}
		}
		if z.on {
			end = min(end, z.nextClose(t))
		}
		return end
	}
	return m.periodClose(m.env.Period, t)
}

// periodClose is when the last bar of the days, weeks or months tf that t is
// in is complete.
func (m *Machine) periodClose(tf string, t int64) int64 {
	if z := m.trades(); z.on {
		if n, u, ok := parseTF(tf); ok && (u == 'D' || u == 'W' || u == 'M') {
			// A bar may be stamped at a midnight before its day, by another clock.
			_, next := m.span(n, u, m.dateOf(t))
			c := z.closeBefore(next)
			for c <= t {
				_, next = m.span(n, u, next)
				c = z.closeBefore(next)
			}
			return c
		}
	}
	return m.periodEnd(tf, m.periodOf(tf, t))
}

// closing is when the period tf that starts at start is over for trading.
func (m *Machine) closing(tf string, start int64) int64 {
	if tfMillis(tf, m.env) >= dayMs {
		return m.periodClose(tf, start)
	}
	end := m.periodEnd(tf, start)
	if z := m.trades(); z.on {
		end = min(end, z.nextClose(start))
	}
	return end
}

// barEnd is when bar i of m ends: as long after it opens as its size says,
// or as the next one opens.
func (m *Machine) barEnd(i int) int64 {
	t := m.bars[i].T
	end := t + m.env.IntervalMs
	if m.env.IntervalMs >= dayMs {
		end = m.periodEnd(m.env.Period, m.periodOf(m.env.Period, t))
	}
	if i+1 < len(m.bars) {
		end = min(end, m.bars[i+1].T)
	}
	return end
}

// closeOf is when bar i of m is complete.
func (m *Machine) closeOf(i int) int64 {
	end := m.barClose(m.bars[i].T)
	if i+1 < len(m.bars) {
		end = min(end, m.bars[i+1].T)
	}
	return end
}

// endsOf is when each of bars, those of env's symbol, is complete.
func endsOf(bars []market.Bar, env Env) []int64 {
	of := &Machine{env: env, foreign: true}
	of.bars = bars
	out := make([]int64, len(bars))
	for i := range bars {
		out[i] = of.closeOf(i)
	}
	return out
}

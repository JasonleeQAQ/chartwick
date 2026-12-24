package market

import (
	"cmp"
	"context"
	"errors"
	"math"
	"slices"
	"time"
)

// withSession puts the session of q at the end of days, a market's raw days
// oldest first, or brings its bar there up to date. It is false when the quote
// adds nothing: it is of a day before the last, of none, or not whole.
func (m backupMarket) withSession(days []Bar, q sessionQuote) ([]Bar, bool) {
	n := len(days)
	if q.day == 0 || !(q.Last > 0) || math.IsInf(q.Last, 0) {
		return days, false
	}
	if n > 0 && days[n-1].T >= q.day {
		last := days[n-1]
		if last.T > q.day {
			return days, false
		}
		last.C = q.Last
		last.H, last.L = max(last.H, q.h, q.Last), min(last.L, q.Last)
		if q.l > 0 {
			last.L = min(last.L, q.l)
		}
		last.V = max(last.V, q.v)
		if m.kind == backupFuture && q.o >= last.L && q.o <= last.H {
			last.O = q.o // the list has the close before in its place while the day goes on
		}
		return append(slices.Clone(days[:n-1]), last), true
	}
	if !q.whole() {
		return days, false
	}
	if n > 0 {
		// The day before under a new date: the source has not begun the session.
		if last := days[n-1]; q.o == last.O && q.h == last.H && q.l == last.L {
			return days, false
		}
	}
	if m.newYork() {
		open, _, ok := USSessionOf(q.day + 12*3_600_000)
		if !ok || q.At < open {
			return days, false
		}
	}
	return append(slices.Clone(days), q.bar()), true
}

// newYork is whether m trades in the regular hours of New York's exchanges.
func (m backupMarket) newYork() bool { return m.kind == backupUS || IsUSIndex(m.id) }

// lacking are the days, as midnights, with a session begun by now that days
// does not have at its end: at most those of the last week and a half, for a
// stock that is no longer traded has none to come.
func lacking(days []Bar, now time.Time) []int64 {
	if len(days) == 0 {
		return nil
	}
	var out []int64
	last := days[len(days)-1].T
	for t := nextDay(last, 1, newYork); t <= now.UnixMilli(); t = nextDay(t, 1, newYork) {
		if len(out) >= 8 {
			return nil
		}
		if open, _, ok := USSessionOf(t + 12*3_600_000); ok && open <= now.UnixMilli() {
			out = append(out, t)
		}
	}
	return out
}

// daysOf makes the bars of the wanted days out of bars of minutes.
func daysOf(minutes []Bar, wanted []int64, loc *time.Location) []Bar {
	var out []Bar
	for _, b := range minutes {
		t := midnight(time.UnixMilli(b.T), loc)
		if !slices.Contains(wanted, t) {
			continue
		}
		if n := len(out); n > 0 && out[n-1].T == t {
			out[n-1] = joinBar(out[n-1], b)
			continue
		}
		b.T = t
		out = append(out, b)
	}
	return out
}

// rawDays are Sina's days of a US stock as they were traded.
func (b Backup) rawDays(ctx context.Context, m backupMarket) ([]Bar, error) {
	return kept(b, "days "+m.id, daysAge, func() ([]Bar, error) { return b.sinaRawDays(ctx, m) })
}

// usDays are a US stock's days up to now, 前复权.
func (b Backup) usDays(ctx context.Context, m backupMarket) ([]Bar, error) {
	raw, err := b.rawDays(ctx, m)
	if err != nil {
		return nil, err
	}
	now := b.time()
	q, qerr := b.session(ctx, m)
	days, source := raw, "Sina"
	missing := lacking(days, now)
	if qerr == nil && len(missing) > 0 {
		missing = slices.DeleteFunc(missing, func(t int64) bool { return t == q.day && q.whole() })
	}
	if len(missing) > 0 {
		// Sina adds a day to its list hours after it: its minutes have it before.
		mins, err := kept(b, "minutes for days "+m.id, histAge, func() ([]Bar, error) { return b.sinaRawMinutes(ctx, m, 60) })
		if err == nil {
			days = append(slices.Clone(days), daysOf(mins, missing, newYork)...)
		}
	}
	at := int64(0)
	if qerr == nil {
		var ok bool
		if days, ok = m.withSession(days, q); ok {
			at = q.At
		}
	}
	// A factor of today is only known since today.
	factors, _ := b.qfqCache().since(ctx, b, m.code, max(q.day, lastUSOpen(now.UnixMilli())))
	days = slices.Clone(days)
	if qerr == nil {
		sameBasis(days, q, factors)
	}
	inShares(days, factors)
	if !b.SplitsOnly {
		factors = inProportion(factors, raw)
	}
	b.applySinaQfq(days, factors)
	b.note(m.id, "days", backupNote{source: source, at: at, missing: len(lacking(days, now)) > 0})
	return days, nil
}

// basis is what the prices before the session of q are to be multiplied by, 1
// nearly always. When a split is in the quote but not yet in the factors, the
// quote's close before the session is a fraction of the last close there was.
// Only that says so: a price can fall by half without a split, that cannot.
func basis(before Bar, q sessionQuote, factors []sinaQfqFactor) float64 {
	if !(q.Open > 0) || !(before.C > 0) || slices.ContainsFunc(factors, func(f sinaQfqFactor) bool { return f.t == q.day }) {
		return 1
	}
	if len(lacking([]Bar{{T: midnight(time.UnixMilli(before.T), newYork)}}, time.UnixMilli(q.day-1))) > 0 {
		return 1 // that is no close of the day before
	}
	r := q.Open / before.C
	if math.IsInf(r, 0) || r > 0.9 && r < 1.1 { // a dividend, a correction
		return 1
	}
	return r
}

// sameBasis takes the bars before the session of q to its prices and shares.
func sameBasis(bars []Bar, q sessionQuote, factors []sinaQfqFactor) {
	n := 0
	for n < len(bars) && bars[n].T < q.day {
		n++
	}
	if q.day == 0 || n == 0 || n == len(bars) {
		return
	}
	if r := basis(bars[n-1], q, factors); r != 1 {
		for i := range bars[:n] {
			d := &bars[i]
			d.O, d.H, d.L, d.C, d.V = d.O*r, d.H*r, d.L*r, d.C*r, math.Round(d.V/r)
		}
	}
}

// indexDays are an index's days up to now.
func (b Backup) indexDays(ctx context.Context, m backupMarket) ([]Bar, error) {
	source := "Naver"
	raw, err := kept(b, "days "+m.id, histAge, func() ([]Bar, error) {
		got, err := b.naverDays(ctx, m)
		if err == nil && len(got) == 0 {
			err = errors.New("naver: no days")
		}
		return got, err
	})
	if err != nil && ctx.Err() == nil && (m.newYork() || m.id == "CBOE:VIX") {
		raw, err = kept(b, "other days "+m.id, daysAge, func() ([]Bar, error) {
			if m.id == "CBOE:VIX" {
				return b.cboeDays(ctx, m)
			}
			return b.sinaRawDays(ctx, m)
		})
		source = map[bool]string{true: "Cboe", false: "Sina"}[m.id == "CBOE:VIX"]
	}
	if err != nil {
		return nil, err
	}
	days := slices.Clone(raw)
	at := int64(0)
	q, qerr := b.session(ctx, m)
	if qerr == nil {
		if source == "Sina" && otherVolume(m.id) {
			q.v = 0
		}
		var ok bool
		if days, ok = m.withSession(days, q); ok {
			at = q.At
		}
	}
	missing := false
	if m.newYork() {
		if want := lacking(days, b.time()); len(want) > 0 {
			if mins, err := b.minutesForDays(ctx, m); err == nil {
				days = append(days, daysOf(mins, want, newYork)...)
			}
			missing = len(lacking(days, b.time())) > 0
		}
	} else if qerr == nil && q.day > 0 && len(days) > 0 {
		missing = days[len(days)-1].T < q.day
	}
	b.note(m.id, "days", backupNote{source: source, at: at, missing: missing})
	return days, nil
}

// futureDays are a CME contract's days up to now.
func (b Backup) futureDays(ctx context.Context, m backupMarket) ([]Bar, error) {
	raw, err := kept(b, "days "+m.id, histAge, func() ([]Bar, error) {
		if m.next != "" {
			return b.nextDays(ctx, m)
		}
		return b.sinaFutureDays(ctx, m)
	})
	if err != nil {
		return nil, err
	}
	days, n := b.opens(ctx, m, slices.Clone(raw)), backupNote{source: "Sina"}
	if q, err := b.session(ctx, m); err == nil {
		var ok bool
		if days, ok = m.withSession(days, q); ok {
			n.at = q.At
		}
		n.missing = q.day > 0 && len(days) > 0 && days[len(days)-1].T < q.day
	}
	b.note(m.id, "days", n)
	return days, nil
}

// opens puts right the opens of a contract's days. In Sina's list some of them,
// of Mondays mostly, are only the close of the day before, up to 2 % from where
// trading began. The first of its hours after that day is close to it, not the
// same: it counts where the two are clearly apart. Older days have only their
// range to tell by: an open outside of it goes to its edge.
func (b Backup) opens(ctx context.Context, m backupMarket, days []Bar) []Bar {
	const apart = 0.001
	var hours []Bar
	if m.next == "" { // a second month has too few trades to tell
		hours, _ = kept(b, "opens "+m.id, opensAge, func() ([]Bar, error) { return b.sinaFutureRaw(ctx, m.code, 60) })
	}
	for i := len(days) - 1; i >= 0; i-- { // the newest first: each needs the close before as it was
		d := &days[i]
		if i > 0 && d.O == days[i-1].C {
			if o, ok := firstPrice(hours, sessionEnd(days[i-1].T), sessionEnd(d.T)); ok {
				if m.tick > 0 {
					o = math.Round(o/m.tick) * m.tick
				}
				if math.Abs(o/d.O-1) > apart {
					d.O = o
				}
			}
		}
		d.O = min(max(d.O, d.L), d.H)
	}
	return days
}

// firstPrice is the open of the first of hours from begins and before ends,
// false when they do not reach back that far.
func firstPrice(hours []Bar, begins, ends int64) (float64, bool) {
	if len(hours) == 0 || hours[0].T > begins {
		return 0, false
	}
	at, _ := slices.BinarySearchFunc(hours, begins, func(h Bar, t int64) int { return cmp.Compare(h.T, t) })
	if at == len(hours) || hours[at].T >= ends {
		return 0, false
	}
	return hours[at].O, true
}

// sessionEnd is when the CME's day of a bar at t, midnight in New York, ends.
func sessionEnd(t int64) int64 {
	d := time.UnixMilli(t).In(newYork)
	return time.Date(d.Year(), d.Month(), d.Day(), 17, 0, 0, 0, newYork).UnixMilli()
}

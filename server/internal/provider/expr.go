package provider

import (
	"slices"
	"strings"
	"time"

	"candle/market"

	"chartwick/internal/symexpr"
)

// exprOf is the expression s writes, nil where it is a plain symbol.
func exprOf(s string) *symexpr.Expr {
	if !strings.ContainsAny(s, "+-*/^(") {
		return nil
	}
	e, err := symexpr.Parse(s)
	if err != nil || e.Single() {
		return nil
	}
	return e
}

// IsExpr is whether sym is arithmetic over symbols and not a symbol.
func IsExpr(sym string) bool { return exprOf(sym) != nil }

// baseLeg is the leg of e whose bars the others are laid on: the one that is
// open the least. Its times, hours and days are the expression's.
func baseLeg(e *symexpr.Expr) int {
	best, rank := 0, 3
	for i, l := range e.Legs {
		in, _ := market.InstrumentOf(l)
		r := 2 // open all day
		switch {
		case market.IsListed(l) && !in.FX && !in.Future:
			r = 0
		case market.IsListed(l):
			r = 1
		}
		if r < rank {
			best, rank = i, r
		}
	}
	return best
}

// BaseSymbol is sym, or for an expression the leg that gives its days, hours
// and time zone.
func BaseSymbol(sym string) string {
	if e := exprOf(sym); e != nil {
		return e.Legs[baseLeg(e)]
	}
	return sym
}

// ShortName is what a symbol reads as without its exchange: "AAPL",
// "AAPL/MSFT".
func ShortName(sym string) string {
	short := func(s string) string {
		if _, code, ok := strings.Cut(s, ":"); ok && code != "" {
			return code
		}
		return s
	}
	if e := exprOf(sym); e != nil {
		return e.Short(short)
	}
	return short(sym)
}

// exprSessions are those every leg has. One leg's extended hours mean
// nothing where another has none.
func exprSessions(e *symexpr.Expr) []string {
	for _, l := range e.Legs {
		if len(Sessions(l)) < 2 || DefaultSession(l) != DefaultSession(e.Legs[0]) {
			return []string{SessionRTH}
		}
	}
	return []string{SessionRTH, SessionETH}
}

// barKey says which bars of different markets belong together: their opening
// time, and for days and longer the calendar day, which markets count in
// their own zones. A bar goes with the last one of another market whose key
// is less than reach before its own.
func barKey(sym, interval string) (key func(t int64) int64, reach int64) {
	size, _ := SplitInterval(interval)
	iv, ok := market.ParseInterval(size)
	if !ok || iv.Intraday() {
		return func(t int64) int64 { return t }, max(IntervalMs(size), 1)
	}
	loc, err := time.LoadLocation(ZoneOf(sym))
	if err != nil {
		loc = time.UTC
	}
	return func(t int64) int64 {
		at := time.UnixMilli(t).In(loc)
		d := time.Date(at.Year(), at.Month(), at.Day(), 0, 0, 0, 0, time.UTC)
		switch iv.Unit {
		case 'w':
			d = d.AddDate(0, 0, -(int(d.Weekday())+6)%7)
		case 'M':
			d = d.AddDate(0, 0, 1-d.Day())
		}
		return d.UnixMilli()
	}, IntervalMs(size)
}

// joinBars works e out over the bars of its legs. There is a bar only where
// every leg has one. Its open, high, low and close are the expression of the
// legs' opens, highs, lows and closes, and then the highest and lowest of the
// four become the high and low: what the spread did inside the bar cannot be
// known from the legs' bars.
func joinBars(e *symexpr.Expr, interval string, legs [][]Bar) []Bar {
	base := baseLeg(e)
	keys := make([]func(int64) int64, len(legs))
	var reach int64
	for i, l := range e.Legs {
		keys[i], reach = barKey(l, interval)
	}
	at := make([]int, len(legs)) // how many bars of the leg are not after the base's
	v := [4][]float64{}
	for k := range v {
		v[k] = make([]float64, len(legs))
	}
	out := make([]Bar, 0, len(legs[base]))
next:
	for _, b := range legs[base] {
		key := keys[base](b.T)
		for i, bars := range legs {
			x := b
			if i != base {
				for at[i] < len(bars) && keys[i](bars[at[i]].T) <= key {
					at[i]++
				}
				if at[i] == 0 || keys[i](bars[at[i]-1].T) <= key-reach {
					continue next
				}
				x = bars[at[i]-1]
			}
			v[0][i], v[1][i], v[2][i], v[3][i] = x.O, x.H, x.L, x.C
		}
		var r [4]float64
		for k := range v {
			x, ok := e.Eval(v[k])
			if !ok {
				continue next
			}
			r[k] = x
		}
		out = append(out, Bar{T: b.T, O: r[0], H: slices.Max(r[:]), L: slices.Min(r[:]), C: r[3]})
	}
	return out
}

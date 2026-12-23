package market

import (
	"context"
	"fmt"
	"math"
	"time"
)

// Action is a dividend or a split of a US stock on its ex-date.
type Action struct {
	Date     string  // YYYY-MM-DD in New York
	Dividend float64 // a share, in the shares of that day; 0 for a split
	New, Old int     // four new shares for one old: 4, 1; 0 for a dividend
	// Unsure marks a dividend whose amount the sources do not agree on.
	Unsure bool
	// When the dividend was declared, who had to hold the share, and when it is
	// paid: YYYY-MM-DD, "" where not known.
	Declared, Record, Paid string
}

// Actions are a US stock's dividends and splits, oldest first, worked out of
// the factors Sina adjusts its history with, its dividends as settled has them.
// There is nothing that is still to come.
func (b Backup) Actions(ctx context.Context, symbol string) ([]Action, error) {
	m, ok := backupMarketOf(symbol)
	if !ok || m.kind != backupUS {
		return nil, fmt.Errorf("backup: no actions of %q", symbol)
	}
	factors, err := b.qfqCache().since(ctx, b, m.code, lastUSOpen(b.time().UnixMilli()))
	if err != nil {
		return nil, fmt.Errorf("sina: %w", err)
	}
	return actionsOf(factors), nil
}

// actionsOf compares each factor with the one before. A price p of the older
// time stands in the chart as p*f+c, so a dividend d at the newer one is
// (c-older c)/f, and a split of n for o changes f by n/o. A change of f that is
// no such ratio is a spin-off's: it is left out.
func actionsOf(factors []sinaQfqFactor) []Action {
	var out []Action
	for i := 1; i < len(factors); i++ {
		older, newer := factors[i-1], factors[i]
		date := time.UnixMilli(newer.t).In(newYork).Format(time.DateOnly)
		ratio := newer.f / older.f
		if math.Abs(ratio-1) > 1e-6 {
			if n, o, ok := splitRatio(ratio); ok {
				out = append(out, Action{Date: date, New: n, Old: o})
			}
		}
		if d := math.Round((newer.c-older.c)/newer.f*1e4) / 1e4; d >= 0.0005 {
			a := Action{Date: date, Dividend: d, Unsure: newer.unsure}
			if p := newer.of; p != nil {
				a.Declared, a.Record, a.Paid = p.declared, p.record, p.paid
			}
			out = append(out, a)
		}
	}
	return out
}

// splitRatio finds the n for o that splits are made in: 4:1, 3:2, 1:10, 21:20.
func splitRatio(r float64) (n, o int, ok bool) {
	near := func(n, o int) bool { return math.Abs(float64(n)/float64(o)/r-1) < 5e-4 }
	for small := 1; small <= 5; small++ {
		if n := int(math.Round(r * float64(small))); n >= 1 && n <= 100 && near(n, small) {
			return n, small, true
		}
		if o := int(math.Round(float64(small) / r)); o >= 1 && o <= 1000 && small <= 1 && near(small, o) {
			return small, o, true
		}
	}
	if near(21, 20) || near(11, 10) {
		return map[bool]int{true: 21, false: 11}[near(21, 20)], map[bool]int{true: 20, false: 10}[near(21, 20)], true
	}
	return 0, 0, false
}

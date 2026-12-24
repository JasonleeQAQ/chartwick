package provider

import (
	"context"
	"slices"
	"strings"
	"sync"
	"time"

	"candle/market"
)

// rollsFor is how long the rolls of a contract are taken for known: a new one
// comes four times a year, or twelve.
const rollsFor = time.Hour

// weekDays are enough days to put together any bar of weeks or months again
// that a roll lies in, of the months whose rolls are known.
const weekDays = 800

// Rolled is whether sym is a continuous contract whose changes of month are
// known, so that its older bars can be had without the jumps between months.
func Rolled(sym string) bool { return !IsExpr(sym) && market.HasRolls(sym) }

// BackAdjusted is whether a Series' interval is of prices without the jumps
// between contract months.
func BackAdjusted(interval string) bool { return strings.HasSuffix(interval, backAdjusted) }

type (
	klines func(ctx context.Context, symbol, interval string, end int64, limit int) ([]Bar, error)
	stream func(ctx context.Context, symbol, interval string, fn func(Bar, bool, int64)) error
	rolls  func(ctx context.Context, symbol string) ([]market.Roll, error)
)

// BackKlines are bars as klines gives them, moved so that a continuous contract
// goes from month to month without a jump: the newest month has its own prices,
// each one before it is moved by all the gaps since. Rolls further back than
// those known stay as jumps; the bars before the first one known are all moved
// by the same.
func BackKlines(ctx context.Context, symbol, interval string, end int64, limit int, get klines, of rolls) ([]Bar, error) {
	base := strings.TrimSuffix(interval, backAdjusted)
	known, err := of(ctx, symbol)
	if err != nil {
		return nil, err
	}
	size, _ := SplitInterval(base)
	iv, _ := market.ParseInterval(size)
	long := !iv.Intraday() && size != "1d"
	till, ask := end, limit
	if long && end > 0 { // the bar after the last one tells where that ends
		till, ask = end+2*iv.Ms(), limit+2
	}
	bars, err := get(ctx, symbol, base, till, ask)
	if err != nil || len(bars) == 0 {
		return bars, err
	}
	bars = slices.Clone(bars)
	if iv.Intraday() {
		return backMinutes(bars, known, iv.Ms(), end, time.Now(), func(end int64, limit int) ([]Bar, error) {
			return get(ctx, symbol, base, end, limit)
		}), nil
	}
	var days []Bar
	for i, b := range bars {
		next := b.T + iv.Ms()*2
		if i+1 < len(bars) {
			next = bars[i+1].T
		}
		bars[i] = moved(b, gapsAfter(known, b.T))
		if !long || !slices.ContainsFunc(known, func(r market.Roll) bool { return r.Day > b.T && r.Day < next }) {
			continue
		}
		// Both months are in this bar: only its days tell how high and how low
		// each of them was.
		if days == nil {
			if days, err = get(ctx, symbol, "1d", 0, weekDays); err != nil {
				return nil, err
			}
		}
		if whole, ok := joined(days, known, b.T, next); ok {
			bars[i].H, bars[i].L, bars[i].C = whole.H, whole.L, whole.C
		}
	}
	if long && end > 0 {
		bars = slices.DeleteFunc(bars, func(b Bar) bool { return b.T > end })
		bars = bars[max(len(bars)-limit, 0):]
	}
	return bars, nil
}

// joined is one bar of the days from one time up to another, each moved by the
// gaps after it.
func joined(days []Bar, known []market.Roll, from, to int64) (Bar, bool) {
	var out Bar
	for _, d := range days {
		if d.T < from || d.T >= to {
			continue
		}
		d = moved(d, gapsAfter(known, d.T))
		if out.T == 0 {
			out = d
			continue
		}
		out.H, out.L, out.C = max(out.H, d.H), min(out.L, d.L), d.C
	}
	return out, out.T != 0
}

func moved(b Bar, by float64) Bar {
	if by != 0 {
		b.O, b.H, b.L, b.C = b.O+by, b.H+by, b.L+by, b.C+by
	}
	return b
}

// gapsAfter is the sum of the gaps of the rolls after day.
func gapsAfter(known []market.Roll, day int64) float64 {
	sum := 0.0
	for _, r := range known {
		if r.Day > day {
			sum += r.Gap
		}
	}
	return sum
}

// BackStream is the stream of the bars BackKlines gives. The newest month has
// its own prices, and minutes of a day of a roll are moved only after it, so days and what is shorter go through as they are; of a week
// or a month that began with another contract month the beginning is kept.
func BackStream(ctx context.Context, symbol, interval string, fn func(Bar, bool, int64), get klines, live stream, of rolls) error {
	base := strings.TrimSuffix(interval, backAdjusted)
	size, _ := SplitInterval(base)
	iv, _ := market.ParseInterval(size)
	if iv.Intraday() || size == "1d" {
		return live(ctx, symbol, base, fn)
	}
	var began Bar
	if got, err := BackKlines(ctx, symbol, interval, 0, 1, get, of); err != nil {
		return err
	} else if len(got) > 0 {
		began = got[len(got)-1]
	}
	return live(ctx, symbol, base, func(b Bar, closed bool, at int64) {
		if b.T == began.T {
			began.H, began.L, began.C, began.V = max(began.H, b.C), min(began.L, b.C), b.C, b.V
			b = began
		}
		if b.T >= began.T {
			fn(b, closed, at)
		}
	})
}

// rollCache keeps the rolls of each contract for a while.
type rollCache struct {
	mu    sync.Mutex
	known map[string]rollsAt
}

type rollsAt struct {
	list []market.Roll
	at   time.Time
}

// of asks ask for what is not known or too old. When that fails, older ones do.
func (c *rollCache) of(ctx context.Context, symbol string, ask rolls) ([]market.Roll, error) {
	c.mu.Lock()
	had, ok := c.known[symbol]
	c.mu.Unlock()
	if ok && time.Since(had.at) < rollsFor {
		return had.list, nil
	}
	list, err := ask(ctx, symbol)
	if err != nil {
		if ok {
			return had.list, nil
		}
		return nil, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.known == nil {
		c.known = map[string]rollsAt{}
	}
	c.known[symbol] = rollsAt{list, time.Now()}
	return list, nil
}

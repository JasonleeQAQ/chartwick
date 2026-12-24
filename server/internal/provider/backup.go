package provider

import (
	"context"
	"slices"
	"time"

	"candle/market"
)

// alignedBackup is OpenBar's backup for Yahoo with its bars on Yahoo's own
// grid. The backup counts minutes and hours from midnight, so that a US
// stock's hour is labelled 9:00 and a future's 4 hours begin at 16:00; on a
// chart that Yahoo began, those would stand beside the bars they repeat.
type alignedBackup struct {
	market.Backup
	session string // as SplitInterval gives it
}

// backupBases are sizes every backup source has or makes, longest first.
var backupBases = []string{"1h", "30m", "15m", "5m", "1m"}

func (b alignedBackup) Klines(ctx context.Context, symbol, interval string, end int64, limit int) ([]Bar, error) {
	in, ok := market.InstrumentOf(symbol)
	iv, ok2 := market.ParseInterval(interval)
	if !ok || !ok2 || in.FX {
		return b.Backup.Klines(ctx, symbol, interval, end, limit)
	}
	if !iv.Intraday() {
		bars, err := b.Backup.Klines(ctx, symbol, interval, end, limit)
		if interval == "1d" && !in.Future {
			for i := range bars { // from midnight to the open, as Yahoo has a day
				bars[i].T = in.SessionStart(bars[i].T + 12*3_600_000)
			}
		}
		return bars, err
	}

	start := DayStart(symbol, interval+"+"+b.session)
	regularOnly := b.session == SessionRTH && in.Future
	size := iv.Ms()
	if market.IsUSStock(symbol) || market.IsUSIndex(symbol) {
		return b.usKlines(ctx, symbol, size, start, end, limit)
	}
	base := backupBase(size, start, 0)
	if base == "" {
		return nil, ErrNoTimeframe
	}
	if base == interval && !regularOnly {
		return b.Backup.Klines(ctx, symbol, interval, end, limit)
	}
	baseMs := IntervalMs(base)
	last := end
	if end > 0 { // the group end is in, to its last bar
		s := start(end)
		last = s + floorDiv(end-s, size)*size + size - 1
	}
	src, err := b.Backup.Klines(ctx, symbol, base, last, (limit+1)*int(size/baseMs))
	if err != nil || len(src) == 0 {
		return nil, err
	}
	if regularOnly {
		src = slices.DeleteFunc(src, func(bar Bar) bool { return !market.InRTH(bar.T) })
		if len(src) == 0 {
			return nil, nil
		}
	}
	out := GroupBars(src, size, start)
	if len(out) > 0 && out[0].T < src[0].T { // its first bars are missing
		out = out[1:]
	}
	return out[max(len(out)-limit, 0):], nil
}

// usKlines are the bars of a US stock or index, whose hours open at 9:30
// at the source too: an hour's reach back twice as far as half hours do.
func (b alignedBackup) usKlines(ctx context.Context, symbol string, size int64, start func(int64) int64, end int64, limit int) ([]Bar, error) {
	base := backupBase(size, start, 30)
	if base == "" {
		return nil, ErrNoTimeframe
	}
	src, err := b.Backup.USMinutes(ctx, symbol, base)
	if err != nil {
		return nil, err
	}
	out := GroupBars(src, size, start)
	if len(out) > 0 && out[0].T < src[0].T && len(src) > 1 { // its first bars may be missing
		out = out[1:]
	}
	if end > 0 {
		out = slices.DeleteFunc(out, func(bar Bar) bool { return bar.T > end })
	}
	return out[max(len(out)-limit, 0):], nil
}

// GroupBars makes bars of size ms from shorter ones, counted from start of the
// day each is in.
func GroupBars(src []Bar, size int64, start func(int64) int64) []Bar {
	var out []Bar
	for _, bar := range src {
		s := start(bar.T)
		t := s + floorDiv(bar.T-s, size)*size
		if n := len(out); n > 0 && out[n-1].T == t {
			o := &out[n-1]
			o.H, o.L, o.C, o.V, o.Buy = max(o.H, bar.H), min(o.L, bar.L), bar.C, o.V+bar.V, o.Buy+bar.Buy
			continue
		}
		bar.T = t
		out = append(out, bar)
	}
	return out
}

// Stream asks again and again, as upstream's does, and passes on the newest
// bars when they change.
func (b alignedBackup) Stream(ctx context.Context, symbol, interval string, fn func(bar Bar, closed bool, at int64)) error {
	every := b.Every
	if every <= 0 {
		every = 5 * time.Second
	}
	var sent [2]Bar
	for {
		got, err := b.Klines(ctx, symbol, interval, 0, len(sent))
		if err != nil {
			return err
		}
		for _, bar := range got {
			if bar == sent[0] || bar == sent[1] || bar.T < sent[1].T && bar.T != sent[0].T {
				continue
			}
			fn(bar, false, time.Now().UnixMilli())
		}
		// A source that is behind the one before it does not take its place.
		if n := len(got); n > 0 && got[n-1].T >= sent[1].T {
			sent[1] = got[n-1]
			sent[0] = got[max(n-2, 0)]
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(every):
		}
	}
}

// backupBase is the longest size that divides both bars of size ms and the
// minutes from the hour's grid of the source, which begins so many minutes past
// the hour, to the start of the session: on it both grids are the same.
func backupBase(size int64, start func(int64) int64, grid int64) string {
	noon := time.Date(2026, 1, 7, 12, 0, 0, 0, newYork).UnixMilli()
	past := (start(noon) - grid*60_000) % 3_600_000
	for _, name := range backupBases {
		if ms := IntervalMs(name); size%ms == 0 && past%ms == 0 {
			return name
		}
	}
	return ""
}

var newYork = func() *time.Location {
	l, err := time.LoadLocation("America/New_York")
	if err != nil {
		return time.UTC
	}
	return l
}()

// newYorkAt is hour:minute in New York on the day of t, Unix ms.
func newYorkAt(t int64, hour, minute int) int64 {
	n := time.UnixMilli(t).In(newYork)
	return time.Date(n.Year(), n.Month(), n.Day(), hour, minute, 0, 0, newYork).UnixMilli()
}

func floorDiv(a, b int64) int64 {
	q := a / b
	if a%b < 0 {
		q--
	}
	return q
}

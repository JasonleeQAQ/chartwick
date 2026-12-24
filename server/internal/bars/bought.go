package bars

import (
	"cmp"
	"context"
	"encoding/binary"
	"math"
	"os"
	"slices"
	"time"

	"chartwick/internal/fsutil"
	"chartwick/internal/provider"
)

// How much of each bar's volume was bought lies in a file of its own beside the
// bars: those before it was kept read the bars as ever, and may write them
// anew without it. So each number is only believed with the time and the
// volume it was written with.
const (
	boughtExt    = ".buy" // after the whole name of the file of the bars
	boughtMagic  = "OBUY"
	boughtHeader = 8
	boughtRecord = 24
	// askBought is how long a series rests after its bought volume was asked for.
	askBought = 10 * time.Minute
	// mostBought is how many bars it is asked for at once.
	mostBought = 5000
)

func writeBought(path string, bars []provider.Bar) error {
	buf := make([]byte, boughtHeader, boughtHeader+len(bars)*boughtRecord)
	copy(buf, boughtMagic)
	buf[4] = 1
	for _, b := range bars {
		if b.Buy < 0 {
			continue
		}
		buf = binary.LittleEndian.AppendUint64(buf, uint64(b.T))
		buf = binary.LittleEndian.AppendUint64(buf, math.Float64bits(b.V))
		buf = binary.LittleEndian.AppendUint64(buf, math.Float64bits(b.Buy))
	}
	return fsutil.WriteFileAtomic(path, buf)
}

// readBought sets what bars bought by the file at path, and BuyUnknown where it
// does not say.
func readBought(path string, bars []provider.Bar) {
	for i := range bars {
		if bars[i].Buy = 0; bars[i].V > 0 {
			bars[i].Buy = provider.BuyUnknown
		}
	}
	data, err := os.ReadFile(path)
	if err != nil || len(data) < boughtHeader || string(data[:4]) != boughtMagic || data[4] != 1 {
		return
	}
	i := 0
	for data = data[boughtHeader:]; len(data) >= boughtRecord; data = data[boughtRecord:] {
		t := int64(binary.LittleEndian.Uint64(data))
		for i < len(bars) && bars[i].T < t {
			i++
		}
		if i == len(bars) {
			return
		}
		v, buy := math.Float64frombits(binary.LittleEndian.Uint64(data[8:])), math.Float64frombits(binary.LittleEndian.Uint64(data[16:]))
		if b := &bars[i]; b.T == t && b.V == v && buy >= 0 && buy <= v*(1+1e-9) {
			b.Buy = buy
		}
	}
}

func untold(b provider.Bar) bool { return b.Buy < 0 }

// fillBought asks the source again for bars that were kept before their bought
// volume was, and puts it in list and into the cache. What cannot be had
// stays unknown.
func (s *Store) fillBought(ctx context.Context, q Query, list []provider.Bar) {
	first := slices.IndexFunc(list, untold)
	if first < 0 {
		return
	}
	last := len(list) - 1
	for !untold(list[last]) {
		last--
	}
	first = max(first, last+1-mostBought)
	key := cacheKey{symbol: q.Symbol, interval: q.Interval}
	lk := s.lockKey(key)
	lk.Lock()
	defer lk.Unlock()
	now := s.now()
	s.mu.Lock()
	rests := now.Sub(s.boughtAt[key]) < askBought
	if !rests {
		s.boughtAt[key] = now
	}
	s.mu.Unlock()
	if rests {
		return
	}
	got, err := s.prov.Klines(ctx, q.Symbol, q.Interval, list[last].T, min(last-first+1, PageLimit(q.Interval)))
	if err != nil || len(got) == 0 {
		return
	}
	got = sortAndDedupe(got)
	take := func(list []provider.Bar) (n int) {
		for _, g := range got {
			i, ok := slices.BinarySearchFunc(list, g.T, func(b provider.Bar, t int64) int { return cmp.Compare(b.T, t) })
			if ok && untold(list[i]) && g.Buy >= 0 {
				// The volume with it: the two belong together.
				list[i].V, list[i].Buy = g.V, g.Buy
				n++
			}
		}
		return n
	}
	take(list)
	for _, window := range []bool{false, true} {
		key.window = window
		if e := s.loadEntry(key); e != nil && take(e.bars) > 0 {
			s.putEntry(e, true)
		}
	}
	if last-first+1 >= mostBought { // there is more to ask for
		s.mu.Lock()
		delete(s.boughtAt, cacheKey{symbol: q.Symbol, interval: q.Interval})
		s.mu.Unlock()
	}
}

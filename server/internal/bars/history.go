package bars

import (
	"context"
	"slices"

	"chartwick/internal/provider"
)

// historyPage is how many bars History asks the source for at a time.
const historyPage = 5000

// A HistoryQuery asks for a long row of bars that is not to be kept.
type HistoryQuery struct {
	Symbol   string
	Interval string
	From, To int64 // Unix ms, both included, 0 for no bound
	Before   int   // as many bars more before From, if there are any
	Max      int   // the newest that many at most
	// Loaded, when set, is told how many bars there are after each page.
	Loaded func(n int)
}

// History returns q's bars, oldest first, and whether older ones that were
// asked for are missing because of q.Max. What the cache has is taken from
// there; the rest comes from the source page by page and is not kept, so a
// long history does not push the charts' bars out. Of seconds there is what is
// kept and one page of PageLimit, as for everybody who asks.
func (s *Store) History(ctx context.Context, q HistoryQuery) (list []provider.Bar, cut bool, err error) {
	if q.Loaded == nil {
		q.Loaded = func(int) {}
	}
	now := s.now().UnixMilli()
	first, err := s.Fetch(ctx, Query{Symbol: q.Symbol, Interval: q.Interval, To: q.To, Limit: min(MaxLimit, q.Max)})
	if err != nil {
		return nil, false, err
	}
	pages := [][]provider.Bar{first.Bars} // the newest first
	total, more := len(first.Bars), first.More
	paged := !ofSeconds(q.Interval)
	enough := func() bool {
		if total >= q.Max || total == 0 {
			return true
		}
		oldest := pages[len(pages)-1]
		if q.From == 0 || oldest[0].T > q.From {
			return false
		}
		before := 0
		for _, p := range pages {
			n, _ := slices.BinarySearchFunc(p, q.From, func(b provider.Bar, t int64) int { return int(min(max(b.T-t, -1), 1)) })
			before += n
		}
		return before >= q.Before
	}
	q.Loaded(total)
	for paged && more && !enough() {
		end := pages[len(pages)-1][0].T - 1
		ask := min(historyPage, q.Max-total)
		got, err := s.prov.Klines(ctx, q.Symbol, q.Interval, min(end, now), ask)
		if err != nil {
			return nil, false, err
		}
		got = sortAndDedupe(got)
		short := len(got) < ask
		for len(got) > 0 && got[len(got)-1].T > end { // the source took no notice of end
			got = got[:len(got)-1]
		}
		if len(got) > 0 {
			pages = append(pages, got)
			total += len(got)
			q.Loaded(total)
		}
		more = !short && len(got) > 0
	}
	list = make([]provider.Bar, 0, total)
	for _, p := range slices.Backward(pages) {
		list = append(list, p...)
	}
	if q.From > 0 {
		n, _ := slices.BinarySearchFunc(list, q.From, func(b provider.Bar, t int64) int { return int(min(max(b.T-t, -1), 1)) })
		cut = n == 0 && more && len(list) > 0 && list[0].T > q.From
		list = list[max(n-q.Before, 0):]
	} else {
		cut = more
	}
	return list, cut, nil
}

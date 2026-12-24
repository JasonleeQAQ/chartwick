package markets

import (
	"context"
	"slices"
	"testing"
	"time"
)

// An alert on a screen has to know of each stock whether it was judged, and of
// the table whether its prices are of now.
func TestWhoWasJudged(t *testing.T) {
	f := newDaySource(5)
	s := openDaily(t, f, t.TempDir())
	s.lookAndWait()
	all := s.Stocks(context.Background(), Query{Limit: 10, Sort: "symbol", Up: true})
	if all.Stale || all.Out != nil || len(all.Rows) != 5 {
		t.Fatalf("%+v", all)
	}
	one := all.Rows[2]
	q := Query{Judged: true, Limit: 10, Only: []string{one.Symbol}, Where: []Between{{Column: "price", Min: 0, Max: 1e9}}}
	if r := s.Stocks(context.Background(), q); r.Total != 1 || len(r.Out) != 4 || slices.Contains(r.Out, one.Symbol) {
		t.Errorf("%d in, out %v", r.Total, r.Out)
	}
	// Without a value it is neither, but what another condition says counts.
	q = Query{Judged: true, Limit: 10, Where: []Between{{Column: "relVolume", Min: 0, Max: 1e9}, {Column: "price", Min: *one.Price, Max: *one.Price}}}
	rows := slices.Clone(all.Rows)
	for i := range rows {
		rows[i].RelVolume = nil
	}
	if in, unsure, out := q.choose(rows); len(in) != 0 || !slices.Contains(unsure, one.Symbol) || len(unsure)+len(out) != 5 || slices.Contains(out, one.Symbol) {
		t.Errorf("%d in, unsure %v, out %v", len(in), unsure, out)
	}
	// Nor is the class of a company that another one stands for.
	for i := range rows {
		rows[i].cik = 7
	}
	if in, unsure, out := (Query{Judged: true, OneClass: true}).choose(rows); len(in) != 1 || unsure != nil || out != nil {
		t.Errorf("%d in, unsure %v, out %v", len(in), unsure, out)
	}

	f.c.add(24 * time.Hour) // the same time of the next session
	if r := s.Stocks(context.Background(), Query{Limit: 1}); !r.Stale {
		t.Error("yesterday's prices count as those of now")
	}
	s.lookAndWait()
	if r := s.Stocks(context.Background(), Query{Limit: 1}); r.Stale {
		t.Error("prices that were just read count as old")
	}
	f.c.add(2 * openAge) // as at the second look of an alert
	if r := s.Stocks(context.Background(), Query{Limit: 1}); r.Stale {
		t.Error("prices of the last look count as old")
	}
}

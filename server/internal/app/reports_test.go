package app

import (
	"context"
	"math"
	"testing"
	"time"

	"chartwick/internal/calendar"
	"chartwick/internal/company"
	"chartwick/internal/events"
	"chartwick/internal/fixture"
	"chartwick/internal/markets"
)

// some is a sixth of the fixture's stocks: every one read makes up a history and
// writes files, and what is compared needs no more.
type some struct{ markets.Source }

func (s some) Stocks(ctx context.Context) ([]markets.Listed, error) {
	all, err := s.Source.Stocks(ctx)
	var out []markets.Listed
	for i, l := range all {
		if i%6 == 0 || l.Symbol == "US:TSM" {
			out = append(out, l)
		}
	}
	return out, err
}

// The table and the page of a company's statements show the same figures, of
// every column and period.
func TestTheTableHasTheFiguresOfThePage(t *testing.T) {
	prov := fixture.New(fixture.DefaultNow, 0)
	src := fixture.EventSource{P: prov}
	store, err := events.NewStore(src, t.TempDir(), prov.Now)
	if err != nil {
		t.Fatal(err)
	}
	companies, err := company.New(fixture.CompanySource{P: prov}, t.TempDir(), prov.Now)
	if err != nil {
		t.Fatal(err)
	}
	companies.Splits = func(ctx context.Context, symbol string) ([]events.Division, bool) {
		return store.Get(ctx, symbol).Divisions()
	}
	dates, err := calendar.Open(calendar.Config{Source: fixture.CalendarSource{P: prov}, Dir: t.TempDir(), Now: prov.Now, Reports: store})
	if err != nil {
		t.Fatal(err)
	}
	table, err := markets.Open(markets.Config{Source: some{fixture.StockSource{P: prov}}, Dir: t.TempDir(), Now: prov.Now, Pause: -1, Reports: reports{companies, src, dates, prov.Now}})
	if err != nil {
		t.Fatal(err)
	}
	defer table.Close()
	columns := markets.Fundamental()
	var cols []string
	for id := range columns {
		cols = append(cols, id)
	}
	ask := func(limit int) markets.Reply {
		return table.Stocks(context.Background(), markets.Query{Cols: cols, Limit: limit})
	}
	r := ask(1)
	for end := time.Now().Add(time.Minute); r.State != "ok" || r.Fundamentals == nil || r.Fundamentals.Left > 5; r = ask(1) {
		if time.Now().After(end) {
			t.Fatalf("%s, %+v", r.State, r.Fundamentals)
		}
		time.Sleep(200 * time.Millisecond)
	}
	r = ask(markets.LimitMost)
	seen, whys := map[string]int{}, map[string]int{}
	for i, row := range r.Rows {
		if i%6 != 0 && row.Symbol != "US:TSM" || row.FundWhy == "none" || row.FundWhy == "reading" {
			continue
		}
		whys[row.FundWhy]++
		for _, period := range []string{"FQ", "FY", "TTM"} {
			p := companies.Page(context.Background(), row.Symbol, period).Data
			if p == nil {
				t.Fatalf("%s has no page", row.Symbol)
			}
			for id, c := range columns {
				if c.Period != period {
					continue
				}
				got, ok := row.Fund[id]
				var want *float64
				if x := p.Rows[c.Figure]; len(x) > 0 {
					want = x[len(x)-1]
				}
				if c.Dollars && p.Currency != "USD" || row.FundWhy == "old" {
					want = nil
				}
				if ok != (want != nil) || ok && got != *want {
					t.Errorf("%s %s: %v %v, the page has %v", row.Symbol, id, got, ok, want)
				}
				if ok {
					seen[id]++
				}
			}
		}
		if want := *row.Cap / row.Fund["revenue.t"]; row.FundWhy == "" && math.Abs(row.Fund["ps"]-want) > 1e-3 {
			t.Errorf("%s P/S %v, not %v", row.Symbol, row.Fund["ps"], want)
		}
	}
	if whys[""] < 20 || whys["old"]+whys["currency"] == 0 {
		t.Errorf("%v", whys)
	}
	for id, c := range columns {
		if c.Figure != "" && seen[id] == 0 {
			t.Errorf("no company has %s", id)
		}
	}
}

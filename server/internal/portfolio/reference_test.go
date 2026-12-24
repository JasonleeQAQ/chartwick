package portfolio

import (
	"encoding/json"
	"math"
	"os"
	"strings"
	"testing"
)

// The figures of check/cases.json were worked out by check/reference.py in
// another way: with fractions, units of a fund and a bisection.
func TestReference(t *testing.T) {
	data, err := os.ReadFile("check/cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var in struct {
		Closes map[string]struct {
			Days  []int
			Price []float64
		}
		Currency map[string]string
		Split    struct {
			Symbol   string
			Day      int
			New, Old float64
		}
		Cases []struct {
			Name string
			Base string
			Cash bool
			Txs  json.RawMessage
			Want struct {
				Days, PerYear                           int
				Value, Return, Deviation, Sharpe, Depth float64
				Sortino, Beta                           float64
				Money                                   *float64
				Months                                  map[string]float64
				Holdings                                map[string][4]float64
				Yearly                                  map[string]*float64
			}
		}
	}
	if err := json.Unmarshal(data, &in); err != nil {
		t.Fatal(err)
	}
	src := &fake{closes: map[string]Closes{}, facts: map[string]Facts{}, events: map[string]Events{in.Split.Symbol: {Known: true, Splits: []Division{{Day: in.Split.Day, New: in.Split.New, Old: in.Split.Old, Plain: true}}}}}
	for s, c := range in.Closes {
		src.closes[s] = Closes{Days: c.Days, Price: c.Price}
	}
	for s, c := range in.Currency {
		src.facts[s] = Facts{Currency: c, Point: 1, Dividends: strings.HasPrefix(s, "US:")}
	}
	src.facts["BENCH"] = Facts{Currency: "USD"}
	worst, yearly := map[string]float64{}, 0
	for _, c := range in.Cases {
		cash := "off"
		if c.Cash {
			cash = "on"
		}
		doc, _ := json.Marshal(map[string]any{"currency": c.Base, "benchmark": "BENCH", "cash": cash, "riskFree": 2, "txs": c.Txs})
		r := src.report(t, doc)
		if len(r.Problems) > 0 || len(r.Pending) > 0 {
			t.Fatalf("%s: problems %+v, pending %v", c.Name, r.Problems, r.Pending)
		}
		near := func(what string, got *float64, want float64) {
			t.Helper()
			if got == nil {
				t.Errorf("%s: no %s, want %v", c.Name, what, want)
				return
			}
			off := math.Abs(*got - want)
			if math.Abs(want) > 1 {
				off /= math.Abs(want)
			}
			worst[what] = max(worst[what], off)
			if off > 1e-9 {
				t.Errorf("%s: %s = %v, want %v", c.Name, what, *got, want)
			}
		}
		all := r.Spans[len(r.Spans)-1]
		if len(r.Series.Dates) != c.Want.Days || all.PerYear != c.Want.PerYear {
			t.Errorf("%s: %d days, %d a year, want %d and %d", c.Name, len(r.Series.Dates), all.PerYear, c.Want.Days, c.Want.PerYear)
		}
		near("value", &r.Value, c.Want.Value)
		near("time-weighted return", all.Return, c.Want.Return)
		if c.Want.Money != nil {
			near("money-weighted return a year", all.MoneyYear, *c.Want.Money)
		}
		near("volatility", all.Deviation, c.Want.Deviation)
		near("Sharpe ratio", all.Sharpe, c.Want.Sharpe)
		near("Sortino ratio", all.Sortino, c.Want.Sortino)
		near("beta", all.Beta, c.Want.Beta)
		near("drawdown", &all.Fall.Depth, c.Want.Depth)
		// By months and by holdings it is the same money.
		byMonth, byHolding := 0.0, 0.0
		for _, y := range r.Income {
			sum := 0.0
			for _, v := range y.Months {
				sum += v
			}
			near("income of a year", &y.Total, sum)
			byMonth += y.Total
		}
		for _, x := range r.Holdings {
			byHolding += x.Income
		}
		near("income by month", &byMonth, byHolding)
		n := 0
		for _, y := range r.Years {
			for m, got := range y.Months {
				if got != nil {
					n++
					near("months", got, c.Want.Months[dateText(dayNumber(t, y.Year, m+1))[:7]])
				}
			}
		}
		if n != len(c.Want.Months) {
			t.Errorf("%s: %d months, want %d", c.Name, n, len(c.Want.Months))
		}
		for _, x := range r.Holdings {
			name := x.Symbol
			if x.Short {
				name += "-"
			}
			w := c.Want.Holdings[name]
			q, _ := ParseDec(x.Qty)
			qty := q.Float()
			near("quantity", &qty, w[0])
			near("cost", &x.Cost, w[1])
			near("realised gain", &x.Realised, w[2])
			if y := c.Want.Yearly[name]; y != nil {
				near("return a year of a holding", x.Yearly, *y)
				yearly++
			} else if x.Yearly != nil {
				t.Errorf("%s: %s has %v a year, want none", c.Name, name, *x.Yearly)
			}
			if !x.Short {
				near("income", &x.Income, w[3])
			}
		}
	}
	if yearly < 8 {
		t.Errorf("only %d holdings with a return a year", yearly)
	}
	for what, off := range worst {
		t.Logf("%-32s largest error %.1e", what, off)
	}
}

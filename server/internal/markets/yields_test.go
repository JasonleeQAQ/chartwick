package markets

import (
	"math"
	"testing"
	"time"
)

// Three companies at a made-up price, their parts as in company/yields_test.go; the
// numbers wanted are worked out by hand.
func TestYields(t *testing.T) {
	n := func(v float64) *float64 { return &v }
	x := func(currency string, values map[string]float64) *sheet {
		return &sheet{Has: sheetHas, Currency: currency, Periods: map[string]spell{"TTM": {End: "2026-09-26", Values: values}}}
	}
	for _, c := range []struct {
		name, id string
		row      Row
		sheet    *sheet
		want     float64 // NaN for none
	}{
		{"AAPL", "earnYield", Row{Price: n(300), PE: n(33.41), EPS: n(8.98)}, x("USD", nil), 2.99333},
		{"NVDA", "earnYield", Row{Price: n(180), PE: n(19.33), EPS: n(9.31)}, x("USD", nil), 5.17222},
		{"JPM", "earnYield", Row{Price: n(310), PE: n(13), EPS: n(23.84)}, x("USD", nil), 7.69032},
		// 86.39 of 4359.6777 thousand million: 300 times 14,532,259,000 shares
		{"AAPL", "buyYield", Row{Cap: n(300 * 14_532_259e3)}, x("USD", map[string]float64{"PURCHASE_OF_STOCK": -86_390e6}), 1.98157},
		{"no buyback told", "buyYield", Row{Cap: n(1e12)}, x("USD", map[string]float64{}), math.NaN()},
		{"none in the year", "buyYield", Row{Cap: n(1e12)}, x("USD", map[string]float64{"PURCHASE_OF_STOCK": 0}), 0},
		{"not in dollars", "buyYield", Row{Cap: n(1e12)}, x("TWD", map[string]float64{"PURCHASE_OF_STOCK": -1e9}), math.NaN()},
		{"a loss", "earnYield", Row{Price: n(20), PEWhy: whyLoss, EPS: n(-1)}, x("USD", nil), -5},
		{"a loss of nobody knows how much", "earnYield", Row{Price: n(20), PEWhy: whyLoss}, x("USD", nil), math.NaN()},
		{"sources that contradict", "earnYield", Row{Price: n(20), PEWhy: whyUnsure, EPS: n(2)}, x("USD", nil), math.NaN()},
		{"a ratio without earnings", "earnYield", Row{Price: n(20), PE: n(25), PEFrom: "quote"}, x("TWD", nil), 4},
		{"tangible", "ptb", Row{Cap: n(3e9)}, x("USD", map[string]float64{"TANGIBLE_EQUITY": 5e8}), 6},
		{"more goodwill than equity", "ptb", Row{Cap: n(3e9)}, x("USD", map[string]float64{"TANGIBLE_EQUITY": -5e8}), math.NaN()},
	} {
		c.row.sheet = c.sheet
		got := math.NaN()
		if v := numbers[c.id](&c.row); v != nil {
			got = *v
		}
		if math.IsNaN(got) != math.IsNaN(c.want) || math.Abs(got-c.want) > 1e-4 {
			t.Errorf("%s %s: %v, want %v", c.name, c.id, got, c.want)
		}
	}
}

// A sheet of an older version lacks the parts of a new figure: it is read anew at once
// for a stock with an alert, and until then nothing false is said of the company.
func TestASheetOfAnOlderVersion(t *testing.T) {
	src, f, c := &fakeSource{n: 5}, newReports(), noon()
	s := followedStore(t, src, f, c)
	a, b := code(0), code(1)
	s.followAndWait(map[string]string{a: ""})
	s.reads(t, 2)
	s.papers.mu.Lock()
	for _, x := range s.papers.sheets {
		x.Has = 0
		delete(x.Periods["TTM"].Values, "TANGIBLE_EQUITY")
	}
	s.papers.mu.Unlock()
	if x := s.Worth(a, 10, c.now()).Figure("ptb"); x.Value != nil || x.Why != whyReading {
		t.Errorf("%+v", x)
	}
	c.add(time.Minute)
	asked := len(f.asked)
	for range 10 {
		s.sheetsStep()
	}
	again := map[string]int{}
	for _, sym := range f.asked[asked:] {
		again[sym]++
	}
	if again[a] != 1 || again[b] != 0 {
		t.Errorf("read again: %v", again)
	}
	if x := s.Worth(a, 10, c.now()).Figure("ptb"); x.Why == whyReading {
		t.Errorf("%+v", x)
	}
}

package profile

import (
	"encoding/json"
	"math"
	"os"
	"testing"

	"chartwick/internal/provider"
)

// What the chart, request.footprint and the alerts must all give:
// footprint.json, counted by footprint.py beside it. Alerts are only on what
// tells how much was bought.
func TestFootprintAsTheChart(t *testing.T) {
	raw, err := os.ReadFile("../../../upstream/work/pine/testdata/footprint.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name                 string
		Tick                 float64
		Ticks                int
		Imbalance, ValueArea float64
		Tells                string
		Bars                 [][][6]*float64
		Want                 []struct {
			Bought, Sold, POC, VAL, VAH float64
			BuyStacked, SellStacked     int
			Rows                        [][5]float64
		}
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	seen := 0
	for _, c := range cases {
		if c.Tells != "all" {
			continue
		}
		seen++
		row := c.Tick * float64(c.Ticks)
		spec := PrintSpec{RowSize: row, Imbalance: c.Imbalance, Stack: 3, ValueArea: c.ValueArea}
		for i, w := range c.Want {
			var inside []provider.Bar
			for _, b := range c.Bars[i] {
				inside = append(inside, provider.Bar{O: *b[0], H: *b[1], L: *b[2], C: *b[3], V: *b[4], Buy: *b[5]})
			}
			var buys, sells int
			for _, r := range w.Rows {
				buys += int(r[3])
				sells += int(r[4])
			}
			p, ok := spec.Footprint(inside)
			got := []float64{p.Bought, p.Sold, p.POC, p.VAL, p.VAH, float64(p.BuyImbalances), float64(p.SellImbalances), float64(p.BuyStacked), float64(p.SellStacked)}
			want := []float64{w.Bought, w.Sold, w.POC + row/2, w.VAL, w.VAH, float64(buys), float64(sells), float64(w.BuyStacked), float64(w.SellStacked)}
			for k := range want {
				if !ok || math.Abs(got[k]-want[k]) > 1e-8 {
					t.Errorf("%s, bar %d: %v, want %v", c.Name, i, got, want)
					break
				}
			}
		}
	}
	if seen < 10 {
		t.Errorf("only %d examples", seen)
	}
}

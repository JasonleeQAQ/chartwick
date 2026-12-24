package pine

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"strings"
	"testing"

	"candle/market"
)

// What the chart, request.footprint and the alerts must all give:
// testdata/footprint.json, counted by footprint.py beside it.
func TestFootprintAsTheChart(t *testing.T) {
	raw, err := os.ReadFile("testdata/footprint.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name                 string
		Tick                 float64
		Ticks                int
		Imbalance, ValueArea float64
		Bars                 [][][6]*float64
		Want                 []struct {
			Bought, Sold, POC, VAL, VAH float64
			Rows                        [][5]float64
		}
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases) < 30 {
		t.Fatalf("only %d examples", len(cases))
	}
	for _, c := range cases {
		var small []market.Bar
		for i, bars := range c.Bars {
			for k, b := range bars {
				one := market.Bar{T: int64(i)*hour + int64(k)*minute, O: *b[0], H: *b[1], L: *b[2], C: *b[3], V: *b[4], Buy: -1}
				if b[5] != nil {
					one.Buy = *b[5]
				}
				small = append(small, one)
			}
		}
		env := hourly()
		env.Tick, env.Info = c.Tick, &SymbolInfo{TellsBought: true}
		data := &source{bars: map[string][]market.Bar{"AAA 1": small}}
		m := runData(t, fmt.Sprintf(`
fp = request.footprint(%d, %v, %v)
log.info(str.format("{0,number,#.##########} {1,number,#.##########} {2,number,#.##########} {3,number,#.##########} {4,number,#.##########}", fp.buy_volume(), fp.sell_volume(), fp.poc().down_price(), fp.val().down_price(), fp.vah().up_price()))
for r in fp.rows()
    log.info(str.format("{0,number,#.##########} {1,number,#.##########} {2,number,#.##########} {3} {4}", r.down_price(), r.buy_volume(), r.sell_volume(), r.has_buy_imbalance() ? 1 : 0, r.has_sell_imbalance() ? 1 : 0))
`, c.Ticks, c.ValueArea, c.Imbalance), every(0, hour, make([]float64, len(c.Bars))...), env, data)
		var got []string
		for _, l := range m.Logs {
			got = append(got, l.Msg)
		}
		var want [][]float64
		for _, w := range c.Want {
			want = append(want, []float64{w.Bought, w.Sold, w.POC, w.VAL, w.VAH})
			for _, r := range w.Rows {
				want = append(want, r[:])
			}
		}
		if len(got) != len(want) {
			t.Errorf("%s: %d lines, want %d:\n%s", c.Name, len(got), len(want), strings.Join(got, "\n"))
			continue
		}
		for i := range want {
			var v [5]float64
			if _, err := fmt.Sscan(got[i], &v[0], &v[1], &v[2], &v[3], &v[4]); err != nil {
				t.Fatal(err, got[i])
			}
			for k := range v {
				if math.Abs(v[k]-want[i][k]) > 1e-8 {
					t.Errorf("%s, line %d: %s, want %v", c.Name, i, got[i], want[i])
					break
				}
			}
		}
	}
}

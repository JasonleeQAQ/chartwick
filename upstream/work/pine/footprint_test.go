package pine

import (
	"fmt"
	"math"
	"math/rand/v2"
	"strings"
	"testing"

	"candle/market"
)

const minute = hour / 60

// A small bar is bought or sold by where it closes: against its open, then
// against the close before, then as the one before.
func TestFootprintByHand(t *testing.T) {
	small := []market.Bar{
		{T: 0, O: 100, H: 104, L: 100, C: 104, V: 40},             // bought, 20 in each of two rows
		{T: minute, O: 104, H: 104, L: 104, C: 104, V: 7},         // as the one before: bought, in the row below 104
		{T: 2 * minute, O: 103, H: 103, L: 103, C: 103, V: 5},     // below the close before: sold
		{T: 3 * minute, O: 103, H: 103, L: 99, C: 99, V: 8},       // sold, 2 a unit of price
		{T: 4 * minute, O: 99, H: 99, L: 99, C: 99, V: 0},         // nothing
		{T: 5 * minute, O: 99.5, H: 99.5, L: 99.5, C: 99.5, V: 1}, // above: bought
	}
	data := &source{bars: map[string][]market.Bar{"AAA 1": small}}
	env := hourly()
	env.Tick = 0.5
	m := runData(t, `
fp = request.footprint(4, 70, 300)
text(volume_row r) => str.format("{0}-{1} {2} {3} {4}{5}", r.down_price(), r.up_price(), r.buy_volume(), r.sell_volume(), r.has_buy_imbalance() ? "b" : "", r.has_sell_imbalance() ? "s" : "")
log.info(str.format("{0} {1} {2} {3}", fp.buy_volume(), fp.sell_volume(), fp.total_volume(), fp.delta()))
for r in fp.rows()
    log.info(text(r))
log.info(text(fp.poc()) + "|" + text(fp.vah()) + "|" + text(footprint.val(fp)))
log.info(text(fp.get_row_by_price(101)) + "|" + text(fp.get_row_by_price(102)) + "|" + str.tostring(na(fp.get_row_by_price(105))) + str.tostring(na(fp.get_row_by_price(97.9))))
log.info(str.tostring(fp.poc().total_volume()) + " " + str.tostring(volume_row.delta(fp.poc())))
`, every(0, hour, 100), env, data)
	var got []string
	for _, l := range m.Logs {
		got = append(got, l.Msg)
	}
	want := `48 13 61 35
98-100 1 2 
100-102 20 4 b
102-104 27 7 b
102-104 27 7 b|102-104 27 7 b|100-102 20 4 b
100-102 20 4 b|102-104 27 7 b|truetrue
34 20`
	if s := strings.Join(got, "\n"); s != want {
		t.Errorf("got\n%s\nwant\n%s", s, want)
	}
}

// Against a count made another way: each row takes of each small bar what
// lies inside of it.
func TestFootprintRows(t *testing.T) {
	r := rand.New(rand.NewPCG(3, 4))
	for range 60 {
		var small []market.Bar
		tick := []float64{0.01, 0.25, 0.0001}[r.IntN(3)]
		at := 1000 + r.IntN(50)
		for i := range 60 {
			o := at
			at += r.IntN(41) - 20
			hi, lo := max(o, at)+r.IntN(6), min(o, at)-r.IntN(6)
			small = append(small, market.Bar{T: int64(i) * minute, O: float64(o) * tick, H: float64(hi) * tick, L: float64(lo) * tick, C: float64(at) * tick, V: float64(r.IntN(50))})
		}
		ticks, area, times := 1+r.IntN(30), 50+r.IntN(50), 100+r.IntN(300)
		size := float64(ticks) * tick
		bought, sold := map[int]float64{}, map[int]float64{}
		side, last, low, high, total := 1, math.NaN(), 1<<30, 0, 0.0
		for _, b := range small {
			switch {
			case b.C != b.O:
				side = map[bool]int{true: 1, false: -1}[b.C > b.O]
			case last == last && b.C != last:
				side = map[bool]int{true: 1, false: -1}[b.C > last]
			}
			last = b.C
			if b.V == 0 {
				continue
			}
			total += b.V
			a, z := math.Round(b.L/tick), math.Round(b.H/tick)
			for k := int(a) / ticks; k*ticks <= int(z); k++ {
				share := (math.Min(z, float64((k+1)*ticks)) - math.Max(a, float64(k*ticks))) / (z - a)
				if a == z {
					share = 1
				}
				if share <= 0 {
					continue
				}
				low, high = min(low, k), max(high, k)
				if side > 0 {
					bought[k] += b.V * share
				} else {
					sold[k] += b.V * share
				}
			}
		}
		data := &source{bars: map[string][]market.Bar{"AAA 1": small}}
		env := hourly()
		env.Tick = tick
		m := runData(t, fmt.Sprintf(`
fp = request.footprint(%d, %d, %d)
for r in fp.rows()
    log.info(str.tostring(array.from(r.down_price(), r.up_price(), r.buy_volume(), r.sell_volume(), r.has_buy_imbalance() ? 1 : 0, r.has_sell_imbalance() ? 1 : 0)))
plot(fp.poc().total_volume())
plot(fp.val().down_price())
plot(fp.vah().up_price())
`, ticks, area, times), every(0, hour, 100), env, data)
		if len(m.Logs) != high-low+1 {
			t.Fatalf("%d rows, want %d", len(m.Logs), high-low+1)
		}
		most, inside := 0.0, 0.0
		for i, l := range m.Logs {
			k := low + i
			var v [6]float64
			if _, err := fmt.Sscanf(strings.Trim(l.Msg, "[]"), "%g, %g, %g, %g, %g, %g", &v[0], &v[1], &v[2], &v[3], &v[4], &v[5]); err != nil {
				t.Fatal(err, l.Msg)
			}
			buys, sells := k > low && bought[k] > float64(times)/100*sold[k-1]+1e-9, k < high && sold[k] > float64(times)/100*bought[k+1]+1e-9
			if !near(v[0], float64(k)*size) || !near(v[1], float64(k+1)*size) || math.Abs(v[2]-bought[k]) > 1e-7 || math.Abs(v[3]-sold[k]) > 1e-7 || v[4] != boolF(buys) || v[5] != boolF(sells) {
				t.Errorf("row %d: %v, want %v %v %v %v", k, v, bought[k], sold[k], buys, sells)
			}
			most = max(most, bought[k]+sold[k])
			if v[0] >= m.Plots[1][0]-tick/2 && v[1] <= m.Plots[2][0]+tick/2 {
				inside += bought[k] + sold[k]
			}
		}
		if math.Abs(m.Plots[0][0]-most) > 1e-9 || inside < total*float64(area)/100-1e-6 {
			t.Errorf("fullest %v, want %v; the value area has %v of %v, want %d %%", m.Plots[0][0], most, inside, total, area)
		}
	}
}

// Of a day the minutes, and before them the hours; the first day with minutes
// may lack some, and counts by its hours too.
func TestFootprintOfDays(t *testing.T) {
	day := 24 * hour
	hours := every(0, hour, make([]float64, 96)...)
	for i := range hours {
		hours[i].V = 1
	}
	minutes := every(day+12*hour, minute, make([]float64, 60*60)...)
	for i := range minutes {
		minutes[i].V = 0.1
	}
	data := &source{bars: map[string][]market.Bar{"AAA 60": hours, "AAA 1": minutes}}
	env := hourly()
	env.IntervalMs, env.Period, env.Tick = day, "D", 1
	m := runData(t, `
fp = request.footprint(1)
plot(na(fp) ? na : fp.total_volume())
var kept = array.new<footprint>()
kept.push(fp)
plot(bar_index > 1 ? kept.get(1).total_volume() : na)
`, every(0, day, 1, 1, 1, 1), env, data)
	checkPlot(t, m, 0, 24, 24, 144, 144)
	checkPlot(t, m, 1, na, na, 24, 24)

	for src, want := range map[string]string{
		"plot(request.footprint(0).delta())":                                      "ticks_per_row",
		"plot(na(request.footprint(1).delta()) ? 1 : 0)\nx = request.footprint()": "ticks_per_row",
	} {
		if _, err := tryData(src, every(0, day, 1), env, data); err == nil || !strings.Contains(fmt.Sprint(Errors(err), err), want) {
			t.Errorf("%s: %v", src, err)
		}
	}
	for i := range minutes {
		minutes[i].H = 1e6
	}
	env.Tick = 0.01
	if _, err := tryData("plot(request.footprint(1).poc().delta())", every(0, day, 1, 1, 1, 1), env, data); err == nil || !strings.Contains(err.Error(), "100000") {
		t.Errorf("too many rows: %v", err)
	}
}

// The list for the editor has what the library has.
func TestFootprintMethods(t *testing.T) {
	body, errs := parse(ownFootprint, 0)
	if errs != nil {
		t.Fatal(errs)
	}
	n := 0
	for _, st := range body {
		f, ok := st.(*funcS)
		if !ok || !f.method {
			continue
		}
		n++
		params, ok := footprintMethods[f.params[0].typ][f.name]
		if !ok || len(params) != len(f.params)-1 || len(params) == 1 && params[0] != f.params[1].t.text {
			t.Errorf("%s.%s: %v", f.params[0].typ, f.name, params)
		}
	}
	if n != len(footprintMethods["footprint"])+len(footprintMethods["volume_row"]) {
		t.Errorf("%d methods in the library", n)
	}
}

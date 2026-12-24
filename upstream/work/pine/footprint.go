package pine

import "math"

// The volume of a bar by price, for request.footprint. The library
// libs/footprint.pine has the types and gathers the smaller bars; the rows, of
// which there can be thousands in each bar, are counted here, and only when a
// script asks for them.

// maxPriceRows is how many rows a bar can have.
const maxPriceRows = 100_000

// innerFuncs are functions that only our own libraries have.
var innerFuncs = map[string]*bfn{
	"footprint_size": {params: []string{"ticks_per_row"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
		ticks := c.operand(a[0])
		return numX(func(m *Machine) float64 {
			n := ticks.get(m)
			if !(n >= 1) {
				m.runErr("request.footprint 的 ticks_per_row 要是 1 以上的整数")
			}
			return n
		}), nil
	}},
	// na where the source does not tell.
	"volume_bought": {compile: func(c *compiler, a []cx, x *callX) (cx, error) {
		return numX(func(m *Machine) float64 {
			if b := &m.bars[m.i]; m.info().TellsBought && b.Buy >= 0 {
				return b.Buy
			}
			return math.NaN()
		}), nil
	}},
	"footprint_rows": {params: []string{"highs", "lows", "volumes", "buys", "step", "area", "times", "which", "price"},
		compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			args := c.operands(a)
			out := numX(func(m *Machine) float64 {
				var v [5]float64
				for i := range v {
					v[i] = args[4+i].get(m)
				}
				b := priceRows{step: v[0]}
				b.count(m, m.array(args[0].get(m)), m.array(args[1].get(m)), m.array(args[2].get(m)), m.array(args[3].get(m)))
				return m.newArray(b.pick(v[1], v[2], int(v[3]), v[4]), false)
			})
			out.ref = ref{arr: true, elem: "float"}
			return out, nil
		}},
}

// footprintMethods are what scripts can call of the library, and with what beside
// the footprint or the row.
var footprintMethods = map[string]map[string][]string{
	"footprint": {"buy_volume": nil, "sell_volume": nil, "total_volume": nil, "delta": nil, "rows": nil, "poc": nil, "vah": nil, "val": nil,
		"get_row_by_price": {"price"}},
	"volume_row": {"up_price": nil, "down_price": nil, "buy_volume": nil, "sell_volume": nil, "total_volume": nil, "delta": nil,
		"has_buy_imbalance": nil, "has_sell_imbalance": nil},
}

// priceRows are the rows of a bar, the lowest first. They begin at whole
// multiples of step.
type priceRows struct {
	step         float64
	first        float64 // the lowest row is the first-th of all from a price of 0 on
	bought, sold []float64
	total        float64
}

// count puts the volume of small bars into the rows, of which buys was bought.
// A bar without volume has its place too, as on the chart.
func (b *priceRows) count(m *Machine, highs, lows, volumes, buys []float64) {
	low, high := math.Inf(1), math.Inf(-1)
	for i := range volumes {
		if lows[i] <= highs[i] {
			low, high = min(low, lows[i]), max(high, highs[i])
		}
	}
	if !(low <= high) || !(b.step > 0) {
		return
	}
	b.first = math.Floor(low/b.step + 1e-9)
	n := max(math.Ceil(high/b.step-1e-9)-b.first, 1)
	if n > maxPriceRows {
		m.runErr("request.footprint：这根 K 线要分 %v 行，最多 %d 行，把 ticks_per_row 调大", n, maxPriceRows)
	}
	b.bought, b.sold = make([]float64, int(n)), make([]float64, int(n))
	m.work(int(n))
	row := func(at float64) int { return int(max(0, min(n-1, at-b.first))) }
	for i, v := range volumes {
		if !(v > 0) || !(lows[i] <= highs[i]) {
			continue
		}
		share := buys[i] / v
		put := func(k int, v float64) {
			b.bought[k] += float64(v * share)
			b.sold[k] += float64(v * (1 - share))
		}
		b.total += v
		// A price between two rows is of the upper one, but not as the high of a bar.
		from := row(math.Floor(lows[i]/b.step + 1e-9))
		to := max(from, row(math.Ceil(highs[i]/b.step-1e-9)-1))
		m.work(to - from)
		if from == to {
			put(from, v)
			continue
		}
		each, rest := v/(highs[i]-lows[i]), v
		for k := from; k < to; k++ {
			part := min(rest, (b.price(k+1)-max(lows[i], b.price(k)))*each)
			put(k, part)
			rest -= part
		}
		put(to, rest)
	}
}

// price is where row i begins.
func (b *priceRows) price(i int) float64 {
	return math.Round((b.first+float64(i))*b.step*1e10) / 1e10
}

// The rows a script asks for.
const (
	rowsMarked = iota // the fullest, and the last and the first of the value area
	rowsAll
	rowsAt // the one a price is in
)

// pick gives rows as five numbers each: where it begins and ends, what was
// bought and sold, and to which side it leans, 1 for a buy imbalance and 2 for
// a sell one. area is the percentage of the value area, times how many times the
// volume across has to be exceeded.
func (b *priceRows) pick(area, times float64, which int, price float64) []float64 {
	var rows []int
	switch n := len(b.bought); {
	case n == 0:
	case which == rowsMarked:
		fullest := b.fullest()
		from, to := b.valueArea(fullest, area)
		rows = []int{fullest, to, from}
	case which == rowsAll:
		for i := range n {
			rows = append(rows, i)
		}
	case price >= b.price(0) && price <= b.price(n):
		rows = []int{min(int(math.Floor(price/b.step+1e-9)-b.first), n-1)}
	}
	out := make([]float64, 0, 5*len(rows))
	for _, i := range rows {
		lean := 0.0
		if i > 0 && b.bought[i] > times*b.sold[i-1] {
			lean++
		}
		if i+1 < len(b.sold) && b.sold[i] > times*b.bought[i+1] {
			lean += 2
		}
		out = append(out, b.price(i), b.price(i+1), b.bought[i], b.sold[i], lean)
	}
	return out
}

// fullest is the row with the most volume; of several the nearest to the
// middle, then the upper, as on the chart.
func (b *priceRows) fullest() int {
	middle, best := float64(len(b.bought)-1)/2, 0
	for i := range b.bought {
		v, most := b.bought[i]+b.sold[i], b.bought[best]+b.sold[best]
		if v > most || v == most && math.Abs(float64(i)-middle) <= math.Abs(float64(best)-middle) {
			best = i
		}
	}
	return best
}

// valueArea grows from the fullest row to the fuller side, row by row, until
// it has percent of the volume.
func (b *priceRows) valueArea(fullest int, percent float64) (from, to int) {
	at := func(i int) float64 {
		if i < 0 || i >= len(b.bought) {
			return -1
		}
		return b.bought[i] + b.sold[i]
	}
	want := b.total * max(0, min(100, percent)) / 100
	from, to = fullest, fullest
	for sum := at(fullest); sum < want-b.total*1e-12 && (from > 0 || to < len(b.bought)-1); {
		above, below := at(to+1), at(from-1)
		if above > below || above == below && to-fullest <= fullest-from {
			to++
			sum += above
		} else {
			from--
			sum += below
		}
	}
	return from, to
}

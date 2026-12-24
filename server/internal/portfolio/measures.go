package portfolio

import "math"

// The formulas are written down in docs/PORTFOLIO.md; check/reference.py
// works them out a second time in another way.

const (
	daysOfYear = 365.0
	fewReturns = 20 // below that a deviation says nothing
)

// factor is what a day has made of the money that was in it. What comes in
// is there when the day begins, what goes out leaves when it ends. It is NaN
// where there was no money of one's own to have a return on.
func factor(before, in, out, value float64) float64 {
	put := before + in
	got := value + out
	const nothing = 1e-9
	if math.Abs(put) < nothing && math.Abs(got) < nothing {
		return 1
	}
	if put < nothing || got < 0 {
		return math.NaN()
	}
	return got / put
}

func product(f []float64) float64 {
	p := 1.0
	for _, x := range f {
		p *= x
	}
	return p
}

// yearly turns a growth over days into that of a year; ok only from a year on.
func yearly(growth float64, days int) (float64, bool) {
	if days < 365 || !(growth > 0) {
		return 0, false
	}
	return math.Pow(growth, daysOfYear/float64(days)) - 1, true
}

// flow is money at a day: negative what was put in.
type flow struct {
	day    int
	amount float64
}

// moneyWeighted is the yearly interest at which all flows cancel out, false
// where no such rate exists. Of several the one next to 0 is taken.
func moneyWeighted(flows []flow) (float64, bool) {
	if len(flows) < 2 {
		return 0, false
	}
	first, size := flows[0].day, 0.0
	for _, f := range flows {
		first = min(first, f.day)
		size += math.Abs(f.amount)
	}
	// With x = ln(1+r) the sum is one of exponentials and well behaved.
	at := func(x float64) float64 {
		s := 0.0
		for _, f := range flows {
			s += f.amount * math.Exp(-x*float64(f.day-first)/daysOfYear)
		}
		return s
	}
	if !(size > 0) {
		return 0, false
	}
	const reach, step = 30.0, 0.05
	root := func(a, b float64) float64 {
		low := at(a)
		for range 200 {
			m := (a + b) / 2
			v := at(m)
			if v == 0 || m == a || m == b {
				return m
			}
			if (v > 0) == (low > 0) {
				a, low = m, v
			} else {
				b = m
			}
		}
		return (a + b) / 2
	}
	up, down := at(0), at(0)
	if up == 0 {
		// Nothing gained and nothing lost, or everything on one day.
		if v := at(1); v == 0 {
			return 0, false
		}
		return 0, true
	}
	for i := 1; float64(i)*step <= reach; i++ {
		x := float64(i) * step
		if v := at(x); !math.IsInf(v, 0) && !math.IsNaN(v) && (v > 0) != (up > 0) {
			return math.Expm1(root(x-step, x)), true
		} else {
			up = v
		}
		if v := at(-x); !math.IsInf(v, 0) && !math.IsNaN(v) && (v > 0) != (down > 0) {
			return math.Expm1(root(-x, -x+step)), true
		} else {
			down = v
		}
	}
	return 0, false
}

// swings is the standard deviation of daily returns over a year of n days,
// and how much was earned above a safe rate (in percent a year) for each
// unit of it.
func swings(returns []float64, n, riskFree float64) (deviation, sharpe float64, ok bool) {
	k := float64(len(returns))
	if len(returns) < fewReturns {
		return 0, 0, false
	}
	mean := 0.0
	for _, r := range returns {
		mean += r / k
	}
	v := 0.0
	for _, r := range returns {
		v += (r - mean) * (r - mean) / (k - 1)
	}
	deviation = math.Sqrt(v * n)
	if deviation > 1e-12 {
		sharpe = (mean*n - riskFree/100) / deviation
	}
	return deviation, sharpe, true
}

// sortino is what was earned above a safe rate for each unit of the swings
// below it: those of all days, the better ones counted as 0.
func sortino(returns []float64, n, riskFree float64) (float64, bool) {
	k, safe := float64(len(returns)), riskFree/100/n
	if len(returns) < fewReturns {
		return 0, false
	}
	sum, low := 0.0, 0.0
	for _, r := range returns {
		x := r - safe
		sum += x
		low += min(x, 0) * min(x, 0)
	}
	if low/k < 1e-24 {
		return 0, false
	}
	return sum / k * n / math.Sqrt(low/k*n), true
}

// beta is how far own moves with other for each move of it: their covariance
// over the variance of other.
func beta(own, other []float64) (float64, bool) {
	k := float64(len(own))
	if len(own) < fewReturns || len(own) != len(other) {
		return 0, false
	}
	a, b := 0.0, 0.0
	for i := range own {
		a, b = a+own[i]/k, b+other[i]/k
	}
	both, one := 0.0, 0.0
	for i := range own {
		both += (own[i] - a) * (other[i] - b)
		one += (other[i] - b) * (other[i] - b)
	}
	if one/k < 1e-24 {
		return 0, false
	}
	return both / one, true
}

// fall is the deepest fall of the growth from a peak, as a fraction below
// 0, with the places of the peak, the bottom and the recovery (-1 for none
// yet). The place -1 of a peak is the beginning, before the first factor.
type fall struct {
	Depth             float64
	Peak, Bottom, End int
}

func deepest(factors []float64) fall {
	level, peak, peakAt := 1.0, 1.0, -1
	out := fall{Peak: -1, Bottom: -1, End: -1}
	top := 1.0 // that of the deepest fall
	for i, f := range factors {
		level *= f
		if out.Depth < 0 && out.End < 0 && level >= top {
			out.End = i
		}
		if level >= peak {
			peak, peakAt = level, i
		} else if d := level/peak - 1; d < out.Depth {
			out, top = fall{d, peakAt, i, -1}, peak
		}
	}
	return out
}

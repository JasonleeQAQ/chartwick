package stats

import "math"

// Averages and oscillators over a whole series, oldest first, NaN where there
// are too few bars or a value of the window is missing. Exponential averages
// begin with the simple mean of their first values, as the indicators on the
// chart do.

var nan = math.NaN()

// tail is how many values, counted from the last, a line over a window has:
// nothing here looks further back, and the windows are most of the work.
const tail = 64

// windowed is fn of the full windows of n values that end in the tail.
func windowed(x []float64, n int, fn func(w []float64) float64) []float64 {
	out := make([]float64, len(x))
	missing := 0
	for i, v := range x {
		if math.IsNaN(v) {
			missing++
		}
		if i >= n && math.IsNaN(x[i-n]) {
			missing--
		}
		if i < max(n-1, len(x)-tail) || missing > 0 {
			out[i] = nan
			continue
		}
		out[i] = fn(x[i-n+1 : i+1])
	}
	return out
}

func sum(w []float64) float64 {
	s := 0.0
	for _, v := range w {
		s += v
	}
	return s
}

func mean(w []float64) float64 { return sum(w) / float64(len(w)) }

func sma(x []float64, n int) []float64 { return windowed(x, n, mean) }

func wma(x []float64, n int) []float64 {
	return windowed(x, n, func(w []float64) float64 {
		s := 0.0
		for i, v := range w {
			s += v * float64(i+1)
		}
		return s / float64(n*(n+1)/2)
	})
}

func highest(x []float64, n int) []float64 {
	return windowed(x, n, func(w []float64) float64 {
		m := w[0]
		for _, v := range w[1:] {
			m = max(m, v)
		}
		return m
	})
}

func lowest(x []float64, n int) []float64 {
	return windowed(x, n, func(w []float64) float64 {
		m := w[0]
		for _, v := range w[1:] {
			m = min(m, v)
		}
		return m
	})
}

func meanDeviation(x []float64, n int) []float64 {
	return windowed(x, n, func(w []float64) float64 {
		m, s := mean(w), 0.0
		for _, v := range w {
			s += math.Abs(v - m)
		}
		return s / float64(n)
	})
}

// smoothed is y = y[1] + a*(x - y[1]), begun with the mean of n values.
func smoothed(x []float64, n int, a float64) []float64 {
	out := make([]float64, len(x))
	y, s, have := nan, 0.0, 0
	for i, v := range x {
		switch {
		case !math.IsNaN(y):
			y += a * (v - y)
		case math.IsNaN(v):
			s, have = 0, 0
		default:
			s += v
			if have++; have == n {
				y = s / float64(n)
			}
		}
		out[i] = y
	}
	return out
}

func ema(x []float64, n int) []float64    { return smoothed(x, n, 2/float64(n+1)) }
func wilder(x []float64, n int) []float64 { return smoothed(x, n, 1/float64(n)) }

func zip(a, b []float64, fn func(a, b float64) float64) []float64 {
	out := make([]float64, len(a))
	for i := range a {
		out[i] = fn(a[i], b[i])
	}
	return out
}

func minus(a, b []float64) []float64 { return zip(a, b, func(a, b float64) float64 { return a - b }) }
func ratio(a, b []float64) []float64 { return zip(a, b, func(a, b float64) float64 { return a / b }) }
func middle(a, b []float64) []float64 {
	return zip(a, b, func(a, b float64) float64 { return (a + b) / 2 })
}

// change is x less x of k bars before.
func change(x []float64, k int) []float64 {
	out := make([]float64, len(x))
	for i := range x {
		out[i] = nan
		if i >= k {
			out[i] = x[i] - x[i-k]
		}
	}
	return out
}

// at is x of k bars before the last, NaN before the first.
func at(x []float64, k int) float64 {
	if i := len(x) - 1 - k; i >= 0 {
		return x[i]
	}
	return nan
}

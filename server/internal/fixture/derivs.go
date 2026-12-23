package fixture

import (
	"context"
	"math"
	"strings"

	"chartwick/internal/provider"
)

// Derivs makes up open interest, funding and the like: waves by the symbol.
type Derivs struct{}

func (Derivs) Has(symbol string) bool {
	for _, part := range []string{"_OI", "_FUNDING", "_LIQ_", "_LSR_", "_MARK", "_INDEX", "COT:"} {
		if strings.Contains(symbol, part) {
			return true
		}
	}
	return false
}

func (Derivs) Bars(_ context.Context, symbol string, size, from, to int64) ([]provider.Bar, error) {
	base, swing := 100_000.0, 8_000.0
	switch {
	case strings.Contains(symbol, "_FUNDING"):
		base, swing = 0.00005, 0.0002
	case strings.Contains(symbol, "_LSR_"):
		base, swing = 1.4, 0.5
	case strings.HasPrefix(symbol, "COT:"):
		base, swing = 0, 90_000
	case strings.Contains(symbol, "_LIQ_"):
		base, swing = 2_000_000, 1_900_000
	}
	at := func(t int64) float64 { return base + swing*math.Sin(float64(t/size)/9+float64(len(symbol))) }
	var out []provider.Bar
	for t := (from + size - 1) / size * size; t < to; t += size {
		o, c := at(t), at(t+size)
		out = append(out, provider.Bar{T: t, O: o, H: math.Max(o, c) + swing/50, L: math.Min(o, c) - swing/50, C: c})
	}
	return out, nil
}

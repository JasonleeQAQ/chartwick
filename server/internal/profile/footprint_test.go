package profile

import (
	"testing"

	"chartwick/internal/provider"
)

// An imbalance is more than the percentage of the other side, not as much.
func TestImbalanceIsMoreThanThePercentage(t *testing.T) {
	at := func(price, buy, sold float64) provider.Bar {
		return provider.Bar{O: price, H: price, L: price, C: price, V: buy + sold, Buy: buy}
	}
	spec := PrintSpec{RowSize: 1, Imbalance: 300, Stack: 2, ValueArea: 70}
	for _, c := range []struct {
		bought, sold float64 // of the upper and of the lower row, against 10
		buys, sells  int
	}{{30, 10, 0, 0}, {31, 10, 1, 0}, {10, 30, 0, 0}, {10, 31, 0, 1}} {
		lower, upper := at(100.5, 10, c.sold), at(101.5, c.bought, 10)
		p, ok := spec.Footprint([]provider.Bar{lower, upper})
		if !ok || p.BuyImbalances != c.buys || p.SellImbalances != c.sells {
			t.Errorf("%v against %v: %+v %v", c.bought, c.sold, p, ok)
		}
	}
}

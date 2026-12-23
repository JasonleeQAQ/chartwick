package fixture

import (
	"context"
	"math"
	"math/rand/v2"
	"net/http"

	"candle/market"

	"chartwick/internal/provider"
)

var _ provider.DepthProvider = (*Provider)(nil)

// bookTicks is how far from the price the made-up book is told.
const bookTicks = 400

// DepthExchange has books for the coins alone, as the real sources do.
func (p *Provider) DepthExchange(sym string) (string, bool) {
	s, ok := specOf(sym)
	return "Fixture", ok && s.kind == "crypto"
}

// Depth sends a book around the last price whenever that moves: what is asked
// for at a price is the same on every run.
func (p *Provider) Depth(ctx context.Context, sym string, fn func(*provider.DepthBook)) error {
	last := 0.0
	for {
		wake := p.woken()
		if f, ok := p.feeds.Load(sym); ok && f.(Feed).Depth == "refused" {
			return &market.StatusError{Code: http.StatusTooManyRequests, Text: "fixture"}
		} else if ok && f.(Feed).Depth == "broken" {
			return context.DeadlineExceeded
		}
		q, ok := p.quote(sym)
		s, _ := specOf(sym)
		if ok && q.Last != last {
			last = q.Last
			fn(bookAround(last, s.tick, seedOf(sym)))
		}
		if err := p.wait(ctx, wake); err != nil {
			return err
		}
	}
}

func bookAround(price, tick float64, seed uint64) *provider.DepthBook {
	b := &provider.DepthBook{Bids: map[float64]float64{}, Asks: map[float64]float64{}}
	at := math.Round(price / tick)
	for i := -bookTicks; i <= bookTicks; i++ {
		n := at + float64(i)
		r := rand.New(rand.NewPCG(seed, uint64(n)))
		size := math.Round(1e4*math.Exp(1.5*r.NormFloat64()-1)) / 1e4
		if i == 0 || r.IntN(3) == 0 && i != -1 && i != 1 || size <= 0 || n <= 0 {
			continue
		}
		if i < 0 {
			b.Bids[n*tick] = size
		} else {
			b.Asks[n*tick] = size
		}
	}
	b.Low, b.High = (at-bookTicks)*tick, (at+bookTicks)*tick
	return b
}

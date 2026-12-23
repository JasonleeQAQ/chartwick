package markets

import (
	"context"
	"log"
	"strings"
	"time"

	"candle/market"
)

const (
	hoursCoins = 300 // the largest: three requests
	hoursBatch = market.WindowBatch
	hoursPause = time.Second
)

// CoinHours is what the price of pairs did in the last four hours. It is the
// provider of the charts: they ask the same host, and a refusal is one of both.
type CoinHours interface {
	// FourHours are the changes in percent of up to hoursBatch of Binance's spot
	// pairs. One that is not known there fails them all.
	FourHours(ctx context.Context, pairs []string) (map[string]float64, error)
}

// keptHours are on disk with the table.
type keptHours struct {
	Four map[string]float64 `json:"four,omitempty"` // by coin, percent
	// NoFour is the outage of their source; the table goes on without it.
	NoFour Outage `json:"noFour,omitzero"`
}

// binanceSpot are the pairs that Binance itself trades: those without the name
// of an exchange before them.
func binanceSpot(pairs []market.Ticker) []market.Ticker {
	var out []market.Ticker
	for _, p := range pairs {
		if !strings.ContainsAny(p.Symbol, ":./") && !market.IsPerp(p.Symbol) {
			out = append(out, p)
		}
	}
	return out
}

// hours reads the changes of the largest coins, after their prices. A coin
// that Binance has no pair in dollars of has none.
func (t *CoinTable) hours() error {
	if t.four == nil {
		return nil
	}
	t.mu.Lock()
	coins, down := t.kept.Coins, t.kept.NoFour
	t.kept.Four = nil // they are of now, or not at all
	t.mu.Unlock()
	if t.now().UnixMilli() < down.Until {
		return nil
	}
	of := pairsOf(coins[:min(len(coins), hoursCoins)], binanceSpot(t.pairs()))
	by := map[string]string{}
	var ask []string
	for _, c := range coins {
		if pair := of[c.ID]; pair != "" {
			by[pair] = c.ID
			ask = append(ask, pair)
		}
	}
	four := map[string]float64{}
	for i := 0; i < len(ask); i += hoursBatch {
		if i > 0 {
			select {
			case <-t.ctx.Done():
				return t.ctx.Err()
			case <-time.After(min(t.pause, hoursPause)):
			}
		}
		ctx, cancel := context.WithTimeout(t.ctx, 20*time.Second)
		got, err := t.four.FourHours(ctx, ask[i:min(i+hoursBatch, len(ask))])
		cancel()
		if t.ctx.Err() != nil {
			return t.ctx.Err()
		}
		if err != nil {
			wait := waitAfter(err, down.Times)
			t.mu.Lock()
			t.kept.NoFour = Outage{Until: t.now().Add(wait).UnixMilli(), Times: down.Times + 1}
			t.mu.Unlock()
			log.Printf("markets coins four hours err=%v next=%s", err, wait)
			return nil
		}
		for pair, pct := range got {
			if id := by[pair]; id != "" {
				four[id] = pct
			}
		}
	}
	t.mu.Lock()
	t.kept.Four, t.kept.NoFour = four, Outage{}
	t.mu.Unlock()
	return nil
}

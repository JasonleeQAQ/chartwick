// Package options has the options on bitcoin and ether of Deribit, the one
// free source of a whole chain that answers a server. Its terms allow the data
// for personal use and forbid automated collecting, so it is asked for nothing
// until the owner has turned it on; then only while somebody looks, a coin once
// a minute at most, and nothing is written to the disk.
package options

import (
	"cmp"
	"context"
	"errors"
	"log"
	"slices"
	"sync"
	"time"
)

// PrefOn is the preference that turns the source on: true, and nothing else.
const PrefOn = "options.deribit"

// Coins are those there are options on.
var Coins = []string{"BTC", "ETH"}

// Quote is one option. Prices are in the coin, as the exchange has them; nil
// for a side nobody quotes.
type Quote struct {
	Bid  *float64 `json:"bid"`
	Ask  *float64 `json:"ask"`
	Last *float64 `json:"last"`
	Mark float64  `json:"mark"`
	// IV is the volatility in percent a year that the mark is made with.
	IV     float64 `json:"iv"`
	Open   float64 `json:"open"`   // interest, in coins
	Volume float64 `json:"volume"` // of 24 hours, in coins
}

// Row are the two options of a strike; one may be missing.
type Row struct {
	Strike float64 `json:"strike"`
	Call   *Quote  `json:"call,omitempty"`
	Put    *Quote  `json:"put,omitempty"`
}

// Expiry are the options that end at one time, the lowest strike first.
type Expiry struct {
	Code string `json:"code"` // "26MAR27"
	At   int64  `json:"at"`   // Unix seconds
	// Forward is the price of the coin for that day.
	Forward float64 `json:"forward"`
	Rows    []Row   `json:"rows"`
}

// Chain are all options on a coin, the nearest expiry first.
type Chain struct {
	Coin     string   `json:"coin"`
	Index    float64  `json:"index"` // the coin's price now
	AsOf     int64    `json:"asOf"`
	Expiries []Expiry `json:"expiries"`
}

// Greeks are the exchange's own of one option: what its price in dollars does
// for a dollar of the coin, for a hundredth of volatility, in a day, and for a
// hundredth of interest.
type Greeks struct {
	Name  string  `json:"name"`
	AsOf  int64   `json:"asOf"`
	Delta float64 `json:"delta"`
	Gamma float64 `json:"gamma"`
	Vega  float64 `json:"vega"`
	Theta float64 `json:"theta"`
	Rho   float64 `json:"rho"`
	// What they were worked out with
	Forward float64 `json:"forward"`
	IV      float64 `json:"iv"`
}

// Source reads what is now.
type Source interface {
	Chain(ctx context.Context, coin string) (Chain, error)
	Greeks(ctx context.Context, name string) (Greeks, error)
}

const (
	keep       = time.Minute
	again      = 2 * time.Minute // after a failure
	askFor     = 40 * time.Second
	mostGreeks = 64
)

var (
	// ErrUnknown is an option that is not in the chain.
	ErrUnknown = errors.New("no such option")
	// ErrOff is the answer until the owner has turned the source on.
	ErrOff = errors.New("turned off")
)

type coin struct {
	last  Chain
	busy  chan struct{} // closed when the answer is there
	retry time.Time
}

// Store answers from memory for a minute.
type Store struct {
	src Source
	now func() time.Time
	on  func() bool

	ctx  context.Context
	stop context.CancelFunc
	wg   sync.WaitGroup

	mu     sync.Mutex
	coins  map[string]*coin
	greeks map[string]Greeks
	down   time.Time // until when no greeks are asked for
}

// Open begins with nothing. on tells whether the source may be asked, nil for
// never; now is nil for the real clock.
func Open(src Source, on func() bool, now func() time.Time) *Store {
	if on == nil {
		on = func() bool { return false }
	}
	if now == nil {
		now = time.Now
	}
	s := &Store{src: src, on: on, now: now, coins: map[string]*coin{}, greeks: map[string]Greeks{}}
	s.ctx, s.stop = context.WithCancel(context.Background())
	for _, c := range Coins {
		s.coins[c] = &coin{}
	}
	return s
}

// Close ends what is running.
func (s *Store) Close() {
	s.stop()
	s.wg.Wait()
}

// Answer is a chain and what became of asking for it.
type Answer struct {
	// State is "ok", "off" with no chain, or "unavailable" when the source did
	// not answer: the chain is an old one then, or none.
	State string `json:"state"`
	Next  int64  `json:"next,omitempty"` // Unix seconds, when it is asked again
	Chain
}

// Chain is the chain of one of Coins, not older than a minute if the source
// answers. It waits for the answer as long as ctx lets it.
func (s *Store) Chain(ctx context.Context, name string) (Answer, error) {
	on := s.on()
	s.mu.Lock()
	c := s.coins[name]
	if c == nil {
		s.mu.Unlock()
		return Answer{}, ErrUnknown
	}
	if !on {
		c.last = Chain{}
		clear(s.greeks)
		s.mu.Unlock()
		return Answer{State: "off", Chain: Chain{Coin: name, Expiries: []Expiry{}}}, nil
	}
	now := s.now()
	if c.busy == nil && now.Sub(time.Unix(c.last.AsOf, 0)) >= keep && !now.Before(c.retry) && s.ctx.Err() == nil {
		c.busy = make(chan struct{})
		s.wg.Go(func() { s.ask(name, c) })
	}
	busy := c.busy
	s.mu.Unlock()
	if busy != nil {
		select {
		case <-busy:
		case <-ctx.Done():
			return Answer{}, ctx.Err()
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	a := Answer{State: "ok", Chain: c.last}
	a.Coin = name
	if a.Expiries == nil {
		a.Expiries = []Expiry{}
	}
	if s.now().Before(c.retry) {
		a.State, a.Next = "unavailable", c.retry.Unix()
	}
	return a, nil
}

func (s *Store) ask(name string, c *coin) {
	ctx, cancel := context.WithTimeout(s.ctx, askFor)
	defer cancel()
	got, err := s.src.Chain(ctx, name)
	s.mu.Lock()
	defer s.mu.Unlock()
	if err != nil {
		c.retry = s.now().Add(again)
		if s.ctx.Err() == nil {
			log.Printf("options %s err=%v", name, err)
		}
	} else {
		got.AsOf = s.now().Unix()
		c.last, c.retry = got, time.Time{}
	}
	close(c.busy)
	c.busy = nil
}

// Greeks are the exchange's of an option of a chain that was read.
func (s *Store) Greeks(ctx context.Context, name string) (Greeks, error) {
	if !s.on() {
		return Greeks{}, ErrOff
	}
	s.mu.Lock()
	now := s.now()
	if g, ok := s.greeks[name]; ok && now.Sub(time.Unix(g.AsOf, 0)) < keep {
		s.mu.Unlock()
		return g, nil
	}
	known := s.has(name)
	down := now.Before(s.down)
	s.mu.Unlock()
	switch {
	case !known:
		return Greeks{}, ErrUnknown
	case down:
		return Greeks{}, errors.New("refused lately")
	}
	ctx, cancel := context.WithTimeout(ctx, askFor)
	defer cancel()
	g, err := s.src.Greeks(ctx, name)
	s.mu.Lock()
	defer s.mu.Unlock()
	if err != nil {
		if ctx.Err() == nil {
			s.down = s.now().Add(again)
			log.Printf("options greeks err=%v", err)
		}
		return Greeks{}, err
	}
	if len(s.greeks) >= mostGreeks {
		clear(s.greeks)
	}
	g.Name, g.AsOf = name, s.now().Unix()
	s.greeks[name] = g
	return g, nil
}

// has is whether a chain has the option. The caller holds s.mu.
func (s *Store) has(name string) bool {
	o, ok := parseName(name)
	if !ok || s.coins[o.coin] == nil {
		return false
	}
	for _, e := range s.coins[o.coin].last.Expiries {
		if e.Code != o.code {
			continue
		}
		i, found := slices.BinarySearchFunc(e.Rows, o.strike, func(r Row, k float64) int { return cmp.Compare(r.Strike, k) })
		return found && (o.call && e.Rows[i].Call != nil || !o.call && e.Rows[i].Put != nil)
	}
	return false
}

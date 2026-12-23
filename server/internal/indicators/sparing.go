package indicators

import (
	"context"
	"errors"
	"sync"

	"candle/market"
	"candle/pine"
)

// maxRefused is how many answers a scan may fail to get for its script. A
// script that goes on without them would ask again with each of a thousand
// stocks.
const maxRefused = 10

// sparing leaves the sources alone after too many failures: only what has
// been there before is asked for then.
type sparing struct {
	mu     sync.Mutex
	had    map[string]bool
	failed int
	last   error
}

func (s *sparing) refused(what string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.failed < maxRefused || s.had[what] {
		return nil
	}
	return s.last
}

func (s *sparing) note(ctx context.Context, what string, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch {
	case err == nil:
		if s.had == nil {
			s.had = map[string]bool{}
		}
		s.had[what] = true
	case ctx.Err() == nil && !errors.Is(err, pine.ErrNoSymbol) && !errors.Is(err, pine.ErrNoSource): // these ask nobody
		s.failed++
		s.last = err
	}
}

func (s *sparing) bars(ctx context.Context, d pine.Data, symbol, interval string, from, to int64, opt pine.BarOptions) ([]market.Bar, pine.SymbolInfo, error) {
	what := symbol + "|" + interval
	if err := s.refused(what); err != nil {
		return nil, pine.SymbolInfo{}, err
	}
	list, info, err := d.Bars(ctx, symbol, interval, from, to, opt)
	s.note(ctx, what, err)
	return list, info, err
}

func (s *sparing) values(ctx context.Context, d pine.Data, q pine.ValueQuery) ([]pine.Value, error) {
	what := q.Kind + "|" + q.Symbol + "|" + q.Field
	if err := s.refused(what); err != nil {
		return nil, err
	}
	list, err := d.Values(ctx, q)
	s.note(ctx, what, err)
	return list, err
}

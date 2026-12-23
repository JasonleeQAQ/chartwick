package indicators

import (
	"errors"
	"sync"

	"candle/market"

	"chartwick/internal/provider"
)

// LowerBars tells which smaller bars of the chart's own symbol a script's
// values are worked out from.
type LowerBars struct {
	TF   string `json:"tf"`
	From int64  `json:"from"` // Unix seconds of the oldest one
	// Volume is false where the source gives none with them.
	Volume bool `json:"volume"`
}

// lowerSeen notes them as they are asked for.
type lowerSeen struct {
	mu   sync.Mutex
	last *LowerBars
}

func (s *lowerSeen) note(interval string, list []provider.Bar) {
	if s == nil || len(list) == 0 {
		return
	}
	tf, _ := provider.SplitInterval(interval)
	b := &LowerBars{TF: tf, From: list[0].T / 1000}
	for _, x := range list {
		if x.V > 0 {
			b.Volume = true
			break
		}
	}
	s.mu.Lock()
	s.last = b
	s.mu.Unlock()
}

// after is what holds after a run: that of before, for a machine that goes on
// asks only for the newest bars, or for none.
func (s *lowerSeen) after(before *LowerBars) *LowerBars {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.last == nil {
		return before
	}
	now := *s.last
	if before != nil && before.TF == now.TF {
		now.From, now.Volume = min(now.From, before.From), now.Volume || before.Volume
	}
	return &now
}

// finest is the interval to ask for instead where the source has no bars as
// short as wanted, "" where err is another one or it has none shorter than
// those of the chart.
func (d storeData) finest(err error) string {
	var none *market.NoBarsError
	if !errors.As(err, &none) || provider.IntervalMs(none.Finest) >= provider.IntervalMs(d.chart.Interval) {
		return ""
	}
	return none.Finest
}

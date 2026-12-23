package events

import (
	"context"
	"time"

	"candle/market"
)

// WithRolls is a Source that has, beside another's events, the days the
// continuous contracts of futures went over to another month.
type WithRolls struct {
	Source
	Rolls func(ctx context.Context, symbol string) ([]market.Roll, error)
}

// Covers is what the other one does, and the futures whose months are known.
func (s WithRolls) Covers(symbol string) bool {
	return market.HasRolls(symbol) || s.Source.Covers(symbol)
}

func (s WithRolls) Events(ctx context.Context, symbol string) (Found, error) {
	if !market.HasRolls(symbol) {
		return s.Source.Events(ctx, symbol)
	}
	rolls, err := s.Rolls(ctx, symbol)
	if err != nil {
		return Found{}, err
	}
	out := Found{Sources: []string{"Sina"}}
	for _, r := range rolls {
		out.Events = append(out.Events, RollEvent(r))
	}
	return out, nil
}

var newYork = func() *time.Location {
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		return time.UTC
	}
	return loc
}()

// RollEvent is r as an event.
func RollEvent(r market.Roll) Event {
	return Event{Kind: Roll, Date: time.UnixMilli(r.Day).In(newYork).Format(time.DateOnly), From: r.From.Code(), To: r.To.Code(), Gap: r.Gap}
}

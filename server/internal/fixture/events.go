package fixture

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"candle/market"
	"chartwick/internal/events"
	"chartwick/internal/provider"
)

// EventSource makes up quarterly earnings and dividends, and a split.
type EventSource struct {
	P    *Provider
	Desk *NewsDesk // may be nil
}

// quarterly is the dividend of every US stock, a share.
const quarterly = 0.25

func firstQuarter(now time.Time) time.Time {
	return time.Date(now.Year()-3, 1, 1, 0, 0, 0, 0, time.UTC)
}

// splitDay is that of the split of 4 for 1 of every stock.
func splitDay(now time.Time) string { return fmt.Sprintf("%d-08-31", now.Year()-1) }

func exDate(quarter time.Time) time.Time { return quarter.AddDate(0, 1, 8) }

// withDividends gives back to the bars of a US stock what was paid since.
func (w *series) withDividends(bars []provider.Bar, now time.Time) {
	if w.cal != calStock || !strings.HasPrefix(w.symbol, "US:") {
		return
	}
	for quarter := firstQuarter(now); exDate(quarter).Before(now); quarter = quarter.AddDate(0, 3, 0) {
		ex := exDate(quarter).UnixMilli()
		for i := range bars {
			if b := &bars[i]; b.T < ex {
				b.O, b.H, b.L, b.C = b.O+quarterly, b.H+quarterly, b.L+quarterly, b.C+quarterly
			}
		}
	}
}

// Covers is every US stock, and the futures with months. US:NVDA's source always refuses.
func (EventSource) Covers(symbol string) bool {
	return market.HasRolls(symbol) || strings.HasPrefix(symbol, "US:") && !strings.ContainsAny(symbol, "/*+^()")
}

var newYork = func() *time.Location {
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		panic(err)
	}
	return loc
}()

// rolls are the Mondays before the third Friday of each quarter's last month.
func rolls(symbol string, now time.Time) (out []market.Roll) {
	root := strings.TrimSuffix(strings.TrimPrefix(symbol, "CME:"), "2!")
	ahead := 0
	if strings.HasSuffix(symbol, "2!") {
		ahead = 3
	}
	of := func(quarter time.Time) market.Contract {
		quarter = quarter.AddDate(0, ahead, 0)
		return market.Contract{Root: root, Year: quarter.Year(), Month: int(quarter.Month())}
	}
	for q := time.Date(now.Year()-2, 3, 1, 0, 0, 0, 0, time.UTC); ; q = q.AddDate(0, 3, 0) {
		friday := q.AddDate(0, 0, (int(time.Friday)-int(q.Weekday())+7)%7+14)
		day := friday.AddDate(0, 0, -4)
		if day.After(now) {
			return out
		}
		out = append(out, market.Roll{Day: time.Date(day.Year(), day.Month(), day.Day(), 0, 0, 0, 0, newYork).UnixMilli(), From: of(q), To: of(q.AddDate(0, 3, 0)), Gap: 250.5})
	}
}

// Rolls are those the events tell of. The made-up prices do not jump at them,
// so older bars without the jumps are 250.5 higher for each.
func (p *Provider) Rolls(_ context.Context, symbol string) ([]market.Roll, error) {
	return rolls(symbol, p.Now()), nil
}

func (s EventSource) Events(_ context.Context, symbol string) (events.Found, error) {
	if market.HasRolls(symbol) {
		out := events.Found{Sources: []string{"Fixture"}}
		for _, r := range rolls(symbol, s.P.Now()) {
			out.Events = append(out.Events, events.RollEvent(r))
		}
		return out, nil
	}
	w, err := s.P.of(symbol)
	if err != nil || symbol == "US:NVDA" {
		return events.Found{}, errors.New("fixture: refused")
	}
	var out []events.Event
	now := s.P.Now()
	quarter := firstQuarter(now)
	date := func(d time.Time) string { return d.Format(time.DateOnly) }
	for i := 0; quarter.Before(now.AddDate(0, 3, 0)); i, quarter = i+1, quarter.AddDate(0, 3, 0) {
		report := quarter.AddDate(0, 0, 27)
		forecast := float64(int(w.price*1.5)+i) / 100
		e := events.Event{Kind: events.Earnings, Date: date(report), Forecast: &forecast, Expected: report.After(now)}
		if !e.Expected {
			eps := forecast + float64(i%3-1)/100
			surprise := (eps/forecast - 1) * 100
			e.EPS, e.Surprise, e.Period = &eps, &surprise, quarter.AddDate(0, 0, -1).Format("Jan 2006")
		} else if day := s.Desk.report(strings.TrimPrefix(symbol, "US:")); day != "" {
			e.Date = day
		}
		out = append(out, e)
		if ex := exDate(quarter); ex.Before(now) {
			out = append(out, events.Event{
				Kind: events.Dividend, Date: date(ex), Amount: quarterly, Currency: "USD",
				Declared: date(ex.AddDate(0, 0, -10)), Record: date(ex), Paid: date(ex.AddDate(0, 0, 4)),
			})
		}
	}
	if symbol == "US:MSFT" { // as when only the sources for refused addresses answer
		plain := out[:0]
		for _, e := range out {
			if e.Expected {
				continue
			}
			if e.Kind == events.Earnings {
				e.Forecast, e.Surprise, e.Source = nil, nil, "SEC"
				if zone, err := time.LoadLocation("America/New_York"); err == nil {
					day, _ := time.ParseInLocation(time.DateOnly, e.Date, zone)
					e.FiledAt = day.Add(16*time.Hour + 5*time.Minute).Unix()
				}
				if strings.HasPrefix(e.Period, "Dec") {
					year := *e.EPS * 4
					e.EPS, e.YearEPS = nil, &year
				}
			} else {
				e.Declared, e.Record, e.Paid, e.Source = "", "", "", "Sina"
			}
			plain = append(plain, e)
		}
		return events.Found{Events: plain, Sources: []string{"SEC", "Sina"}, Lacks: []string{"estimates"}}, nil
	}
	out = append(out, events.Event{Kind: events.Split, Date: splitDay(now), Ratio: "4:1"})
	out = append(out, s.Desk.splits(strings.TrimPrefix(symbol, "US:"))...)
	return events.Found{Events: out, Sources: []string{"Fixture"}}, nil
}

// Handed is what those events have; of US:NVDA the source knows nothing.
func (s EventSource) Handed(ctx context.Context, symbol string, now time.Time) (events.Handed, error) {
	found, err := s.Events(ctx, symbol)
	if err != nil {
		return events.Handed{}, events.ErrUnknown
	}
	r := events.Reply{Status: "ok", Events: found.Events}
	paid, _ := r.Payments(now)
	splits, _ := r.Divisions()
	return events.Handed{Payments: paid, Raised: len(symbol) % 5 * 3, Splits: splits}, nil
}

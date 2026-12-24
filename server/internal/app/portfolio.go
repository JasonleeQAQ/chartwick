package app

import (
	"context"
	"path/filepath"
	"slices"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/docs"
	"chartwick/internal/events"
	"chartwick/internal/fxrates"
	"chartwick/internal/paper"
	"chartwick/internal/portfolio"
	"chartwick/internal/provider"
)

// openPortfolios works on the same daily bars and events as the charts.
func openPortfolios(o Options, prov provider.Provider, mapper *provider.Mapper, store *bars.Store, stored *docs.Store, happened *events.Store) *portfolio.Service {
	if o.OldRates == nil {
		o.OldRates = fxrates.Open(filepath.Join(o.DataDir, "cache", "fxrates")).Load
	}
	dayOf := func(t time.Time) int {
		y, m, d := t.Date()
		return int(time.Date(y, m, d, 0, 0, 0, 0, time.UTC).Unix() / 86_400)
	}
	return portfolio.New(portfolio.Config{
		Now:       o.Now,
		Normalize: mapper.Normalize,
		Doc: func(id string) ([]byte, int64, error) {
			d, err := stored.Get(portfolio.Kind, id)
			return d.Data, d.Rev, err
		},
		Source: portfolio.Source{
			Facts: func(symbol string) portfolio.Facts {
				info, _ := provider.Describe(context.Background(), prov, symbol, "", false)
				return portfolio.Facts{Name: info.Name, Kind: info.Kind, Currency: info.Currency, Point: paper.PointOf(symbol), Dividends: provider.PaysDividends(symbol)}
			},
			Traded: func(symbol string, from, to time.Time) bool {
				info, err := provider.StaticInfo(symbol)
				return err != nil || tradedBetween(info, from, to)
			},
			Older: func(ctx context.Context, currencies []string) (map[string]portfolio.Closes, error) {
				got, err := o.OldRates(ctx, currencies)
				if err != nil {
					return nil, err
				}
				out := make(map[string]portfolio.Closes, len(got))
				for c, x := range got {
					out[c] = portfolio.Closes{Days: x.Days, Price: x.Price}
				}
				return out, nil
			},
			Closes: func(ctx context.Context, symbol string, total bool) (portfolio.Closes, error) {
				adj := provider.AdjSplits
				if total {
					adj = ""
				}
				series, err := provider.ResolveAdjusted(mapper, symbol, "1D", "", adj)
				if err != nil {
					return portfolio.Closes{}, err
				}
				r, err := store.Fetch(ctx, bars.Query{Symbol: series.Symbol, Interval: series.Interval, Limit: bars.MaxLimit})
				if err != nil {
					return portfolio.Closes{}, err
				}
				loc, err := time.LoadLocation(prov.Zone(series.Symbol))
				if err != nil {
					loc = time.UTC
				}
				var out portfolio.Closes
				for _, b := range r.Bars {
					day := dayOf(time.UnixMilli(b.T).In(loc))
					if n := len(out.Days); !(b.C > 0) || n > 0 && out.Days[n-1] >= day {
						continue
					}
					out.Days, out.Price = append(out.Days, day), append(out.Price, b.C)
				}
				if info, err := provider.Describe(ctx, prov, series.Symbol, series.Interval, false); err == nil {
					out.Source = info.Source
				}
				return out, nil
			},
			Events: func(ctx context.Context, symbol string) portfolio.Events {
				r := happened.Get(ctx, symbol)
				splits, known := r.Divisions()
				out := portfolio.Events{Known: known || r.Status == "none"}
				for _, d := range splits {
					if at, err := time.Parse(time.DateOnly, d.Date); err == nil {
						out.Splits = append(out.Splits, portfolio.Division{Day: dayOf(at), New: d.New, Old: d.Old, Plain: d.Plain()})
					}
				}
				if slices.Contains(r.Lacks, "dividends") {
					return out
				}
				for _, e := range r.Events {
					if at, err := time.Parse(time.DateOnly, e.Date); err == nil && e.Kind == events.Dividend && e.Amount > 0 {
						out.Paid = append(out.Paid, portfolio.Paid{Day: dayOf(at), Amount: e.Amount, Currency: e.Currency, Paid: e.Paid})
					}
				}
				return out
			},
		},
	})
}

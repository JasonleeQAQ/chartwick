package app

import (
	"context"

	"chartwick/internal/bars"
	"chartwick/internal/hub"
	"chartwick/internal/paper"
	"chartwick/internal/provider"
)

// openPaper starts the paper trading engine on the prices the server has.
func openPaper(o Options, prov provider.Provider, mapper *provider.Mapper, store *bars.Store, h *hub.Hub) (*paper.Manager, error) {
	m, err := paper.Open(paper.Config{
		DataDir:   o.DataDir,
		Now:       o.Now,
		Normalize: mapper.Normalize,
		Info: func(ctx context.Context, sym string) (provider.Info, error) {
			return provider.Describe(ctx, prov, sym, "", true)
		},
		Bars: func(ctx context.Context, sym, tf string, extended bool, from int64, limit int) ([]paper.Bar, error) {
			session := ""
			if extended {
				session = provider.SessionETH
			}
			series, err := provider.ResolveSeries(mapper, sym, tf, session)
			if err != nil {
				return nil, err
			}
			got, err := store.Fetch(ctx, bars.Query{Symbol: series.Symbol, Interval: series.Interval, From: from * 1000, Limit: limit})
			if err != nil {
				return nil, err
			}
			out := make([]paper.Bar, len(got.Bars))
			for i, b := range got.Bars {
				out[i] = paper.Bar{T: b.T / 1000, O: b.O, H: b.H, L: b.L, C: b.C}
			}
			return out, nil
		},
	})
	if err != nil {
		return nil, err
	}
	h.ListenQuotes(m.OnQuote)
	m.Connect(h.PinQuotes, func(msg paper.Message) { h.BroadcastJSON(msg) })
	return m, nil
}

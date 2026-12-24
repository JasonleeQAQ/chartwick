package app

import (
	"context"
	"slices"
	"strconv"
	"strings"
	"time"

	"chartwick/internal/alerts"
	"chartwick/internal/bars"
	"chartwick/internal/calendar"
	"chartwick/internal/events"
	"chartwick/internal/hub"
	"chartwick/internal/paper"
	"chartwick/internal/provider"
)

// openPaper starts the paper trading engine on the prices the server has.
func openPaper(o Options, prov provider.Provider, mapper *provider.Mapper, store *bars.Store, h *hub.Hub, happened *events.Store) (*paper.Manager, error) {
	m, err := paper.Open(paper.Config{
		DataDir:   o.DataDir,
		Now:       o.Now,
		Every:     o.PaperEvery,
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
		Splits:    splitsOf(happened, prov.Zone),
		Dividends: dividendsOf(happened, prov.Zone),
	})
	if err != nil {
		return nil, err
	}
	h.ListenQuotes(m.OnQuote)
	m.Connect(h.PinQuotes, func(msg paper.Message) { h.BroadcastJSON(msg) })
	return m, nil
}

// splitsForAlerts adds those an exchange has announced: some sources tell of a
// split only when the regular hours begin, and prices come from four o'clock on.
func splitsForAlerts(known func(context.Context, string, time.Time) []paper.Split, dates *calendar.Service, zoneOf func(string) string) func(context.Context, string, time.Time) []alerts.Split {
	return func(ctx context.Context, sym string, asOf time.Time) []alerts.Split {
		var out []alerts.Split
		zone, err := time.LoadLocation(zoneOf(sym))
		if err != nil {
			zone = time.UTC
		}
		for _, x := range dates.AnnouncedSplits(ctx).List {
			var s alerts.Split
			at, err := time.ParseInLocation(time.DateOnly, x.Date, zone)
			a, b, ok := strings.Cut(x.Ratio, ":")
			s.New, _ = strconv.ParseFloat(a, 64)
			s.Old, _ = strconv.ParseFloat(b, 64)
			if s.At = at.Unix(); x.Symbol == sym && err == nil && ok && s.New > 0 && s.Old > 0 {
				out = append(out, s)
			}
		}
		for _, x := range known(ctx, sym, asOf) {
			out = append(out, alerts.Split(x))
		}
		return out
	}
}

// splitsOf tells paper trading of the splits the events know, asking the
// source again when what is known is from before after.
func splitsOf(happened *events.Store, zoneOf func(string) string) func(context.Context, string, time.Time) []paper.Split {
	return func(ctx context.Context, sym string, after time.Time) []paper.Split {
		ask := happened.Get
		if !after.IsZero() {
			ask = func(ctx context.Context, sym string) events.Reply { return happened.After(ctx, sym, after) }
		}
		list, _ := ask(ctx, sym).Divisions()
		zone, err := time.LoadLocation(zoneOf(sym))
		if err != nil {
			zone = time.UTC
		}
		var out []paper.Split
		for _, d := range list {
			if at, err := time.ParseInLocation(time.DateOnly, d.Date, zone); err == nil && d.Plain() {
				out = append(out, paper.Split{At: at.Unix(), New: d.New, Old: d.Old})
			}
		}
		return out
	}
}

// dividendsOf tells paper trading of the dividends the events know. They are
// told in the shares of today; an account counts in those of the ex-date.
func dividendsOf(happened *events.Store, zoneOf func(string) string) func(context.Context, string) ([]paper.Dividend, bool) {
	return func(ctx context.Context, sym string) ([]paper.Dividend, bool) {
		r := happened.Get(ctx, sym)
		if r.Status != "ok" || slices.Contains(r.Lacks, "dividends") {
			return nil, false
		}
		zone, err := time.LoadLocation(zoneOf(sym))
		if err != nil {
			zone = time.UTC
		}
		midnight := func(date string) int64 {
			at, err := time.ParseInLocation(time.DateOnly, date, zone)
			if err != nil {
				return 0
			}
			return at.Unix()
		}
		splits, _ := r.Divisions()
		var out []paper.Dividend
		for _, e := range r.Events {
			d := paper.Dividend{At: midnight(e.Date), Pay: midnight(e.Paid), Each: e.Amount, Currency: e.Currency}
			if e.Kind != events.Dividend || !(e.Amount > 0) || d.At == 0 {
				continue
			}
			for _, x := range splits {
				if x.Date > e.Date && x.Plain() {
					d.Each *= x.Factor()
				}
			}
			out = append(out, d)
		}
		return out, true
	}
}

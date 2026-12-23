// Package app wires the server's parts together, the same way for the
// production binary and for the offline fixture (cmd/chartwick-fixture). Which
// market-data provider it runs on is the caller's choice.
package app

import (
	"context"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"candle/market"
	"chartwick"

	"chartwick/internal/alerts"
	"chartwick/internal/auth"
	"chartwick/internal/backup"
	"chartwick/internal/bars"
	"chartwick/internal/calendar"
	"chartwick/internal/company"
	"chartwick/internal/docs"
	"chartwick/internal/events"
	"chartwick/internal/hub"
	"chartwick/internal/indicators"
	"chartwick/internal/logos"
	"chartwick/internal/macro"
	"chartwick/internal/markets"
	"chartwick/internal/paper"
	"chartwick/internal/provider"
	"chartwick/internal/push"
	"chartwick/internal/safehttp"
	"chartwick/internal/server"
	"chartwick/internal/state"
	"chartwick/internal/stats"
	"chartwick/internal/yields"
)

// Options configures an App.
type Options struct {
	DataDir string
	SeedDir string
	// Provider makes the market-data source; cacheDir is where it may keep
	// downloaded lists.
	Provider func(cacheDir string) provider.Provider
	Events   events.Source          // nil for the real one
	Company  company.Source         // nil for the real one
	Logos    logos.Source           // nil for the real one
	NoLogos  bool                   // none are fetched
	Calendar calendar.Source        // nil for the real one
	Yields   yields.Source          // nil for the real one
	Economy  macro.Source           // monthly figures, nil for the real one
	Markets  markets.Source         // the table of stocks, nil for the real one
	Coins    markets.CoinSource     // nil for the real one
	Auth     auth.Config            // DataDir is filled in
	WebFS    fs.FS                  // the front end, nil for none
	Now      func() time.Time       // the market clock, nil for the real one
	Derivs   indicators.DerivSource // open interest, funding and the like, nil for none
	// MarketsPause is the time between two requests for the table, 0 for the
	// polite one, below 0 for none.
	MarketsPause time.Duration
	Webhooks     *safehttp.Client // nil for the one that reaches the public internet
	Push         *safehttp.Client // the same for push messages
}

// App is a wired server.
type App struct {
	Handler http.Handler
	Auth    *auth.Manager

	state  *state.Store
	bars   *bars.Store
	hub    *hub.Hub
	alerts *alerts.Manager
	paper  *paper.Manager
	table  *markets.Store
	logos  *logos.Service // nil for none or another one
	push   *push.Manager
	funds  *markets.Store
	coins  *markets.CoinTable
	dates  *calendar.Service
	yields *yields.Store
}

// LoadMapper reads the symbol map from seedDir, or the embedded one.
func LoadMapper(seedDir string) *provider.Mapper {
	mapper, err := provider.LoadMapperWithFS(filepath.Join(seedDir, "symbol_map.json"), chartwick.SeedDataFS())
	if err != nil {
		log.Printf("warn load symbol_map.json err=%v fallback=rules", err)
		mapper, _ = provider.LoadMapper("")
	}
	return mapper
}

// New opens the stores in the data directory and builds the handler.
func New(o Options) (*App, error) {
	if err := os.MkdirAll(o.DataDir, 0o700); err != nil {
		return nil, fmt.Errorf("create data dir: %w", err)
	}
	o.Auth.DataDir = o.DataDir
	authMgr, err := auth.New(o.Auth)
	if err != nil {
		return nil, fmt.Errorf("init auth: %w", err)
	}
	if authMgr.NeedsSetup() {
		// Never print the raw setup code to stdout/container logs; log only the 0600 file path.
		log.Printf("setup required file=%s", filepath.Join(o.DataDir, "setup-code"))
	}

	seedFS := chartwick.SeedDataFS()
	mapper := LoadMapper(o.SeedDir)
	cacheDir := filepath.Join(o.DataDir, "cache")
	prov := provider.Spreads{Provider: o.Provider(cacheDir)}

	barStore, err := bars.NewStore(prov, bars.Config{Dir: filepath.Join(cacheDir, "bars"), Now: o.Now})
	if err != nil {
		return nil, fmt.Errorf("init bars cache: %w", err)
	}
	docStore, err := docs.Open(o.DataDir, docs.Config{})
	if err != nil {
		return nil, fmt.Errorf("init document store: %w", err)
	}
	stateStore, err := state.Open(state.Config{
		DataDir: o.DataDir, SeedDir: o.SeedDir, SeedFS: seedFS, Mapper: mapper, Docs: docStore,
	})
	if err != nil {
		return nil, fmt.Errorf("init state store: %w", err)
	}
	scriptStore, err := indicators.OpenScriptStore(o.DataDir)
	if err != nil {
		return nil, fmt.Errorf("init scripts store: %w", err)
	}
	var web *events.Web
	if o.Events == nil {
		web = events.NewWeb()
		o.Events = web
		if p, ok := prov.Provider.(provider.Roller); ok {
			o.Events = events.WithRolls{Source: o.Events, Rolls: p.Rolls}
		}
	}
	eventStore, err := events.NewStore(o.Events, filepath.Join(cacheDir, "events"), o.Now)
	if err != nil {
		return nil, fmt.Errorf("init events cache: %w", err)
	}
	if o.Company == nil {
		o.Company = company.NewWeb()
	}
	companies, err := company.New(o.Company, filepath.Join(cacheDir, "company"), o.Now)
	if err != nil {
		return nil, fmt.Errorf("init company cache: %w", err)
	}
	if web != nil {
		web.Count = companies.Counted
	}
	if o.Calendar == nil {
		o.Calendar = calendar.NewWeb()
	}
	dates, err := calendar.Open(calendar.Config{Source: o.Calendar, Dir: filepath.Join(cacheDir, "calendar"), Now: o.Now, Reports: eventStore})
	if err != nil {
		return nil, fmt.Errorf("init calendar cache: %w", err)
	}
	if o.Yields == nil {
		o.Yields = yields.NewWeb()
	}
	treasury, err := yields.Open(o.Yields, filepath.Join(cacheDir, "yields"), o.Now)
	if err != nil {
		return nil, fmt.Errorf("init yields cache: %w", err)
	}
	companies.Splits = func(ctx context.Context, symbol string) ([]events.Division, bool) {
		return eventStore.Get(ctx, symbol).Divisions()
	}
	if o.Economy == nil {
		o.Economy = macro.NewWeb()
	}
	economy, err := macro.New(o.Economy, filepath.Join(cacheDir, "macro"), o.Now)
	if err != nil {
		return nil, fmt.Errorf("init macro cache: %w", err)
	}
	if o.Markets == nil {
		o.Markets = markets.NewWeb(cacheDir)
	}
	now := o.Now
	if now == nil {
		now = time.Now
	}
	table, err := markets.Open(markets.Config{Source: o.Markets, Dir: filepath.Join(cacheDir, "markets"), Now: o.Now, Watchlist: stateStore.AllSymbols, Pause: o.MarketsPause,
		PerShare: func(ctx context.Context, symbol string) (markets.PerShare, bool) {
			f := companies.Financials(ctx, symbol).Data
			if f == nil {
				return markets.PerShare{}, false
			}
			y, ok := f.LastYear()
			return markets.PerShare{EPS: y.EPS, End: y.End, Income: y.Income}, ok
		},
		Reported: func(ctx context.Context, symbol string) (float64, int, bool) {
			return eventStore.Get(ctx, symbol).LastYear(now())
		}})
	if err != nil {
		return nil, fmt.Errorf("init markets cache: %w", err)
	}
	companies.Read = func(symbol string, y company.Year) {
		table.Learn(symbol, markets.PerShare{EPS: y.EPS, End: y.End, Income: y.Income})
	}
	funds, err := markets.Open(markets.Config{Source: o.Markets, Stocks: table, Dir: filepath.Join(cacheDir, "markets"), Now: o.Now, Pause: o.MarketsPause})
	if err != nil {
		return nil, fmt.Errorf("init markets cache: %w", err)
	}
	var marks *logos.Service
	if o.Logos == nil && !o.NoLogos {
		// Without them the pages show letters.
		if marks, err = logos.Open(logos.Config{Dir: filepath.Join(cacheDir, "logos"), Name: logos.Names(table.Name, funds.Name), Website: companies.Website}); err != nil {
			log.Printf("logos are off: %v", err)
		} else {
			o.Logos = marks
		}
	}
	if o.Coins == nil {
		o.Coins = markets.NewWeb(cacheDir)
	}
	coinConf := markets.CoinConfig{Source: o.Coins, Dir: filepath.Join(cacheDir, "markets"), Now: o.Now, Pause: o.MarketsPause}
	if p, ok := prov.Provider.(interface{ CoinPairs() []market.Ticker }); ok {
		coinConf.Pairs = p.CoinPairs
	}
	coins := markets.OpenCoins(coinConf)
	engine := indicators.NewEngine(barStore, mapper, scriptStore, indicators.Config{
		UpstreamFS: chartwick.UpstreamIndicatorsFS(),
		Now:        o.Now,
		Derivs:     o.Derivs,
		Events:     eventStore,
		Company:    companies,
		Economy:    economy,
		About:      func(symbol string) indicators.About { return indicators.About(table.About(symbol)) },
		Late:       func(symbol, interval string) time.Duration { return provider.Late(prov, symbol, interval) },
	})
	// Its clock is the real one: tokens and sessions are of this world.
	pushMgr, err := push.Open(push.Config{DataDir: o.DataDir, SessionEnds: authMgr.SessionEnds, Client: o.Push})
	if err != nil { // the files stay as they are; alerts do not need it
		log.Printf("push is off: %v", err)
	}
	alertMgr, err := alerts.Open(alerts.Config{
		DataDir: o.DataDir, SeedDir: o.SeedDir, SeedFS: seedFS,
		Mapper: mapper, Bars: barStore, Indicators: engine, Now: o.Now,
		Watchlist: stateStore.WatchlistSymbols, Webhooks: o.Webhooks, Push: pushAlerts(pushMgr),
	})
	if err != nil {
		return nil, fmt.Errorf("init alerts: %w", err)
	}
	// Spreads has the methods of a Provider only.
	depth, _ := prov.Provider.(provider.DepthProvider)
	wsHub := hub.New(prov, mapper, barStore, hub.Config{
		SessionValidator: authMgr.ValidSessionHash,
		Indicators:       engine,
		Alerts:           alertMgr,
		Depth:            depth,
		Now:              o.Now,
	})
	paperMgr, err := openPaper(o, prov, mapper, barStore, wsHub)
	if err != nil { // the file stays as it is; charts and alerts do not need it
		log.Printf("paper trading is off: %v", err)
	}
	return &App{
		Handler: server.New(server.Dependencies{
			Auth: authMgr, Prov: prov, Mapper: mapper, Bars: barStore, State: stateStore, Docs: docStore,
			Hub: wsHub, Indicators: engine, Alerts: alertMgr, Paper: paperMgr, Events: eventStore, Push: pushMgr,
			Markets: table, Funds: funds, Coins: coins, Company: companies, Logos: o.Logos, Calendar: dates, Yields: treasury, Stats: &stats.Service{Bars: barStore, Prov: prov, Now: o.Now}, WebFS: o.WebFS,
			Backup: backup.New(backup.Config{DataDir: o.DataDir, State: stateStore, Docs: docStore, Scripts: scriptStore, Alerts: alertMgr}),
		}),
		Auth: authMgr, state: stateStore, bars: barStore, hub: wsHub, alerts: alertMgr, paper: paperMgr, table: table, funds: funds, coins: coins, push: pushMgr,
		dates: dates, yields: treasury, logos: marks,
	}, nil
}

// pushAlerts hands what fired to m, nil when there is none.
func pushAlerts(m *push.Manager) func(alerts.LogEntry) {
	if m == nil {
		return nil
	}
	return func(e alerts.LogEntry) {
		m.Tell(push.Alert{ID: e.ID, Name: e.Name, Symbol: e.Symbol, TF: e.TF, Message: e.Message, At: e.FiredAt})
	}
}

// HTTPServer is an http.Server for h with the timeouts a public address needs.
func HTTPServer(h http.Handler) *http.Server {
	return &http.Server{
		Handler:           h,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    64 << 10,
	}
}

// Close stops the feeds and writes everything to disk.
func (a *App) Close() {
	a.hub.Close()
	if a.paper != nil {
		a.paper.Close()
	}
	a.alerts.Close()
	if a.push != nil {
		a.push.Close()
	}
	if a.logos != nil {
		a.logos.Close()
	}
	a.dates.Close()
	a.yields.Close()
	a.coins.Close()
	a.funds.Close()
	a.table.Close()
	a.bars.Flush()
	if err := a.state.Flush(); err != nil {
		log.Printf("warn flush state err=%v", err)
	}
	if err := a.Auth.Flush(); err != nil {
		log.Printf("warn flush auth err=%v", err)
	}
}

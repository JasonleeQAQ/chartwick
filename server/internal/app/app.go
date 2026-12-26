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
	"sync"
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
	"chartwick/internal/economy"
	"chartwick/internal/events"
	"chartwick/internal/extras"
	"chartwick/internal/fxrates"
	"chartwick/internal/happening"
	"chartwick/internal/hub"
	"chartwick/internal/indicators"
	"chartwick/internal/logos"
	"chartwick/internal/macro"
	"chartwick/internal/mail"
	"chartwick/internal/markets"
	"chartwick/internal/news"
	"chartwick/internal/options"
	"chartwick/internal/outgoing"
	"chartwick/internal/paper"
	"chartwick/internal/portfolio"
	"chartwick/internal/provider"
	"chartwick/internal/push"
	"chartwick/internal/safehttp"
	"chartwick/internal/screenwatch"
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
	Provider   func(cacheDir string) provider.Provider
	Events     events.Source                     // nil for the real one
	Company    company.Source                    // nil for the real one
	Logos      logos.Source                      // nil for the real one
	NoLogos    bool                              // none are fetched
	Extras     *extras.Folder                    // what this installation adds, nil for nothing
	Calendar   calendar.Source                   // nil for the real one
	News       news.Source                       // nil for the real one
	Yields     func(yields.Market) yields.Source // by country, nil for the real ones
	World      economy.Source                    // figures of all countries, nil for the real one
	Options    options.Source                    // nil for the real one
	Economy    macro.Source                      // monthly figures, nil for the real one
	Markets    markets.Source                    // the table of stocks, nil for the real one
	Coins      markets.CoinSource                // nil for the real one
	Pools      markets.PoolSource                // nil for the real one
	Abroad     markets.AbroadSource              // the stocks of other countries, nil for the real one
	OldRates   OldRates                          // of currencies, before their pairs begin; nil for the real ones
	Auth       auth.Config                       // DataDir is filled in
	WebFS      fs.FS                             // the front end, nil for none
	Now        func() time.Time                  // the market clock, nil for the real one
	Derivs     indicators.DerivSource            // open interest, funding and the like, nil for none
	SECContact string
	// NoRanges leaves the minutes of indices with the one price their sources have:
	// the prices seen between them are not put in. The chart goes on saying it.
	NoRanges bool
	// LogOpenings writes the first quarter of an hour of the sessions of the
	// watchlists' indices to the log, with CollectMinutes.
	LogOpenings bool
	// DefiLlama may be asked for figures of coins, see company.Web.AskLlama.
	DefiLlama bool
	// CoinMetrics may be asked for figures of coins.
	CoinMetrics bool
	// Papers may be asked for headlines: on the news page, in alerts and in the
	// details of a symbol. Without it there are central banks and the filings
	// of companies.
	Papers bool
	// MarketsPause is the time between two requests for the table, 0 for the
	// polite one, below 0 for none.
	MarketsPause time.Duration
	PaperEvery   time.Duration // between two looks at the bars and dividends of paper accounts, 0 for a minute
	// CollectMinutes fetches the bars of a minute of the watchlists once a day.
	CollectMinutes bool
	// Silent has alerts judged and listed as ever, and nothing sent to anybody.
	Silent bool
	// How webhooks, push messages and e-mail are sent: the first two are the
	// zero value but in tests. All go through the door New makes for them.
	Webhooks, Push safehttp.Config
	Mail           mail.Config // none where nothing is set
}

// OldRates are dollars for a unit of each currency in list, by days.
type OldRates func(ctx context.Context, list []string) (map[string]fxrates.Series, error)

// App is a wired server.
type App struct {
	stop    context.CancelFunc // of the regular work
	Handler http.Handler
	Auth    *auth.Manager

	state      *state.Store
	bars       *bars.Store
	ranges     *provider.Ranges
	hub        *hub.Hub
	alerts     *alerts.Manager
	screens    *screenwatch.Watcher
	paper      *paper.Manager
	portfolios *portfolio.Service
	table      *markets.Store
	logos      *logos.Service // nil for none or another one
	push       *push.Manager
	mail       *mail.Manager // nil for none
	funds      *markets.Store
	coins      *markets.CoinTable
	pairs      *markets.PairTable // nil when the provider has none
	pools      *markets.PoolTable
	abroad     *markets.Abroad
	dates      *calendar.Service
	stories    *news.Service
	yields     *yields.Book
	world      *economy.Store
	firms      *company.Service
	chains     *options.Store
}

var _ markets.CoinHours = (*provider.Upstream)(nil) // else the column would be gone without a word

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
	provider.UseNames(o.Extras)
	cacheDir := filepath.Join(o.DataDir, "cache")
	prov := provider.Spreads{Provider: o.Provider(cacheDir)}

	minutes := "" // with the other bars, the oldest of which go
	if o.CollectMinutes {
		minutes = filepath.Join(o.DataDir, "minutes")
	}
	ranges, noted := openRanges(o, prov, filepath.Join(cacheDir, "ranges.json"))
	barStore, err := bars.NewStore(prov, bars.Config{Dir: filepath.Join(cacheDir, "bars"), Minutes: minutes, Now: o.Now, NoRanges: o.NoRanges, Noted: noted})
	if err != nil {
		return nil, fmt.Errorf("init bars cache: %w", err)
	}
	docStore, err := docs.Open(o.DataDir, docs.Config{})
	if err != nil {
		return nil, fmt.Errorf("init document store: %w", err)
	}
	first := firstStart(o)
	stateStore, err := state.Open(state.Config{
		DataDir: o.DataDir, SeedDir: o.SeedDir, SeedFS: seedFS, Mapper: mapper, Docs: docStore, OwnList: first.list, Problem: first.problem(ownList),
	})
	if err != nil {
		return nil, fmt.Errorf("init state store: %w", err)
	}
	scriptStore, err := indicators.OpenScriptStore(o.DataDir)
	if err != nil {
		return nil, fmt.Errorf("init scripts store: %w", err)
	}
	var web *events.Web
	source, _ := o.Events.(handing)
	if o.Events == nil {
		web = events.NewWeb()
		o.Events = web
		source = web
		if p, ok := prov.Provider.(provider.Roller); ok {
			o.Events = events.WithRolls{Source: o.Events, Rolls: p.Rolls}
		}
	}
	eventStore, err := events.NewStore(o.Events, filepath.Join(cacheDir, "events"), o.Now)
	if err != nil {
		return nil, fmt.Errorf("init events cache: %w", err)
	}
	noPapers := o.News == nil && !o.Papers
	if o.Company == nil {
		web := company.NewWeb()
		if err := web.SetContact(o.SECContact); err != nil {
			return nil, err
		}
		if o.DefiLlama {
			web.AskLlama()
		}
		if !o.CoinMetrics {
			web.CoinMetrics = ""
		}
		if noPapers {
			web.NoPapers()
		}
		o.Company = web
	}
	if o.News == nil {
		// Google News and the SEC are asked by one of the two, not by both.
		w, ok := o.Company.(*company.Web)
		if !ok {
			w = company.NewWeb()
			if noPapers {
				w.NoPapers()
			}
		}
		w2 := news.NewWeb(w)
		w2.NoPapers = noPapers
		o.News = w2
	}
	companies, err := company.New(o.Company, filepath.Join(cacheDir, "company"), o.Now)
	if err != nil {
		return nil, fmt.Errorf("init company cache: %w", err)
	}
	companies.NoPapers = noPapers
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
	curves, err := yields.OpenAll(o.Yields, filepath.Join(cacheDir, "yields"), o.Now)
	if err != nil {
		return nil, fmt.Errorf("init yields cache: %w", err)
	}
	if o.World == nil {
		o.World = economy.NewWeb()
	}
	world, err := economy.Open(o.World, filepath.Join(cacheDir, "economy"), o.Now)
	if err != nil {
		return nil, fmt.Errorf("init economy cache: %w", err)
	}
	if o.Options == nil {
		o.Options = options.NewWeb()
	}
	chains := options.Open(o.Options, func() bool { return string(stateStore.Get().Prefs[options.PrefOn]) == "true" }, o.Now)
	companies.Splits = func(ctx context.Context, symbol string) ([]events.Division, bool) {
		return eventStore.Get(ctx, symbol).Divisions()
	}
	if o.Economy == nil {
		o.Economy = macro.NewWeb()
	}
	bureau, err := macro.New(o.Economy, filepath.Join(cacheDir, "macro"), o.Now)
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
	figures := &stats.Service{Bars: barStore, Prov: prov, Now: o.Now}
	table, err := markets.Open(markets.Config{Source: o.Markets, Index: figures.MarketDays, Dir: filepath.Join(cacheDir, "markets"), Now: o.Now, Watchlist: stateStore.AllSymbols, Pause: o.MarketsPause,
		Reports: reports{companies, source, dates, now},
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
	companies.Filed = func(symbol string, asOf int64, s company.Statements) { table.Filed(symbol, asOf, s.Latest) }
	funds, err := markets.Open(markets.Config{Source: o.Markets, Stocks: table, Index: figures.MarketDays, Dir: filepath.Join(cacheDir, "markets"), Now: o.Now, Pause: o.MarketsPause})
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
	coinConf.Hours, _ = prov.Provider.(markets.CoinHours)
	coins := markets.OpenCoins(coinConf)
	if o.Pools == nil {
		o.Pools = markets.NewWeb(cacheDir)
	}
	pools := markets.OpenPools(markets.PoolConfig{Source: o.Pools, Dir: filepath.Join(cacheDir, "markets"), Now: o.Now, Pause: o.MarketsPause})
	if o.Abroad == nil {
		o.Abroad = markets.NewWeb(cacheDir)
	}
	abroad, err := markets.OpenAbroad(markets.AbroadConfig{Source: o.Abroad, Dir: filepath.Join(cacheDir, "markets"), Now: o.Now, Pause: o.MarketsPause,
		Others: func() bool { return table.ReadsDays() || funds.ReadsDays() }, Lists: markets.ReadLists(o.Extras)})
	if err != nil {
		return nil, fmt.Errorf("init markets cache: %w", err)
	}
	var pairs *markets.PairTable
	if p, ok := prov.Provider.(markets.PairSource); ok {
		pairs = markets.OpenPairs(p, o.Now)
	}
	engine := indicators.NewEngine(barStore, mapper, scriptStore, indicators.Config{
		UpstreamFS: chartwick.UpstreamIndicatorsFS(),
		Extras:     o.Extras,
		Now:        o.Now,
		Derivs:     o.Derivs,
		Events:     eventStore,
		Company:    companies,
		Chains:     companies,
		Economy:    economy.Figures{US: bureau, World: world, Stocks: table},
		About:      func(symbol string) indicators.About { return indicators.About(table.About(symbol)) },
		Late:       func(symbol, interval string) provider.Lateness { return provider.LatenessOf(prov, symbol, interval) },
	})
	go engine.Prepare()
	stories := news.Open(news.Config{
		Source: o.News, Symbol: companies.NewsNow, Watchlist: stateStore.WatchlistSymbols, Mine: stateStore.AllSymbols, Reports: dates.Companies, Normalize: mapper.Normalize, Now: o.Now,
		About: func(ctx context.Context, symbol string) (company.Subject, bool) {
			i, err := provider.Describe(ctx, prov, symbol, "", false)
			return company.SubjectOf(i), err == nil
		},
		Flow: func(id string) ([]byte, bool) {
			d, err := docStore.Get("newsflow", id)
			return d.Data, err == nil
		},
	})
	door := outgoing.New(o.Silent)
	if door.Shut() { // scripts look for this line
		log.Printf("silent: alerts are judged and listed, nothing is sent")
	} else if o.Auth.Instance != "" {
		log.Printf("warn instance %s sends its alerts: on a copy of the data of another installation each comes twice, unless CHARTWICK_SILENT=true", o.Auth.Instance)
	}
	// Its clock is the real one: tokens and sessions are of this world.
	pushMgr, err := push.Open(push.Config{DataDir: o.DataDir, SessionEnds: authMgr.SessionEnds, Client: push.NewClient(door, o.Push), Silent: door.Shut()})
	if err != nil { // the files stay as they are; alerts do not need it
		log.Printf("push is off: %v", err)
	}
	o.Mail.Door = door
	mailMgr, err := mail.Open(o.Mail)
	if err != nil { // a wrong setting is no reason to be without alerts
		log.Printf("e-mail is off: %v", err)
	}
	screens := screenwatch.Open(screenwatch.Config{Path: filepath.Join(cacheDir, "markets", "screens.json"), Now: o.Now, Screen: func(id string) ([]byte, bool) {
		d, err := docStore.Get("screener", id)
		return d.Data, err == nil
	}})
	alertMgr, err := alerts.Open(alerts.Config{
		DataDir: o.DataDir, SeedDir: o.SeedDir, SeedFS: seedFS, OwnSeed: first.alerts, Problem: first.problem(ownAlerts),
		Mapper: mapper, Bars: barStore, Indicators: engine, Now: o.Now,
		Watchlist: stateStore.WatchlistSymbols, Webhooks: safehttp.New(door, o.Webhooks), Silent: door.Shut(), Push: pushAlerts(pushMgr), Email: mailAlerts(mailMgr), Events: happened(stories, screens), EventRoom: screenwatch.Rooms(stories.Room),
		Companies: &valuations{table: table, dates: dates, now: now},
		Splits:    splitsForAlerts(splitsOf(eventStore, prov.Zone), dates, prov.Zone),
		Ticker: func(symbol string) string {
			info, _ := prov.Info(context.Background(), symbol, false)
			return info.Ticker
		},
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
	paperMgr, err := openPaper(o, prov, mapper, barStore, wsHub, eventStore)
	if err != nil { // the file stays as it is; charts and alerts do not need it
		log.Printf("paper trading is off: %v", err)
	}
	portfolios := openPortfolios(o, prov, mapper, barStore, docStore, eventStore)
	barStore.Listed(stateStore.AllSymbols)
	collecting, stop := context.WithCancel(context.Background())
	go ranges.Run(collecting)
	if o.CollectMinutes {
		go (&bars.Collector{Store: barStore, Symbols: stateStore.AllSymbols, Pause: 3 * time.Second, Now: now}).Run(collecting)
		if !o.NoRanges {
			refused := func() time.Time { return provider.RefusedIndices(prov) }
			go (&following{listed: stateStore.AllSymbols, now: now, follow: wsHub.FollowQuotes, refused: refused, learn: learnLast(prov)}).run(collecting)
			if o.LogOpenings {
				go newOpeningLog(prov, barStore, stateStore.AllSymbols, now).run(collecting)
			}
		}
	}
	srv := server.New(server.Dependencies{
		Auth: authMgr, Prov: prov, Mapper: mapper, Bars: barStore, State: stateStore, Docs: docStore,
		Hub: wsHub, Indicators: engine, Alerts: alertMgr, Paper: paperMgr, Portfolios: portfolios, Events: eventStore, Push: pushMgr, Mail: mailMgr, Silent: door.Shut(),
		Markets: table, Funds: funds, Coins: coins, Pairs: pairs, Pools: pools, Abroad: abroad, Company: companies, Logos: o.Logos, Pictures: logos.OpenAdded(o.Extras, mapper.Normalize), Calendar: dates, News: stories, Yields: curves, World: world, Options: chains, Stats: figures, WebFS: o.WebFS,
		Backup: backup.New(backup.Config{DataDir: o.DataDir, State: stateStore, Docs: docStore, Scripts: scriptStore, Alerts: alertMgr}),
	})
	screens.Bind(srv.ScreenRows)
	o.Extras.Tell()
	return &App{
		stop: stop, screens: screens, Handler: srv,
		Auth: authMgr, state: stateStore, bars: barStore, ranges: ranges, hub: wsHub, alerts: alertMgr, paper: paperMgr, portfolios: portfolios, table: table, funds: funds, coins: coins, pairs: pairs, pools: pools, abroad: abroad, push: pushMgr, mail: mailMgr,
		dates: dates, stories: stories, yields: curves, world: world, firms: companies, chains: chains, logos: marks,
	}, nil
}

// happened asks the one who knows of the kind of event.
func happened(stories *news.Service, screens *screenwatch.Watcher) func(context.Context, happening.Watch) happening.Found {
	return func(ctx context.Context, w happening.Watch) happening.Found {
		if w.OfScreen() {
			return screens.Happened(ctx, w)
		}
		return stories.Happened(ctx, w)
	}
}

// pushAlerts hands what fired to m, nil when there is none.
func pushAlerts(m *push.Manager) func([]alerts.LogEntry) {
	if m == nil {
		return nil
	}
	one := func(e alerts.LogEntry) push.Alert {
		return push.Alert{ID: e.ID, Name: e.Name, Symbol: e.Symbol, TF: e.TF, Message: e.Message, At: e.FiredAt, Silent: e.Quiet}
	}
	return func(list []alerts.LogEntry) {
		a := one(list[0])
		if len(list) > 1 {
			for _, e := range list {
				a.All = append(a.All, one(e))
			}
		}
		m.Tell(a)
	}
}

// mailAlerts is the same by e-mail.
func mailAlerts(m *mail.Manager) func([]alerts.LogEntry, func(alerts.WebhookResult)) {
	if m == nil {
		return nil
	}
	return func(list []alerts.LogEntry, done func(alerts.WebhookResult)) {
		m.Tell(server.AlertMail(list), func(r mail.Result) { done(server.MailResult(r)) })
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
	a.stop()
	a.hub.Close()
	if a.paper != nil {
		a.paper.Close()
	}
	a.portfolios.Close()
	a.alerts.TellGathered()
	// Both send what still waits, for a few seconds at most, and before the alerts
	// are closed, which write down what became of the last.
	var last sync.WaitGroup
	if a.mail != nil {
		last.Go(a.mail.Close)
	}
	if a.push != nil {
		last.Go(a.push.Close)
	}
	last.Wait()
	a.alerts.Close()
	a.screens.Close()
	if a.logos != nil {
		a.logos.Close()
	}
	a.stories.Close()
	a.dates.Close()
	a.yields.Close()
	a.world.Close()
	a.firms.Close()
	a.chains.Close()
	a.coins.Close()
	if a.pairs != nil {
		a.pairs.Close()
	}
	a.pools.Close()
	a.abroad.Close()
	a.funds.Close()
	a.table.Close()
	a.bars.Flush()
	a.ranges.Flush()
	if err := a.state.Flush(); err != nil {
		log.Printf("warn flush state err=%v", err)
	}
	if err := a.Auth.Flush(); err != nil {
		log.Printf("warn flush auth err=%v", err)
	}
}

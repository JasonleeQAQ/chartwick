package alerts

import (
	"context"
	"fmt"
	"io/fs"
	"log"
	"os"
	"strings"
	"sync"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/fsutil"
	"chartwick/internal/indicators"
	"chartwick/internal/provider"
	"chartwick/internal/safehttp"
)

const (
	// freshQuote is how old a price may be for a new alert to begin from it.
	freshQuote = 2 * time.Minute
	// quietQuotes is how long quotes must have been silent for the prices of
	// a chart to stand in for them. Two sources at once would take turns on
	// both sides of a level.
	quietQuotes = 30 * time.Second
	// patience is how long data may be missing before it counts as an error.
	patience  = 2 * time.Minute
	saveEvery = time.Minute // of how far judging got, between firings
	reloadGap = 30 * time.Second
)

// Config configures the Manager.
type Config struct {
	DataDir    string
	SeedDir    string
	SeedFS     fs.FS
	Mapper     *provider.Mapper
	Bars       *bars.Store
	Indicators *indicators.Engine
	// Watchlist is the symbols of a list, false if there is none of that id.
	Watchlist func(id string) ([]string, bool)
	// Ticker is a symbol with the exchange it is listed on, "NASDAQ:AAPL". It
	// must not wait for anyone; nil for what the symbol itself tells.
	Ticker   func(symbol string) string
	Webhooks *safehttp.Client // nil for the usual one
	// Push sends an entry to devices without an open page. It must not wait
	// for them.
	Push   func(LogEntry)
	MaxLog int
	Now    func() time.Time // the market clock

	Callbacks
}

// Callbacks tell of what happens; any may be nil. They may ask the Manager
// for anything, but not change it.
type Callbacks struct {
	OnFired   func(entry LogEntry, alert Alert)
	OnChanged func()         // of the list: alerts, their statuses or the log
	OnLog     func(LogEntry) // the webhook of an entry is done
}

type lastPrice struct {
	price float64
	at    time.Time
}

// Manager keeps the alerts and judges them on what the hub hears.
type Manager struct {
	dir       string
	mapper    *provider.Mapper
	bars      *bars.Store
	ind       *indicators.Engine
	watchlist func(string) ([]string, bool)
	closes    closer
	ticker    func(string) string
	maxLog    int
	now       func() time.Time

	cbMu sync.RWMutex
	cb   Callbacks

	push     func(LogEntry) // may be nil
	hooks    *safehttp.Client
	hookJobs chan hookJob

	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup
	wake   chan struct{} // the saver's

	ioMu sync.Mutex // held to write files; taken before mu
	mu   sync.Mutex // everything below

	alerts   []*Alert
	log      []LogEntry           // newest first
	states   map[string]*runState // by stateKey
	members  map[string][]string  // the symbols of each alert that is on
	quotes   map[string][]*runner // by symbol
	groups   map[provider.Series]*group
	problems map[string]*Problem // of alerts that could not be planned at all
	last     map[string]lastPrice
	told     string          // the troubles the pages know of
	timing   map[string]bool // alerts whose time has come and that are being told of
	pricing  chan struct{}   // has room for as many as may ask for a price for them

	dirtyAlerts, dirtyLog, dirtyStates bool

	seriesMu sync.Mutex
	seriesOf map[provider.Series]*seriesLock
}

// seriesLock keeps two rounds on one row of bars from overtaking each other.
type seriesLock struct {
	sync.Mutex
	reloaded time.Time
	// The newest bar, its end, when it counts as complete, and whether it
	// does; the end of the one before. Unix ms.
	newest, end, due, before int64
	over                     bool
}

// Open loads the alerts of the data directory, or the seed's on a first start,
// and begins to look after them.
func Open(cfg Config) (*Manager, error) {
	if err := os.MkdirAll(cfg.DataDir, 0o700); err != nil {
		return nil, fmt.Errorf("alerts mkdir: %w", err)
	}
	m := newManager(cfg)
	if err := m.load(cfg.SeedDir, cfg.SeedFS); err != nil {
		m.cancel()
		return nil, err
	}
	m.rebuild()
	for _, a := range m.alerts {
		m.ticker(a.Symbol) // has the list of exchanges read before the first firing
	}
	m.wg.Add(2 + hookWorkers)
	go m.saver()
	go m.clock()
	for range hookWorkers {
		go m.hookWorker()
	}
	return m, nil
}

func newManager(cfg Config) *Manager {
	m := &Manager{
		dir: cfg.DataDir, mapper: cfg.Mapper, bars: cfg.Bars, ind: cfg.Indicators, watchlist: cfg.Watchlist, ticker: cfg.Ticker,
		maxLog: cfg.MaxLog, now: cfg.Now, cb: cfg.Callbacks, push: cfg.Push, hooks: cfg.Webhooks,
		hookJobs: make(chan hookJob, hookQueue), wake: make(chan struct{}, 1),
		states: map[string]*runState{}, last: map[string]lastPrice{}, timing: map[string]bool{}, pricing: make(chan struct{}, pricesAtOnce), seriesOf: map[provider.Series]*seriesLock{},
	}
	if m.maxLog <= 0 {
		m.maxLog = MaxLogEntries
	}
	if m.ticker == nil {
		m.ticker = func(symbol string) string { return provider.TickerOf(symbol, "") }
	}
	if m.now == nil {
		m.now = time.Now
	}
	m.closes = onTime{}
	if m.ind != nil {
		m.closes = m.ind
	}
	if m.hooks == nil {
		m.hooks = safehttp.New(safehttp.Config{})
	}
	m.ctx, m.cancel = context.WithCancel(context.Background())
	return m
}

// SetCallbacks replaces the callbacks.
func (m *Manager) SetCallbacks(cb Callbacks) {
	m.cbMu.Lock()
	m.cb = cb
	m.cbMu.Unlock()
}

func (m *Manager) callbacks() Callbacks {
	m.cbMu.RLock()
	defer m.cbMu.RUnlock()
	return m.cb
}

func (m *Manager) changed() {
	if fn := m.callbacks().OnChanged; fn != nil {
		fn()
	}
}

// Close stops the work in the background and writes everything to disk.
func (m *Manager) Close() {
	m.cancel()
	m.wg.Wait()
	if err := m.Flush(); err != nil {
		log.Printf("alerts: save: %v", err)
	}
}

// Flush writes what changed to disk.
func (m *Manager) Flush() error {
	m.ioMu.Lock()
	defer m.ioMu.Unlock()
	m.mu.Lock()
	type file struct {
		name string
		data []byte
	}
	var files []file
	add := func(dirty *bool, name string, encode func() ([]byte, error)) {
		if !*dirty {
			return
		}
		data, err := encode()
		if err != nil {
			log.Printf("alerts: encode %s: %v", name, err)
			return
		}
		*dirty = false
		files = append(files, file{name, data})
	}
	// How far judging got goes last: were it on disk without the firing it
	// tells of, that would be lost; the other way round "once" still holds.
	add(&m.dirtyAlerts, alertsName, m.encodeAlerts)
	add(&m.dirtyLog, logName, func() ([]byte, error) { return encode(logFile{Version: fileVersion, Entries: m.log}) })
	add(&m.dirtyStates, stateName, func() ([]byte, error) { return encode(stateFile{Version: fileVersion, States: m.states}) })
	m.mu.Unlock()

	for i, f := range files {
		if err := fsutil.WriteFileAtomic(m.path(f.name), f.data); err != nil {
			m.mu.Lock()
			for _, f := range files[i:] {
				switch f.name {
				case alertsName:
					m.dirtyAlerts = true
				case logName:
					m.dirtyLog = true
				default:
					m.dirtyStates = true
				}
			}
			m.mu.Unlock()
			return fmt.Errorf("write %s: %w", f.name, err)
		}
	}
	return nil
}

func (m *Manager) saveSoon() {
	select {
	case m.wake <- struct{}{}:
	default:
	}
}

func (m *Manager) saver() {
	defer m.wg.Done()
	t := time.NewTicker(saveEvery)
	defer t.Stop()
	for {
		select {
		case <-m.ctx.Done():
			return
		case <-m.wake:
		case <-t.C:
		}
		if err := m.Flush(); err != nil {
			log.Printf("alerts: save: %v", err)
		}
	}
}

// clock does what no price sets off: alerts expire, bars are over, data fails
// to come.
func (m *Manager) clock() {
	defer m.wg.Done()
	t := time.NewTicker(time.Second)
	defer t.Stop()
	for {
		select {
		case <-m.ctx.Done():
			return
		case <-t.C:
			m.tick()
		}
	}
}

// tick gives what to wait for: the series are judged side by side, so that a
// slow script of one does not hold up the others.
func (m *Manager) tick() *sync.WaitGroup {
	var judged sync.WaitGroup
	m.moments(&judged)
	m.SweepExpired()
	now := m.now().UnixMilli()
	var due []provider.Series
	m.mu.Lock()
	for series, g := range m.groups {
		if g.due > 0 && now >= g.due {
			g.due = 0
			due = append(due, series)
		}
	}
	troubles := m.troubles()
	news := troubles != m.told
	m.told = troubles
	m.mu.Unlock()
	for _, series := range due {
		m.wg.Add(1)
		judged.Add(1)
		go func() {
			defer m.wg.Done()
			defer judged.Done()
			m.OnBars(m.ctx, series, 0)
		}()
	}
	if news {
		m.changed()
	}
	return &judged
}

// SweepExpired switches off the alerts whose time is over.
func (m *Manager) SweepExpired() {
	now := m.now().Unix()
	m.mu.Lock()
	n := 0
	for _, a := range m.alerts {
		if a.Enabled && !a.on(now) && !a.due(now) {
			a.Enabled, a.Stopped, a.UpdatedAt = false, StatusExpired, now
			n++
		}
	}
	if n > 0 {
		m.dirtyAlerts = true
		m.rebuild()
	}
	m.mu.Unlock()
	if n > 0 {
		m.saveSoon()
		m.changed()
	}
}

// RequiredFeeds are the quotes and the rows of bars the alerts are judged on:
// the hub keeps them coming when no page is open.
func (m *Manager) RequiredFeeds() (quotes []string, charts []provider.Series) {
	m.mu.Lock()
	defer m.mu.Unlock()
	symbols := map[string]bool{}
	for key := range m.quotes {
		symbols[strings.TrimSuffix(key, allDay)] = true
	}
	for symbol := range symbols {
		quotes = append(quotes, symbol)
	}
	seen := map[provider.Series]bool{}
	add := func(s provider.Series) {
		if !seen[s] {
			seen[s] = true
			charts = append(charts, s)
		}
	}
	for key, list := range m.quotes {
		if strings.HasSuffix(key, allDay) { // another source than the quotes', which stands in for it
			add(list[0].series)
		}
	}
	for s, g := range m.groups {
		add(s)
		for _, j := range g.jobs {
			add(j.series)
		}
	}
	return quotes, charts
}

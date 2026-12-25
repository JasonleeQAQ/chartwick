// Package hub manages browser WebSocket connections and shares upstream
// market data feeds (chart bar streams and watchlist quote watchers) across
// all connected clients, stopping any upstream feed nobody is watching.
package hub

import (
	"context"
	"encoding/json"
	"sync"
	"time"

	"github.com/coder/websocket"

	"chartwick/internal/alerts"
	"chartwick/internal/bars"
	"chartwick/internal/indicators"
	"chartwick/internal/provider"
)

const (
	defaultQuoteFlush           = 500 * time.Millisecond // <= 2/s per symbol
	defaultIndicatorThrottle    = 250 * time.Millisecond
	defaultReconnectBase        = time.Second
	defaultSessionCheckInterval = 60 * time.Second
	defaultMaxConnsPerSession   = 10
	defaultMaxChartFeeds        = 96
	defaultMaxQuoteSymbolsTotal = 300
	defaultMsgRateBurst         = 80 // 16 charts set up at once
	defaultMsgRatePerSec        = 20.0
	maxReconnectDelay           = 30 * time.Second
	clientSendBuffer            = 512
	maxClientQueue              = 16 << 20 // bytes waiting for a slow client
	maxMessageBytes             = 320 << 10
	maxQuoteSymbols             = 200
	maxClientCharts             = 48                  // 16 charts and the symbols compared in them
	maxClientChartIDs           = 2 * maxClientCharts // a new grid may be set up before the old one goes
	maxChartIndicators          = 25
	// Of the indicators of all charts of a connection, as they came: a chart
	// full of them has some 10 KB and 1,000 parts (package jsonparts).
	maxClientText  = 4 << 20
	maxClientParts = 60_000
	maxMsgParts    = 10_000
)

// Config configures the Hub.
type Config struct {
	QuoteFlushInterval   time.Duration
	IndicatorThrottle    time.Duration
	ReconnectBase        time.Duration
	SessionCheckInterval time.Duration
	SessionValidator     func(sessionHash string) bool
	MaxConnsPerSession   int
	MaxChartFeeds        int
	MaxQuoteSymbolsTotal int
	MsgRateBurst         int
	MsgRatePerSec        float64
	Indicators           *indicators.Engine
	Alerts               *alerts.Manager
	// Depth has the order books; nil is none.
	Depth provider.DepthProvider
	// Now is the clock the hours of the markets go by; nil is time.Now.
	Now func() time.Time
}

// Hub coordinates WebSocket clients and shared upstream feeds.
type Hub struct {
	prov                 provider.Provider
	mapper               *provider.Mapper
	bars                 *bars.Store
	ind                  *indicators.Engine
	alerts               *alerts.Manager
	now                  func() time.Time
	quoteFlush           time.Duration
	indThrottle          time.Duration
	reconnectBase        time.Duration
	sessionCheckInterval time.Duration
	sessionValidator     func(sessionHash string) bool
	maxConnsPerSession   int
	maxChartFeeds        int
	maxQuoteSymbolsTotal int
	msgRateBurst         float64
	msgRatePerSec        float64

	ctx    context.Context
	cancel context.CancelFunc

	mu             sync.Mutex
	clients        map[*client]struct{}
	charts         map[provider.Series]*chartFeed
	quoteFeeds     map[string]*quoteFeed        // keyed by provider.Group(sym)
	lastQuotes     map[string]QuoteItem         // latest quote per symbol
	quoteAt        map[string]int64             // when it was traded, Unix ms, where the source says
	heardAt        map[string]int64             // when it came, where the source does not say
	knownAt        map[string]int64             // of when the price in lastQuotes is, a bar's too; 0 is not known
	alertQuotes    map[string]struct{}          // quote symbols pinned by enabled price alerts
	alertCharts    map[provider.Series]struct{} // chart feeds pinned by enabled indicator alerts
	listener       quoteListener                // paper trading
	followed       []string                     // whose prices are noted though no one looks
	depth          provider.DepthProvider
	depths         map[string]*depthFeed // by symbol
	depthRests     map[string]time.Time  // when an exchange that refused may be asked again
	quoteFlushTmr  *time.Timer
	quoteFlushPend bool
}

// New creates a new WebSocket Hub.
func New(prov provider.Provider, mapper *provider.Mapper, barStore *bars.Store, cfg Config) *Hub {
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	flush := cfg.QuoteFlushInterval
	if flush <= 0 {
		flush = defaultQuoteFlush
	}
	reconn := cfg.ReconnectBase
	if reconn <= 0 {
		reconn = defaultReconnectBase
	}
	indThr := cfg.IndicatorThrottle
	if indThr <= 0 {
		indThr = defaultIndicatorThrottle
	}
	sessInt := cfg.SessionCheckInterval
	if sessInt <= 0 {
		sessInt = defaultSessionCheckInterval
	}
	maxConns := cfg.MaxConnsPerSession
	if maxConns <= 0 {
		maxConns = defaultMaxConnsPerSession
	}
	maxCharts := cfg.MaxChartFeeds
	if maxCharts <= 0 {
		maxCharts = defaultMaxChartFeeds
	}
	maxQuotes := cfg.MaxQuoteSymbolsTotal
	if maxQuotes <= 0 {
		maxQuotes = defaultMaxQuoteSymbolsTotal
	}
	burst := cfg.MsgRateBurst
	if burst <= 0 {
		burst = defaultMsgRateBurst
	}
	rate := cfg.MsgRatePerSec
	if rate <= 0 {
		rate = defaultMsgRatePerSec
	}
	ctx, cancel := context.WithCancel(context.Background())
	h := &Hub{
		now:                  cfg.Now,
		prov:                 prov,
		mapper:               mapper,
		bars:                 barStore,
		ind:                  cfg.Indicators,
		alerts:               cfg.Alerts,
		quoteFlush:           flush,
		indThrottle:          indThr,
		reconnectBase:        reconn,
		sessionCheckInterval: sessInt,
		sessionValidator:     cfg.SessionValidator,
		maxConnsPerSession:   maxConns,
		maxChartFeeds:        maxCharts,
		maxQuoteSymbolsTotal: maxQuotes,
		msgRateBurst:         float64(burst),
		msgRatePerSec:        rate,
		ctx:                  ctx,
		cancel:               cancel,
		clients:              map[*client]struct{}{},
		charts:               map[provider.Series]*chartFeed{},
		quoteFeeds:           map[string]*quoteFeed{},
		lastQuotes:           map[string]QuoteItem{},
		quoteAt:              map[string]int64{},
		heardAt:              map[string]int64{},
		knownAt:              map[string]int64{},
		depth:                cfg.Depth,
		depths:               map[string]*depthFeed{},
		depthRests:           map[string]time.Time{},
		alertQuotes:          map[string]struct{}{},
		alertCharts:          map[provider.Series]struct{}{},
	}
	if h.alerts != nil {
		h.alerts.SetCallbacks(alerts.Callbacks{
			OnFired: h.BroadcastAlertFired,
			OnChanged: func() {
				h.SyncAlertFeeds()
				h.BroadcastAlertsChanged()
			},
			OnLog: h.BroadcastAlertLog,
		})
		h.SyncAlertFeeds()
	}
	return h
}

// Close shuts down the hub, stopping all upstream feeds and clients.
func (h *Hub) Close() {
	h.cancel()
	h.mu.Lock()
	if h.quoteFlushTmr != nil {
		h.quoteFlushTmr.Stop()
		h.quoteFlushTmr = nil
		h.quoteFlushPend = false
	}
	for _, cf := range h.charts {
		cf.cancel()
	}
	clear(h.charts)
	for _, qf := range h.quoteFeeds {
		qf.cancel()
	}
	clear(h.quoteFeeds)
	for _, f := range h.depths {
		f.cancel()
	}
	clear(h.depths)
	for c := range h.clients {
		c.shutdown()
	}
	clear(h.clients)
	h.mu.Unlock()
}

// Stats returns counts of active clients, chart feeds, and quote feeds (for diagnostics/tests).
func (h *Hub) Stats() (clients, chartFeeds, quoteFeeds int) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.clients), len(h.charts), len(h.quoteFeeds)
}

// BroadcastJSON marshals v once and enqueues it to every connected client,
// closing one that cannot take it.
func (h *Hub) BroadcastJSON(v any) {
	data, err := json.Marshal(v)
	if err != nil {
		return
	}
	h.mu.Lock()
	for c := range h.clients {
		if !c.enqueue(data) {
			// It would go on showing what is no longer so: a new connection
			// starts from what is.
			go c.kick(websocket.StatusTryAgainLater, "too slow")
		}
	}
	h.mu.Unlock()
}

// BroadcastStateChanged pushes a state_changed event to all connected tabs.
func (h *Hub) BroadcastStateChanged(st any, clientID string) {
	h.BroadcastJSON(map[string]any{
		"type":     "state_changed",
		"state":    st,
		"clientId": clientID,
	})
}

// BroadcastDocChanged tells all tabs that a stored document changed; tabs
// fetch what they show again, except the one that sent clientID.
func (h *Hub) BroadcastDocChanged(kind, id string, rev int64, deleted bool, clientID string) {
	h.BroadcastJSON(map[string]any{
		"type":     "doc_changed",
		"kind":     kind,
		"id":       id,
		"rev":      rev,
		"deleted":  deleted,
		"clientId": clientID,
	})
}

// BroadcastAlertFired pushes a fired alert notification to all connected tabs.
func (h *Hub) BroadcastAlertFired(entry alerts.LogEntry, alert alerts.Alert) {
	h.BroadcastJSON(map[string]any{
		"type":  "alert_fired",
		"event": entry,
		"alert": alert,
	})
}

// BroadcastAlertLog tells all tabs that an entry of the alerts log changed:
// its webhook is done.
func (h *Hub) BroadcastAlertLog(entry alerts.LogEntry) {
	h.BroadcastJSON(map[string]any{
		"type":  "alert_log",
		"event": entry,
	})
}

// BroadcastAlertsChanged notifies connected tabs that the alerts list changed.
func (h *Hub) BroadcastAlertsChanged() {
	h.BroadcastJSON(map[string]any{
		"type": "alerts_changed",
	})
}

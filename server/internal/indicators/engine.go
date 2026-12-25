package indicators

import (
	"container/list"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"candle/pine"

	"chartwick/internal/bars"
	"chartwick/internal/extras"
	"chartwick/internal/provider"
)

const (
	DefaultMaxBars        = bars.MaxLimit
	DefaultCacheEntries   = 512
	DefaultCacheBytes     = 160 << 20
	DefaultRunTimeout     = 3 * time.Second
	DefaultMaxConcurrent  = 4 // the server has two cores and little memory
	DefaultMaxSteps       = 50_000_000
	DefaultMaxArrayElems  = 2_000_000
	maxCompiledCacheItems = 256
	maxCompiledCacheBytes = 32 << 20
	refusedFor            = 30 * time.Second
)

var (
	ErrUnknownIndicator = errors.New("indicator not found")
	ErrSourceTooLarge   = errors.New("script source exceeds maximum allowed size")
	ErrRange            = errors.New("invalid range: from is after to")
	ErrNoScript         = errors.New("either id or source is required")
)

var (
	locNewYork = loadLocation("America/New_York")
	locChicago = loadLocation("America/Chicago")
)

func loadLocation(name string) *time.Location {
	if l, err := time.LoadLocation(name); err == nil {
		return l
	}
	return time.UTC
}

// Config configures the indicator Engine.
type Config struct {
	UpstreamFS      fs.FS
	Extras          *extras.Folder // its scripts are read by NewEngine, nil for none
	MaxBars         int
	MaxCacheEntries int
	MaxCacheBytes   int64 // about what kept runs may take
	RunTimeout      time.Duration
	MaxConcurrent   int
	MaxSteps        int64
	MaxArrayElems   int64
	Now             func() time.Time
	Events          EventSource     // dividends, splits and earnings, nil for none
	Company         StatementSource // what companies filed, nil for none
	Chains          ChainSource     // what the networks of coins were used for, nil for none
	Economy         EconomySource   // monthly figures of a country, nil for none
	// About is what is at hand of a symbol, for syminfo.*; nil for none.
	About  func(symbol string) About
	Derivs DerivSource // of open interest, funding and the like, nil for none
	// Late is how late the source has a series that its bars come from now. It
	// is asked with every run and must not wait for anyone; nil for the delay
	// the symbol's usual source has.
	Late func(symbol, interval string) provider.Lateness
}

// DerivSource has data of exchanges that scripts ask for as symbols, as
// "BTCUSDT.P_OI". Bars open at whole steps of size, both in milliseconds.
type DerivSource interface {
	// Has is whether symbol is one of this source's.
	Has(symbol string) bool
	Bars(ctx context.Context, symbol string, size, from, to int64) ([]provider.Bar, error)
}

// Engine compiles, executes, and caches Pine indicators.
type Engine struct {
	bars    *bars.Store
	mapper  *provider.Mapper
	scripts *ScriptStore
	events  EventSource
	company StatementSource
	chains  ChainSource
	economy EconomySource
	about   func(symbol string) About
	derivs  DerivSource
	settler *settler
	catalog func() catalog // read when it is first needed, see Prepare
	extras  []*extraScript

	names      map[string]string // as they are in the file, see readNames
	otherNames func() map[string]string

	maxBars       int
	maxCache      int
	maxCacheBytes int64
	runTimeout    time.Duration
	maxSteps      int64
	maxArrayElems int64
	now           func() time.Time
	places        places
	testing       atomic.Int32 // strategy jobs that run now

	compMu   sync.Mutex
	compiled map[string]compiled
	compSize int64    // of what is in compiled
	checked  struct { // the text checked last
		key string
		compiled
	}

	cacheMu   sync.Mutex
	entries   map[runCacheKey]*runCacheEntry
	lru       *list.List
	usedBytes int64
	refused   map[runCacheKey]time.Time // those that took too much memory
	memory    *guard

	rev atomic.Int64 // the last RunResult.Rev given
}

// NewEngine creates an indicator Engine backed by barStore, mapper, and scripts.
func NewEngine(barStore *bars.Store, mapper *provider.Mapper, scripts *ScriptStore, cfg Config) *Engine {
	if cfg.MaxBars <= 0 {
		cfg.MaxBars = DefaultMaxBars
	}
	if cfg.MaxCacheEntries <= 0 {
		cfg.MaxCacheEntries = DefaultCacheEntries
	}
	if cfg.MaxCacheBytes <= 0 {
		cfg.MaxCacheBytes = DefaultCacheBytes
	}
	if cfg.RunTimeout <= 0 {
		cfg.RunTimeout = DefaultRunTimeout
	}
	if cfg.MaxConcurrent <= 0 {
		cfg.MaxConcurrent = DefaultMaxConcurrent
	}
	if cfg.MaxSteps <= 0 {
		cfg.MaxSteps = DefaultMaxSteps
	}
	if cfg.MaxArrayElems <= 0 {
		cfg.MaxArrayElems = DefaultMaxArrayElems
	}
	nowFn := cfg.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	e := &Engine{
		bars:    barStore,
		mapper:  mapper,
		scripts: scripts,
		catalog: sync.OnceValue(func() catalog {
			return loadCatalog(cfg.UpstreamFS, engineHas(cfg))
		}),
		extras:        readExtraScripts(cfg.Extras),
		names:         readNames(cfg.Extras),
		maxBars:       cfg.MaxBars,
		maxCache:      cfg.MaxCacheEntries,
		maxCacheBytes: cfg.MaxCacheBytes,
		runTimeout:    cfg.RunTimeout,
		maxSteps:      cfg.MaxSteps,
		maxArrayElems: cfg.MaxArrayElems,
		now:           nowFn,
		places:        newPlaces(cfg.MaxConcurrent),
		compiled:      map[string]compiled{},
		events:        cfg.Events,
		company:       cfg.Company,
		chains:        cfg.Chains,
		economy:       cfg.Economy,
		about:         cfg.About,
		settler:       newSettler(cfg.Late),
		derivs:        cfg.Derivs,
		entries:       map[runCacheKey]*runCacheEntry{},
		lru:           list.New(),
		refused:       map[runCacheKey]time.Time{},
	}
	e.otherNames = sync.OnceValue(func() map[string]string { return e.usable(e.names, cfg.Extras) })
	e.memory = newGuard(e.letGo)
	// From the clock, so that a restart does not give a page's number to
	// another result.
	e.rev.Store(time.Now().UnixMicro())
	return e
}

// Prepare reads the catalog, half a second's work, for whoever asks first, and
// compiles the listed scripts of the extras, so that the log names those that
// do not compile. A start does not wait for it.
func (e *Engine) Prepare() {
	e.catalog()
	for _, x := range e.extras {
		if !x.unlisted {
			x.ready(e.scripts)
		}
	}
	e.otherNames()
}

// Scripts returns the user ScriptStore managed by the engine.
func (e *Engine) Scripts() *ScriptStore { return e.scripts }

// ListIndicators returns all indicators: built in, of OpenBar's, of the extras,
// and the user's.
func (e *Engine) ListIndicators(query string) []IndicatorInfo {
	list := e.catalog().list
	out := make([]IndicatorInfo, 0, len(list)+16)
	for _, entry := range list {
		if MatchQuery(entry.info, query) {
			out = append(out, entry.info)
		}
	}
	for _, x := range e.extras {
		if x.unlisted {
			continue
		}
		if info := x.ready(e.scripts).info; MatchQuery(info, query) {
			out = append(out, info)
		}
	}
	if e.scripts != nil {
		for _, info := range e.scripts.IndicatorInfos() {
			if MatchQuery(info, query) {
				out = append(out, info)
			}
		}
	}
	return out
}

// named is the script of the catalog or of the extras with this id, or nil.
// Those of the extras and of the user need not wait for the others.
func (e *Engine) named(id string) *catalogEntry {
	if id == "" || strings.HasPrefix(id, "user:") {
		return nil
	}
	if strings.HasPrefix(id, extraPrefix) {
		if x := e.extra(id); x != nil {
			return x.ready(e.scripts)
		}
		return nil
	}
	return e.catalog().byID[id]
}

// GetSource returns the name and Pine source for any indicator ID (builtin, upstream, extra, or user).
func (e *Engine) GetSource(id string) (name, source string, ok bool) {
	if entry := e.entry(id); entry != nil {
		return entry.info.Name, entry.source, true
	}
	if e.scripts != nil {
		if us, found := e.scripts.Get(id); found {
			return us.Name, us.Source, true
		}
	}
	return "", "", false
}

func (e *Engine) resolveScript(req RunRequest) (script *pine.Script, hash, id, title, short string, serr *ScriptError, err error) {
	if strings.TrimSpace(req.Source) != "" {
		sc, h, ce := e.Compile(req.Source)
		if ce != nil {
			return nil, "", req.ID, "", "", ce, nil
		}
		t := sc.Title
		if t == "" {
			t = "Custom Script"
		}
		sh := sc.Short
		if sh == "" {
			sh = t
		}
		return sc, h, req.ID, t, sh, nil, nil
	}

	reqID := strings.TrimSpace(req.ID)
	if reqID == "" {
		return nil, "", "", "", "", nil, ErrNoScript
	}

	if entry := e.entry(reqID); entry != nil {
		sc, h, ce := e.Compile(entry.source)
		return sc, h, entry.info.ID, entry.info.Name, entry.info.Short, ce, nil
	}
	if e.scripts != nil {
		if us, ok := e.scripts.Get(reqID); ok {
			sc, h, ce := e.Compile(us.Source)
			if ce != nil {
				return nil, "", us.ID, us.Name, us.Name, ce, nil
			}
			sh := sc.Short
			if sh == "" {
				sh = us.Name
			}
			return sc, h, us.ID, us.Name, sh, nil, nil
		}
	}
	return nil, "", "", "", "", nil, fmt.Errorf("%w: %s", ErrUnknownIndicator, reqID)
}

func sha256Hex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:16])
}

package paper

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"runtime/debug"
	"slices"
	"strings"
	"sync"
	"time"

	"chartwick/internal/provider"
)

// Config is what the engine gets its knowledge of the markets from.
type Config struct {
	DataDir string
	Now     func() time.Time // nil for the real clock
	// Normalize gives a symbol its proper name.
	Normalize func(string) (string, bool)
	Info      func(ctx context.Context, sym string) (provider.Info, error)
	// Bars are the closed and open bars of tf from a time on, or with from 0
	// the newest. extended asks for the hours around the regular ones too.
	Bars func(ctx context.Context, sym, tf string, extended bool, from int64, limit int) ([]Bar, error)
	// Splits are those of a stock, asked for not before a time (zero for
	// whatever is known), oldest first. nil for none ever.
	Splits func(ctx context.Context, sym string, after time.Time) []Split
	// Dividends are those of a stock; false while no source tells of any.
	Dividends func(ctx context.Context, sym string) ([]Dividend, bool)
	Every     time.Duration // between looks at the one-minute bars; 0 for a minute
}

// Message tells the browsers of a change. Without Account it is gone.
type Message struct {
	Type    string          `json:"type"`
	ID      string          `json:"id"`
	Account json.RawMessage `json:"account,omitempty"`
	Events  []Event         `json:"events,omitempty"`
}

type outgoing struct {
	id     string
	events []Event
}

// Manager keeps the accounts, feeds them prices and writes them to disk.
type Manager struct {
	cfg    Config
	ctx    context.Context
	stop   context.CancelFunc
	files  sync.Mutex // the backups
	pollMu sync.Mutex
	pinMu  sync.Mutex

	mu         sync.Mutex
	cond       *sync.Cond
	accounts   []*Account
	quotes     map[string]Mark
	hours      map[string]Schedule
	rates      map[string]rate
	pulses     map[string]pulse
	jumps      map[string]*jump
	told       map[string][]Split // what the source of the events said last
	pin        func([]string)
	pinned     []string
	notify     func(Message)
	gen, saved int64
	saveErr    error
	marksMoved bool
	later      bool // a save is due soon
	encoded    map[string]encoded
	outbox     []outgoing
	wake       chan struct{}
	saverDone  chan struct{}
	pollDone   chan struct{}
}

// Open reads the accounts; the first time it makes one.
func Open(cfg Config) (*Manager, error) {
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	if cfg.Every <= 0 {
		cfg.Every = time.Minute
	}
	m := &Manager{cfg: cfg, quotes: map[string]Mark{}, hours: map[string]Schedule{}, rates: map[string]rate{}, pulses: map[string]pulse{}, jumps: map[string]*jump{}, told: map[string][]Split{},
		encoded: map[string]encoded{}, wake: make(chan struct{}, 1), saverDone: make(chan struct{}), pollDone: make(chan struct{})}
	m.cond = sync.NewCond(&m.mu)
	m.ctx, m.stop = context.WithCancel(context.Background())
	if err := m.load(); err != nil {
		return nil, err
	}
	if len(m.accounts) == 0 {
		m.accounts = append(m.accounts, newAccount(newAccountID(), "", KindPaper, "USD", 100_000, DefaultSettings(), m.now()))
	}
	go m.saver()
	go m.poller()
	return m, nil
}

// Connect says where the feed of quotes is told what is needed, and where
// messages go.
func (m *Manager) Connect(pin func([]string), notify func(Message)) {
	m.mu.Lock()
	m.pin, m.notify = pin, notify
	m.mu.Unlock()
	m.syncPins()
}

// Close stops the engine and writes what is not written yet.
func (m *Manager) Close() {
	m.stop()
	<-m.pollDone
	<-m.saverDone
}

func (m *Manager) now() int64 { return m.cfg.Now().Unix() }

func newAccountID() string {
	var b [6]byte
	_, _ = rand.Read(b[:])
	return "a" + hex.EncodeToString(b[:])
}

func (m *Manager) find(id string) *Account {
	if i := slices.IndexFunc(m.accounts, func(a *Account) bool { return a.ID == id }); i >= 0 {
		return m.accounts[i]
	}
	return nil
}

// commitLocked ends a change of a: it waits until it is on disk and gives the
// account as it is. It unlocks mu.
func (m *Manager) commitLocked(a *Account, events []Event) (json.RawMessage, error) {
	a.Rev++
	m.gen++
	mine := m.gen
	m.outbox = append(m.outbox, outgoing{a.ID, events})
	raw, _ := m.viewLocked(a.ID)
	m.poke()
	for m.saved < mine {
		if m.ctx.Err() != nil {
			m.mu.Unlock()
			return raw, context.Canceled
		}
		m.cond.Wait()
	}
	err := m.saveErr
	m.mu.Unlock()
	m.syncPins()
	if err != nil {
		return nil, fmt.Errorf("save: %w", err)
	}
	return raw, nil
}

// try makes a fault of the engine an error. It runs with mu held, and quotes
// and alerts wait for that lock; in the feeds' goroutines it would end the server.
func try(fn func() error) (err error) {
	defer func() {
		if r := recover(); r != nil {
			log.Printf("paper trading: panic: %v\n%s", r, debug.Stack())
			err = errors.New("internal error")
		}
	}()
	return fn()
}

// do runs one change of an account at the present time.
func (m *Manager) do(id string, fn func(*step) error) (json.RawMessage, []Event, error) {
	m.mu.Lock()
	a := m.find(id)
	if a == nil {
		m.mu.Unlock()
		return nil, nil, ErrNotFound
	}
	s := &step{a: a, now: m.now(), source: SourceQuote}
	if a.Kind == KindReplay {
		s.now, s.source = a.Clock, SourceReplay
	}
	if err := try(func() error { return fn(s) }); err != nil {
		m.mu.Unlock()
		return nil, nil, err
	}
	if !s.dirty {
		raw, _ := m.viewLocked(id)
		m.mu.Unlock()
		return raw, nil, nil
	}
	raw, err := m.commitLocked(a, s.events)
	return raw, s.events, err
}

// Figures are what the account comes to at the last prices.
type Figures struct {
	Equity      float64            `json:"equity"`
	Unrealized  float64            `json:"unrealized"`
	Used        float64            `json:"used"`
	Available   float64            `json:"available"`
	OrderMargin float64            `json:"orderMargin"`
	Liquidation map[string]float64 `json:"liquidation"`
}

// viewLocked is the account without its long lists.
func (m *Manager) viewLocked(id string) (json.RawMessage, bool) {
	a := m.find(id)
	if a == nil {
		return nil, false
	}
	c := *a
	c.Lists = Lists{}
	if c.Orders == nil {
		c.Orders = []*Order{}
	}
	f := Figures{OrderMargin: a.orderMargin(), Liquidation: map[string]float64{}}
	f.Equity, f.Used = a.totals()
	f.Unrealized, f.Available = f.Equity-a.Balance, max(f.Equity-f.Used, 0)
	for sym := range a.Positions {
		f.Liquidation[sym] = a.liquidation(sym)
	}
	raw, err := json.Marshal(struct {
		Account
		Figures Figures `json:"figures"`
		Closed  int     `json:"closed"` // orders in the history
	}{c, f, len(a.History)})
	return raw, err == nil
}

// Accounts are all accounts without their lists.
func (m *Manager) Accounts() []json.RawMessage {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := []json.RawMessage{}
	for _, a := range m.accounts {
		if raw, ok := m.viewLocked(a.ID); ok {
			out = append(out, raw)
		}
	}
	return out
}

func (m *Manager) Get(id string) (json.RawMessage, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.viewLocked(id)
}

// History is an account's long lists with the statistics.
func (m *Manager) History(id string) (json.RawMessage, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	a := m.find(id)
	if a == nil {
		return nil, ErrNotFound
	}
	return json.Marshal(struct {
		ID  string `json:"id"`
		Rev int64  `json:"rev"`
		Lists
		Report Report `json:"report"`
	}{a.ID, a.Rev, a.Lists, a.report()})
}

// AccountInput makes or changes an account; nil leaves a thing as it is.
type AccountInput struct {
	Name     *string   `json:"name"`
	Kind     string    `json:"kind"` // of a new one
	Currency *string   `json:"currency"`
	Start    *float64  `json:"start"`
	Settings *Settings `json:"settings"`
}

func (in *AccountInput) check() error {
	if in.Name != nil {
		n := strings.TrimSpace(*in.Name)
		if len([]rune(n)) > maxName {
			return invalid("the name is too long")
		}
		in.Name = &n
	}
	if in.Currency != nil && !slices.Contains(Currencies, *in.Currency) {
		return invalid("unknown currency")
	}
	if in.Start != nil && (!(*in.Start >= 1) || *in.Start > 1e12) {
		return invalid("the start balance must be 1 to 1e12")
	}
	if s := in.Settings; s != nil {
		if len(s.Leverage) > 10 {
			return invalid("too many classes")
		}
		for class, l := range s.Leverage {
			if _, ok := DefaultSettings().Leverage[class]; !ok || !(l >= 1) || l > 500 {
				return invalid("leverage must be 1 to 500")
			}
		}
		if s.Commission.Type == "" {
			s.Commission.Type = "percent"
		}
		if !slices.Contains([]string{"order", "unit", "percent"}, s.Commission.Type) || !(s.Commission.Value >= 0) || s.Commission.Value > 1e6 ||
			s.Commission.Type == "percent" && s.Commission.Value > 10 {
			return invalid("invalid commission")
		}
		if !(s.Slippage >= 0) || s.Slippage > 1000 {
			return invalid("slippage must be 0 to 1000 ticks")
		}
		if !(s.DividendTax >= 0) || s.DividendTax > 100 {
			return invalid("the tax on dividends must be 0 to 100 %%")
		}
		if g := s.Goal; g != nil && (!(g.Profit > 0) || g.Profit > 1000 || !(g.Loss > 0) || g.Loss > 100) {
			return invalid("invalid goal")
		}
	}
	return nil
}

func (in *AccountInput) settings(old Settings) Settings {
	if in.Settings == nil {
		return old
	}
	s := *in.Settings
	lev := map[string]float64{}
	for class, l := range old.Leverage {
		lev[class] = l
	}
	for class, l := range s.Leverage {
		lev[class] = l
	}
	s.Leverage = lev
	return s
}

func (m *Manager) Create(in AccountInput) (json.RawMessage, error) {
	if err := in.check(); err != nil {
		return nil, err
	}
	if in.Kind == "" {
		in.Kind = KindPaper
	}
	if in.Kind != KindPaper && in.Kind != KindReplay {
		return nil, invalid("unknown kind")
	}
	name, currency, start := "", "USD", 100_000.0
	if in.Name != nil {
		name = *in.Name
	}
	if in.Currency != nil {
		currency = *in.Currency
	}
	if in.Start != nil {
		start = *in.Start
	}
	m.mu.Lock()
	if len(m.accounts) >= MaxAccounts {
		m.mu.Unlock()
		return nil, ErrLimit
	}
	a := newAccount(newAccountID(), name, in.Kind, currency, start, in.settings(DefaultSettings()), m.now())
	m.accounts = append(m.accounts, a)
	return m.commitLocked(a, nil)
}

// Update changes the name and the settings; the balance and the currency
// need a Reset.
func (m *Manager) Update(id string, in AccountInput) (json.RawMessage, error) {
	if in.Currency != nil || in.Start != nil {
		return nil, invalid("a new balance or currency needs a reset")
	}
	if err := in.check(); err != nil {
		return nil, err
	}
	raw, _, err := m.do(id, func(s *step) error {
		if in.Name != nil {
			s.a.Name = *in.Name
		}
		if in.Settings != nil {
			s.a.Settings = in.settings(s.a.Settings)
			s.journal("settings", nil)
		}
		s.dirty = true
		return nil
	})
	return raw, err
}

// Reset starts an account over, keeping a copy of what it was.
func (m *Manager) Reset(id string, in AccountInput) (json.RawMessage, error) {
	if err := in.check(); err != nil {
		return nil, err
	}
	m.files.Lock()
	defer m.files.Unlock()
	raw, _, err := m.do(id, func(s *step) error {
		a := s.a
		if a.Kind == KindPaper && len(a.Fills) > 0 {
			if err := m.backup(a); err != nil {
				return err
			}
		}
		currency, start := a.Currency, a.Start
		if in.Currency != nil {
			currency = *in.Currency
		}
		if in.Start != nil {
			start = *in.Start
		}
		if in.Name != nil {
			a.Name = *in.Name
		}
		a.Settings = in.settings(a.Settings)
		a.clear(currency, start, m.now())
		s.dirty = true
		return nil
	})
	return raw, err
}

func (m *Manager) Delete(id string) error {
	m.files.Lock()
	defer m.files.Unlock()
	m.mu.Lock()
	a := m.find(id)
	if a == nil {
		m.mu.Unlock()
		return ErrNotFound
	}
	if a.Kind == KindPaper {
		n := 0
		for _, x := range m.accounts {
			if x.Kind == KindPaper {
				n++
			}
		}
		if n == 1 {
			m.mu.Unlock()
			return invalid("the last account stays")
		}
		if len(a.Fills) > 0 {
			if err := m.backup(a); err != nil {
				m.mu.Unlock()
				return err
			}
		}
	}
	m.accounts = slices.DeleteFunc(m.accounts, func(x *Account) bool { return x == a })
	_, err := m.commitLocked(a, nil)
	return err
}

// --- Orders --------------------------------------------------------------------

package markets

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"candle/market"

	"chartwick/internal/fsutil"
)

const (
	coinPages = 4 // of 250
	coinsAge  = 10 * time.Minute
	coinPause = 20 * time.Second // CoinGecko: five requests a minute without a key
	coinsFile = "coins.json"
	coinsRows = 250
	coinsMost = 1 << 20 // of an answer: 250 coins are some 250 KB
)

// Coin is a crypto currency as the source has it. A number it leaves out is 0,
// but a change nil: that one can be 0.
type Coin struct {
	ID        string   `json:"id"`
	Code      string   `json:"symbol"` // "btc"
	Name      string   `json:"name"`
	Price     float64  `json:"current_price"`
	Cap       float64  `json:"market_cap"`
	Rank      int      `json:"market_cap_rank"`
	Diluted   float64  `json:"fully_diluted_valuation"`
	Volume    float64  `json:"total_volume"` // dollars in 24 hours
	High      float64  `json:"high_24h"`
	Low       float64  `json:"low_24h"`
	Supply    float64  `json:"circulating_supply"`
	MaxSupply float64  `json:"max_supply"`
	Top       float64  `json:"ath"`
	Hour      *float64 `json:"price_change_percentage_1h_in_currency"`
	Day       *float64 `json:"price_change_percentage_24h_in_currency"`
	Week      *float64 `json:"price_change_percentage_7d_in_currency"`
	Month     *float64 `json:"price_change_percentage_30d_in_currency"`
	Year      *float64 `json:"price_change_percentage_1y_in_currency"`
	Updated   string   `json:"last_updated"`
}

// CoinSource is where the coins come from.
type CoinSource interface {
	// Coins are the 250 of a page, from 1, the largest first.
	Coins(ctx context.Context, page int) ([]Coin, error)
}

func (w *Web) Coins(ctx context.Context, page int) ([]Coin, error) {
	out, err := w.coinPage(ctx, "&page="+strconv.Itoa(page)+"&price_change_percentage=1h,24h,7d,30d,1y")
	if err == nil && len(out) == 0 && page == 1 {
		return nil, errors.New("coingecko: no coins")
	}
	return out, err
}

func (w *Web) coinPage(ctx context.Context, more string) ([]Coin, error) {
	u := w.coins + "/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250" + more
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", userAgent)
	resp, err := w.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, errors.New("coingecko: " + resp.Status)
	}
	out, err := readCoins(io.LimitReader(resp.Body, coinsMost))
	if err != nil {
		return nil, fmt.Errorf("coingecko: %w", err)
	}
	return out, nil
}

// readCoins reads a page one by one, coinsRows at most: all at once, three
// bytes of an answer would be hundreds in memory.
func readCoins(r io.Reader) ([]Coin, error) {
	dec := json.NewDecoder(r)
	if t, err := dec.Token(); err != nil || t != json.Delim('[') {
		return nil, cmp.Or(err, errors.New("not a list of coins"))
	}
	var out []Coin
	for dec.More() {
		if len(out) == coinsRows {
			return nil, fmt.Errorf("more than %d coins on a page", coinsRows)
		}
		var c Coin
		if err := dec.Decode(&c); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	_, err := dec.Token()
	return out, err
}

// CoinNumbers are the columns only coins have.
type CoinNumbers struct {
	Code      string   `json:"code"` // "BTC"; the symbol is that of a chart, or "COIN:<id>" where there is none
	Rank      *float64 `json:"rank,omitempty"`
	Hour      *float64 `json:"pct1h,omitempty"`
	Four      *float64 `json:"pct4h,omitempty"` // of the largest, on Binance
	Week      *float64 `json:"pct7d,omitempty"`
	Month     *float64 `json:"pct30d,omitempty"`
	Year      *float64 `json:"pct1y,omitempty"`
	Diluted   *float64 `json:"diluted,omitempty"`
	Supply    *float64 `json:"supply,omitempty"`
	MaxSupply *float64 `json:"maxSupply,omitempty"`
	Top       *float64 `json:"top,omitempty"`
	FromTop   *float64 `json:"fromTop,omitempty"`
	Age       *float64 `json:"age,omitempty"` // days since it is traded
}

func init() {
	for id, of := range map[string]func(*CoinNumbers) *float64{
		"rank": func(c *CoinNumbers) *float64 { return c.Rank }, "pct1h": func(c *CoinNumbers) *float64 { return c.Hour },
		"pct4h": func(c *CoinNumbers) *float64 { return c.Four },
		"pct7d": func(c *CoinNumbers) *float64 { return c.Week }, "pct30d": func(c *CoinNumbers) *float64 { return c.Month },
		"pct1y": func(c *CoinNumbers) *float64 { return c.Year }, "diluted": func(c *CoinNumbers) *float64 { return c.Diluted },
		"supply": func(c *CoinNumbers) *float64 { return c.Supply }, "maxSupply": func(c *CoinNumbers) *float64 { return c.MaxSupply },
		"top": func(c *CoinNumbers) *float64 { return c.Top }, "fromTop": func(c *CoinNumbers) *float64 { return c.FromTop },
		"age": func(c *CoinNumbers) *float64 { return c.Age },
	} {
		numbers[id] = func(r *Row) *float64 {
			if r.CoinNumbers == nil {
				return nil
			}
			return of(r.CoinNumbers)
		}
	}
}

// CoinConfig configures a CoinTable.
type CoinConfig struct {
	Source CoinSource
	Hours  CoinHours // nil for none
	Dir    string
	Now    func() time.Time // nil for the real clock
	// Pairs are the pairs of coins a chart can show.
	Pairs func() []market.Ticker
	Pause time.Duration // between two requests, below 0 for none
}

// CoinTable has the thousand largest coins, read while someone looks.
type CoinTable struct {
	src   CoinSource
	four  CoinHours
	dir   string
	now   func() time.Time
	pairs func() []market.Ticker
	pause time.Duration

	ctx  context.Context
	stop context.CancelFunc
	wg   sync.WaitGroup

	mu   sync.Mutex
	kept keptCoins
	step chan struct{} // closed when something was read or a run ended
	busy bool
}

type keptCoins struct {
	Coins []Coin `json:"coins"`
	At    int64  `json:"at"`   // Unix ms, when a round that ended began
	Down  Outage `json:"down"` // since the last refusal
	keptNotes
	keptHours
}

// OpenCoins reads what is kept in the directory.
func OpenCoins(c CoinConfig) *CoinTable {
	if c.Now == nil {
		c.Now = time.Now
	}
	if c.Pairs == nil {
		c.Pairs = func() []market.Ticker { return nil }
	}
	if c.Pause == 0 {
		c.Pause = coinPause
	}
	ctx, stop := context.WithCancel(context.Background())
	t := &CoinTable{src: c.Source, four: c.Hours, dir: c.Dir, now: c.Now, pairs: c.Pairs, pause: max(c.Pause, 0), ctx: ctx, stop: stop, step: make(chan struct{})}
	if err := readJSON(filepath.Join(c.Dir, coinsFile), &t.kept); err != nil {
		log.Printf("warn read %s err=%v: begins anew", coinsFile, err)
		t.kept = keptCoins{}
	}
	return t
}

func (t *CoinTable) Close() {
	t.stop()
	t.wg.Wait()
}

func (t *CoinTable) told() {
	close(t.step)
	t.step = make(chan struct{})
}

// look starts a round when the table is old.
func (t *CoinTable) look() {
	t.mu.Lock()
	defer t.mu.Unlock()
	now := t.now().UnixMilli()
	if t.busy || now-t.kept.At < coinsAge.Milliseconds() || now < t.kept.Down.Until || t.ctx.Err() != nil {
		return
	}
	t.busy = true
	t.wg.Go(func() {
		err := t.refresh(now)
		if err == nil {
			err = t.hours()
		}
		if err == nil {
			err = t.note(now)
		}
		t.mu.Lock()
		t.busy = false
		if err != nil && t.ctx.Err() == nil {
			wait := restAfter(t.kept.Down.Times)
			t.kept.Down = Outage{Until: t.now().Add(wait).UnixMilli(), Times: t.kept.Down.Times + 1}
			log.Printf("markets coins err=%v next=%s", err, wait)
		}
		data, _ := json.Marshal(t.kept)
		t.told()
		t.mu.Unlock()
		if err := fsutil.WriteFileAtomic(filepath.Join(t.dir, coinsFile), data); err != nil {
			log.Printf("warn write %s err=%v", coinsFile, err)
		}
	})
}

// refresh reads all pages. Those read before a refusal are not kept: ranks
// and prices of two rounds in one table would have coins twice or not at all.
// The first time they are shown as they come.
func (t *CoinTable) refresh(began int64) error {
	var all []Coin
	seen := map[string]bool{}
	for page := 1; page <= coinPages; page++ {
		if page > 1 {
			select {
			case <-t.ctx.Done():
				return t.ctx.Err()
			case <-time.After(t.pause):
			}
		}
		ctx, cancel := context.WithTimeout(t.ctx, 30*time.Second)
		got, err := t.src.Coins(ctx, page)
		cancel()
		if err != nil {
			return err
		}
		for _, c := range got {
			if !seen[c.ID] && c.ID != "" { // one changed places between two pages
				seen[c.ID] = true
				all = append(all, c)
			}
		}
		t.mu.Lock()
		if t.kept.At == 0 {
			t.kept.Coins = slices.Clone(all)
			t.told()
		}
		t.mu.Unlock()
		if len(got) == 0 {
			break
		}
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	t.kept.Coins, t.kept.At, t.kept.Down = all, began, Outage{}
	return nil
}

// quotes in which a pair is worth its price in dollars.
var dollars = []string{"USDT", "USDC", "FDUSD", "USD"}

// pairsOf finds for each coin the pair in dollars that is traded most. The
// code alone is not enough, several coins share one: the price has to fit.
func pairsOf(coins []Coin, pairs []market.Ticker) map[string]string {
	by := map[string][]market.Ticker{}
	for _, p := range pairs {
		code := market.Code(p.Symbol)
		if market.IsPerp(p.Symbol) || !(p.Last > 0) {
			continue
		}
		for _, d := range dollars {
			if base, ok := strings.CutSuffix(code, d); ok && base != "" {
				by[base] = append(by[base], p)
				break
			}
		}
	}
	out := map[string]string{}
	taken := map[string]bool{}
	for _, c := range coins {
		best := market.Ticker{}
		for _, p := range by[strings.ToUpper(c.Code)] {
			if off(p.Last, c.Price) < 1.4 && p.QuoteVolume >= best.QuoteVolume && !taken[p.Symbol] {
				best = p
			}
		}
		if best.Symbol != "" {
			out[c.ID], taken[best.Symbol] = best.Symbol, true
		}
	}
	return out
}

// coinKind is "stable" for what is priced as a dollar, else "coin".
func coinKind(c Coin) string {
	if math.Abs(c.Price-1) < 0.03 && small(c.Month, 2.5) && small(c.Year, 6) {
		return "stable"
	}
	return "coin"
}

func small(v *float64, most float64) bool { return v == nil || math.Abs(*v) < most }

func change(v *float64) *float64 {
	if v == nil {
		return nil
	}
	return known(round2(*v))
}

func round2(v float64) float64 { return math.Round(v*100) / 100 }

func coinRow(c Coin, symbol string) Row {
	code := strings.ToUpper(c.Code)
	if symbol == "" {
		symbol = "COIN:" + c.ID
	}
	r := Row{
		Symbol: symbol, Name: c.Name, Sector: coinKind(c), Price: num(c.Price), Pct: change(c.Day), High: num(c.High), Low: num(c.Low),
		Turnover: num(c.Volume), Cap: num(c.Cap),
		CoinNumbers: &CoinNumbers{
			Code: code, Rank: num(float64(c.Rank)), Hour: change(c.Hour), Week: change(c.Week), Month: change(c.Month), Year: change(c.Year),
			Diluted: num(c.Diluted), Supply: num(c.Supply), MaxSupply: num(c.MaxSupply), Top: num(c.Top), FromTop: percent(c.Price, c.Top),
		},
	}
	if c.Low > 0 && c.High >= c.Low {
		r.Range = num(round2((c.High - c.Low) / c.Low * 100))
	}
	if at, err := time.Parse(time.RFC3339, c.Updated); err == nil {
		r.At = at.Unix()
	}
	return r
}

// List answers q from the table, as Store.Stocks does.
func (t *CoinTable) List(ctx context.Context, q Query) Reply {
	t.look()
	t.mu.Lock()
	if len(t.kept.Coins) == 0 && t.busy {
		step := t.step
		t.mu.Unlock()
		select {
		case <-step:
		case <-ctx.Done():
		case <-time.After(firstWait):
		}
		t.mu.Lock()
	}
	coins, notes, four, now := t.kept.Coins, t.kept.keptNotes, t.kept.Four, t.now().UnixMilli()
	out := Reply{State: "ok", Count: len(coins), AsOf: t.kept.At / 1000, Sources: []string{"CoinGecko"}, Stale: now-t.kept.At >= (coinsAge + staleAge).Milliseconds()}
	switch {
	case now < t.kept.Down.Until:
		out.State, out.Next = "unavailable", t.kept.Down.Until/1000
	case t.kept.At == 0:
		out.State = "reading"
	}
	t.mu.Unlock()

	symbols := pairsOf(coins, t.pairs())
	if len(notes.Since) > 0 {
		out.Sources = append(out.Sources, "CoinPaprika")
	}
	if len(four) > 0 {
		out.Sources = append(out.Sources, "Binance")
	}
	defis := map[string]bool{}
	for _, id := range notes.DeFi {
		defis[id] = true
	}
	rows := make([]Row, 0, len(coins))
	for _, c := range coins {
		r := coinRow(c, symbols[c.ID])
		notes.notesOn(&r, c.ID, defis, t.now())
		if pct, ok := four[c.ID]; ok {
			r.Four = &pct
		}
		rows = append(rows, r)
	}
	return q.answer(out, rows)
}

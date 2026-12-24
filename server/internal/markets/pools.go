package markets

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"chartwick/internal/fsutil"
)

const (
	poolsAge  = 10 * time.Minute
	poolPause = 12 * time.Second // GeckoTerminal: about ten requests a minute, of which this takes half
	poolsFile = "pools.json"
	poolsMost = 1 << 20 // of an answer: 20 pools are some 45 KB
	poolRows  = 100
	poolText  = 200 // bytes of a name; a longer address is none, and half of one would be another's
)

// PoolNetworks are the chains whose pools are read, by GeckoTerminal's names.
var PoolNetworks = []string{"eth", "solana", "bsc", "base", "arbitrum", "polygon_pos", "sui-network", "ton"}

const poolPages = 2 // of 20, of each network and of what is sought most on all

// Pool is where two coins are exchanged on a chain. A number the source leaves
// out is 0, but a change nil.
type Pool struct {
	Network   string   `json:"network"`
	Address   string   `json:"address"`
	Name      string   `json:"name"` // "WETH / USDC 0.05%"
	Dex       string   `json:"dex"`
	Price     float64  `json:"price"` // of the first coin, in dollars
	Volume    float64  `json:"volume"`
	Liquidity float64  `json:"liquidity"`
	Diluted   float64  `json:"fdv"`
	Cap       float64  `json:"cap"`
	Hour      *float64 `json:"h1"`
	Six       *float64 `json:"h6"`
	Day       *float64 `json:"h24"`
	Buys      float64  `json:"buys"`
	Sells     float64  `json:"sells"`
	Buyers    float64  `json:"buyers"`
	Sellers   float64  `json:"sellers"`
	Created   int64    `json:"created"` // Unix seconds
}

// short is the beginning of a name that anybody may have chosen.
func short(s string) string {
	if len(s) <= poolText {
		return s
	}
	return strings.ToValidUTF8(s[:poolText], "")
}

// PoolSource is where the pools come from.
type PoolSource interface {
	// Pools are 20 of a page, from 1: those of a network traded most, or with
	// "" those of all networks that are sought most.
	Pools(ctx context.Context, network string, page int) ([]Pool, error)
}

func (w *Web) Pools(ctx context.Context, network string, page int) ([]Pool, error) {
	u := w.pools + "/api/v2/networks/trending_pools?include=dex&page=" + strconv.Itoa(page)
	if network != "" {
		u = w.pools + "/api/v2/networks/" + url.PathEscape(network) + "/pools?include=dex&sort=h24_volume_usd_desc&page=" + strconv.Itoa(page)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Accept", "application/json;version=20230203")
	resp, err := w.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, errors.New("geckoterminal: " + resp.Status)
	}
	out, err := readPools(io.LimitReader(resp.Body, poolsMost))
	if err != nil {
		return nil, fmt.Errorf("geckoterminal: %w", err)
	}
	return out, nil
}

// poolNum is a number written as a text, or null.
type poolNum struct{ v *float64 }

func (n *poolNum) UnmarshalJSON(b []byte) error {
	if f, err := strconv.ParseFloat(strings.Trim(string(b), `"`), 64); err == nil {
		n.v = known(f)
	}
	return nil
}

// positive is n, 0 when it is not known or below.
func (n poolNum) positive() float64 {
	if n.v == nil {
		return 0
	}
	return max(*n.v, 0)
}

// atMost is a list of up to poolRows, read one by one: all at once, three bytes
// of an answer would be hundreds in memory.
type atMost[T any] []T

func (l *atMost[T]) UnmarshalJSON(b []byte) error {
	dec := json.NewDecoder(bytes.NewReader(b))
	if t, err := dec.Token(); err != nil || t != json.Delim('[') {
		return err // null is none
	}
	for dec.More() {
		if len(*l) == poolRows {
			return fmt.Errorf("more than %d on a page", poolRows)
		}
		var x T
		if err := dec.Decode(&x); err != nil {
			return err
		}
		*l = append(*l, x)
	}
	return nil
}

func readPools(r io.Reader) ([]Pool, error) {
	type id struct {
		Data struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	var x struct {
		Data atMost[struct {
			ID         string `json:"id"` // the network, "_" and the address
			Attributes struct {
				Address string             `json:"address"`
				Name    string             `json:"name"`
				Price   poolNum            `json:"base_token_price_usd"`
				Diluted poolNum            `json:"fdv_usd"`
				Cap     poolNum            `json:"market_cap_usd"`
				Liquid  poolNum            `json:"reserve_in_usd"`
				Volume  map[string]poolNum `json:"volume_usd"`
				Change  map[string]poolNum `json:"price_change_percentage"`
				Trades  map[string]struct {
					Buys, Sells, Buyers, Sellers float64
				} `json:"transactions"`
				Created time.Time `json:"pool_created_at"`
			} `json:"attributes"`
			Relationships struct {
				Dex id `json:"dex"`
			} `json:"relationships"`
		}] `json:"data"`
		Included atMost[struct {
			Type, ID   string
			Attributes struct {
				Name string `json:"name"`
			} `json:"attributes"`
		}] `json:"included"`
	}
	if err := json.NewDecoder(r).Decode(&x); err != nil {
		return nil, err
	}
	names := map[string]string{}
	for _, i := range x.Included {
		if i.Type == "dex" {
			names[i.ID] = i.Attributes.Name
		}
	}
	var out []Pool
	for _, d := range x.Data {
		a := d.Attributes
		network, ok := strings.CutSuffix(d.ID, "_"+a.Address)
		if !ok || network == "" || a.Address == "" || len(d.ID) > poolText || a.Price.positive() == 0 {
			continue
		}
		day := a.Trades["h24"]
		p := Pool{
			Network: network, Address: a.Address, Name: short(a.Name), Dex: short(cmp.Or(names[d.Relationships.Dex.Data.ID], d.Relationships.Dex.Data.ID)),
			Price: a.Price.positive(), Volume: a.Volume["h24"].positive(), Liquidity: a.Liquid.positive(), Diluted: a.Diluted.positive(), Cap: a.Cap.positive(),
			Hour: a.Change["h1"].v, Six: a.Change["h6"].v, Day: a.Change["h24"].v, Buys: day.Buys, Sells: day.Sells, Buyers: day.Buyers, Sellers: day.Sellers,
		}
		if !a.Created.IsZero() {
			p.Created = a.Created.Unix()
		}
		out = append(out, p)
	}
	return out, nil
}

// PoolNumbers are the columns only pools have, all but the first of 24 hours.
type PoolNumbers struct {
	Liquidity *float64 `json:"liquidity,omitempty"`
	Trades    *float64 `json:"trades,omitempty"`
	Buys      *float64 `json:"buys,omitempty"`
	Sells     *float64 `json:"sells,omitempty"`
	Buyers    *float64 `json:"buyers,omitempty"`
	Sellers   *float64 `json:"sellers,omitempty"`
	Six       *float64 `json:"pct6h,omitempty"`
}

func init() {
	for id, of := range map[string]func(*PoolNumbers) *float64{
		"liquidity": func(p *PoolNumbers) *float64 { return p.Liquidity }, "trades": func(p *PoolNumbers) *float64 { return p.Trades },
		"buys": func(p *PoolNumbers) *float64 { return p.Buys }, "sells": func(p *PoolNumbers) *float64 { return p.Sells },
		"buyers": func(p *PoolNumbers) *float64 { return p.Buyers }, "sellers": func(p *PoolNumbers) *float64 { return p.Sellers },
		"pct6h": func(p *PoolNumbers) *float64 { return p.Six },
	} {
		numbers[id] = func(r *Row) *float64 {
			if r.PoolNumbers == nil {
				return nil
			}
			return of(r.PoolNumbers)
		}
	}
}

func poolRow(p Pool, now time.Time) Row {
	r := Row{
		Symbol: "POOL:" + p.Network + ":" + p.Address, Name: p.Dex, Sector: p.Network, Price: num(p.Price), Pct: change(p.Day), Turnover: num(p.Volume), Cap: num(p.Cap),
		CoinNumbers: &CoinNumbers{Code: strings.ReplaceAll(p.Name, " / ", "/"), Hour: change(p.Hour), Diluted: num(p.Diluted)},
		PoolNumbers: &PoolNumbers{Liquidity: num(p.Liquidity), Trades: num(p.Buys + p.Sells), Buys: num(p.Buys), Sells: num(p.Sells), Buyers: num(p.Buyers), Sellers: num(p.Sellers), Six: change(p.Six)},
	}
	if !slices.Contains(PoolNetworks, p.Network) {
		r.Sector = "other"
	}
	if age := now.Unix() - p.Created; p.Created > 0 && age >= 0 {
		r.Age = known(float64(age / 86400))
	}
	return r
}

// PoolConfig configures a PoolTable.
type PoolConfig struct {
	Source PoolSource
	Dir    string
	Now    func() time.Time // nil for the real clock
	Pause  time.Duration    // between two requests, below 0 for none
}

// PoolTable has the pools traded most, read while someone looks.
type PoolTable struct {
	src   PoolSource
	file  string
	now   func() time.Time
	pause time.Duration

	ctx  context.Context
	stop context.CancelFunc
	wg   sync.WaitGroup

	mu   sync.Mutex
	kept keptPools
	step chan struct{} // closed when something was read or a round ended
	busy bool
}

type keptPools struct {
	Pools []Pool `json:"pools"`
	At    int64  `json:"at"` // Unix ms, when a round that ended began
	Down  Outage `json:"down"`
}

// OpenPools reads what is kept in the directory.
func OpenPools(c PoolConfig) *PoolTable {
	if c.Now == nil {
		c.Now = time.Now
	}
	if c.Pause == 0 {
		c.Pause = poolPause
	}
	ctx, stop := context.WithCancel(context.Background())
	t := &PoolTable{src: c.Source, file: filepath.Join(c.Dir, poolsFile), now: c.Now, pause: max(c.Pause, 0), ctx: ctx, stop: stop, step: make(chan struct{})}
	if err := readJSON(t.file, &t.kept); err != nil {
		log.Printf("warn read %s err=%v: begins anew", poolsFile, err)
		t.kept = keptPools{}
	}
	return t
}

func (t *PoolTable) Close() {
	t.stop()
	t.wg.Wait()
}

func (t *PoolTable) told() {
	close(t.step)
	t.step = make(chan struct{})
}

// look starts a round when the table is old.
func (t *PoolTable) look() {
	t.mu.Lock()
	defer t.mu.Unlock()
	now := t.now().UnixMilli()
	if t.busy || now-t.kept.At < poolsAge.Milliseconds() || now < t.kept.Down.Until || t.ctx.Err() != nil {
		return
	}
	t.busy = true
	t.wg.Go(func() {
		err := t.refresh(now)
		t.mu.Lock()
		t.busy = false
		if err != nil && t.ctx.Err() == nil {
			wait := restAfter(t.kept.Down.Times)
			t.kept.Down = Outage{Until: t.now().Add(wait).UnixMilli(), Times: t.kept.Down.Times + 1}
			log.Printf("markets pools err=%v next=%s", err, wait)
		}
		data, _ := json.Marshal(t.kept)
		t.told()
		t.mu.Unlock()
		if err := fsutil.WriteFileAtomic(t.file, data); err != nil {
			log.Printf("warn write %s err=%v", poolsFile, err)
		}
	})
}

// refresh reads all pages. As with the coins, a round that is broken off is not
// kept, and the first one is shown as it comes.
func (t *PoolTable) refresh(began int64) error {
	var all []Pool
	seen := map[string]bool{}
	first := true
	for page := 1; page <= poolPages; page++ {
		for _, network := range append([]string{""}, PoolNetworks...) {
			if !first {
				select {
				case <-t.ctx.Done():
					return t.ctx.Err()
				case <-time.After(t.pause):
				}
			}
			first = false
			ctx, cancel := context.WithTimeout(t.ctx, 30*time.Second)
			got, err := t.src.Pools(ctx, network, page)
			cancel()
			if err != nil {
				return err
			}
			for _, p := range got {
				if key := p.Network + "\n" + p.Address; !seen[key] {
					seen[key] = true
					all = append(all, p)
				}
			}
			t.mu.Lock()
			if t.kept.At == 0 {
				t.kept.Pools = slices.Clone(all)
				t.told()
			}
			t.mu.Unlock()
		}
	}
	if len(all) == 0 {
		return errors.New("geckoterminal: no pools")
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	t.kept = keptPools{Pools: all, At: began}
	return nil
}

// List answers q from the table, as Store.Stocks does.
func (t *PoolTable) List(ctx context.Context, q Query) Reply {
	t.look()
	t.mu.Lock()
	if len(t.kept.Pools) == 0 && t.busy {
		step := t.step
		t.mu.Unlock()
		select {
		case <-step:
		case <-ctx.Done():
		case <-time.After(firstWait):
		}
		t.mu.Lock()
	}
	pools, now := t.kept.Pools, t.now()
	out := Reply{State: "ok", Count: len(pools), AsOf: t.kept.At / 1000, Sources: []string{"GeckoTerminal"}, Stale: now.UnixMilli()-t.kept.At >= (poolsAge + staleAge).Milliseconds()}
	switch {
	case now.UnixMilli() < t.kept.Down.Until:
		out.State, out.Next = "unavailable", t.kept.Down.Until/1000
	case t.kept.At == 0:
		out.State = "reading"
	}
	t.mu.Unlock()
	rows := make([]Row, 0, len(pools))
	for _, p := range pools {
		rows = append(rows, poolRow(p, now))
	}
	q.Sort = cmp.Or(q.Sort, "turnover") // not the liquidity: coins nobody knows lead there, at a price of their own
	return q.answer(out, rows)
}

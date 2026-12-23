package company

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Chain is what a coin's network, or the protocol the coin belongs to, was used
// for, by the day.
type Chain struct {
	Code     string
	Protocol bool            // of one, not of a network
	Series   map[string]Days // by the ids in chainFigures; what no source has is absent
	Sources  []string
}

// Days are the values of days in UTC one after the other, NaN for none.
type Days struct {
	First int64 // days since 1970
	V     []float64
}

const (
	llama       = "DefiLlama"
	coinMetrics = "Coin Metrics"

	// dayKnown is when the value of a day is taken to be out: Coin Metrics was
	// done with eight days of December 2026 by 4.3 hours after their end.
	dayKnown   = 6 * time.Hour
	mostDays   = 12_000 // of one series: from 1994 on
	maxSummary = 4 << 20
	maxNetwork = 8 << 20
	maxLocked  = 24 << 20 // of a protocol, by chain and token; read as a stream
	paneDays   = 365      // that an answer has
)

// chainFigure is one of them. A flow is of the day, anything else the state at
// its end; name is the one scripts have for it.
type chainFigure struct {
	id, name string
	flow     bool
	metric   string // of Coin Metrics
}

var chainFigures = []chainFigure{
	{id: "fees", name: "COIN_FEES", flow: true},
	{id: "revenue", name: "COIN_REVENUE", flow: true},
	{id: "tvl", name: "COIN_TVL"},
	{id: "supply", name: "COIN_SUPPLY", metric: "SplyCur"},
	{id: "addresses", name: "COIN_ADDRESSES", metric: "AdrBalCnt"},
	{id: "active", name: "COIN_ACTIVE_ADDRESSES", metric: "AdrActCnt"},
	{id: "transactions", name: "COIN_TRANSACTIONS", flow: true, metric: "TxCnt"},
	{id: "hashrate", name: "COIN_HASH_RATE", metric: "HashRate"},
	{id: "mvrv", name: "COIN_MVRV", metric: "CapMVRVCur"},
}

// place is where the sources have a coin; "" where they do not. The names are
// a fixed list: nothing a page sends gets into an address.
type place struct {
	metrics         string // Coin Metrics
	network, fees   string // DefiLlama's names of the network, for value locked and for fees
	protocol        string // or of the protocol, for both
	mined, valuated bool   // Coin Metrics has the hash rate, in TH/s (DASH and ZEC have it in other units), the realised value
}

var places = map[string]place{
	"BTC": {metrics: "btc", network: "Bitcoin", fees: "bitcoin", mined: true, valuated: true},
	"ETH": {metrics: "eth", network: "Ethereum", fees: "ethereum", valuated: true}, // its hash rate ended in 2022
	"SOL": {network: "Solana", fees: "solana"}, "BNB": {network: "BSC", fees: "bsc"}, "TRX": {network: "Tron", fees: "tron"},
	"XRP":  {metrics: "xrp", network: "XRPL", fees: "xrpl", valuated: true},
	"ADA":  {metrics: "ada", network: "Cardano", fees: "cardano", valuated: true},
	"DOGE": {metrics: "doge", network: "Doge", fees: "doge", mined: true, valuated: true},
	"LTC":  {metrics: "ltc", network: "Litecoin", fees: "litecoin", mined: true, valuated: true},
	"BCH":  {metrics: "bch", network: "Bitcoincash", fees: "bitcoincash", mined: true},
	"ETC":  {metrics: "etc", mined: true}, "ZEC": {metrics: "zec", network: "Zcash", fees: "zcash"},
	"DASH": {metrics: "dash"}, "XLM": {metrics: "xlm", network: "Stellar", fees: "stellar"},
	"ALGO": {metrics: "algo", network: "Algorand", fees: "algorand"}, "ICP": {metrics: "icp", network: "ICP", fees: "icp"},
	"AVAX": {network: "Avalanche", fees: "avalanche"}, "SUI": {network: "Sui", fees: "sui"}, "NEAR": {network: "Near", fees: "near"},
	"APT": {network: "Aptos", fees: "aptos"}, "ARB": {network: "Arbitrum", fees: "arbitrum"}, "OP": {network: "OP Mainnet", fees: "op-mainnet"},
	"POL": {network: "Polygon", fees: "polygon"}, "HBAR": {network: "Hedera", fees: "hedera"}, "INJ": {network: "Injective", fees: "injective"},
	"SEI": {network: "Sei", fees: "sei"}, "STRK": {network: "Starknet", fees: "starknet"}, "FIL": {network: "Filecoin", fees: "filecoin"},
	"LINK": {metrics: "link", valuated: true}, "SHIB": {metrics: "shib_eth"},
	"UNI": {metrics: "uni", protocol: "uniswap", valuated: true}, "AAVE": {metrics: "aave", protocol: "aave", valuated: true},
	"CRV": {metrics: "crv", protocol: "curve-finance"}, "LDO": {metrics: "ldo", protocol: "lido"}, "COMP": {metrics: "comp", protocol: "compound-finance"},
	"HYPE": {protocol: "hyperliquid"}, "PENDLE": {protocol: "pendle"}, "ENA": {protocol: "ethena"}, "JUP": {protocol: "jupiter"},
	"GMX": {protocol: "gmx"}, "CAKE": {protocol: "pancakeswap"}, "MORPHO": {protocol: "morpho"}, "SKY": {protocol: "sky"},
}

// Chain asks both sources at once for what they have of a coin, each only if it
// may be asked. What the days
// of the sources end with is not over yet, and is left out.
func (w *Web) Chain(ctx context.Context, code string) (Chain, error) {
	at, ok := places[code]
	if !ok {
		return Chain{}, ErrNone
	}
	out := Chain{Code: code, Protocol: at.protocol != "", Series: map[string]Days{}}
	today := time.Now().Unix() / 86_400
	var mu sync.Mutex
	var errs []error
	keep := func(source, id string, d Days, err error) {
		mu.Lock()
		defer mu.Unlock()
		if d = d.before(today); err == nil && len(d.V) > 0 {
			out.Series[id] = d
			if !slices.Contains(out.Sources, source) {
				out.Sources = append(out.Sources, source)
			}
		}
		if err != nil && !errors.Is(err, errNotFound) {
			errs = append(errs, err)
		}
	}
	var wg sync.WaitGroup
	if at.metrics != "" && w.CoinMetrics != "" {
		wg.Go(func() {
			got, err := w.network(ctx, at)
			keep(coinMetrics, "", Days{}, err)
			for id, d := range got {
				keep(coinMetrics, id, d, nil)
			}
		})
	}
	if name := at.fees + at.protocol; name != "" && w.Llama != "" {
		wg.Go(func() {
			for id, kind := range map[string]string{"fees": "dailyFees", "revenue": "dailyRevenue"} {
				d, err := w.summary(ctx, name, kind)
				keep(llama, id, d, err)
			}
			d, err := w.locked(ctx, at)
			keep(llama, "tvl", d, err)
		})
	}
	wg.Wait()
	slices.Sort(out.Sources)
	switch err := errors.Join(errs...); {
	case err != nil && len(out.Series) > 0:
		return out, partError{err}
	case err != nil:
		return Chain{}, err
	case len(out.Series) == 0:
		return Chain{}, ErrNone
	}
	return out, nil
}

// summary are the fees, or what of them the protocol or its holders keep.
func (w *Web) summary(ctx context.Context, name, kind string) (d Days, err error) {
	err = w.get(ctx, w.Llama, "/summary/fees/"+name+"?dataType="+kind, maxSummary, func(r io.Reader) error {
		return fieldOf(json.NewDecoder(r), "totalDataChart", func(dec *json.Decoder) error {
			d, err = daysOf(dec, func() (int64, *float64, error) {
				var x [2]*float64
				if err := dec.Decode(&x); err != nil || x[0] == nil {
					return 0, nil, errors.Join(err, errBadDay(x[0] == nil))
				}
				return secondsOf(*x[0]), x[1], nil
			})
			return err
		})
	})
	return d, err
}

// locked is the value of what lies in the contracts of a network or protocol.
func (w *Web) locked(ctx context.Context, at place) (d Days, err error) {
	if at.protocol == "" {
		err = w.get(ctx, w.Llama, "/v2/historicalChainTvl/"+strings.ReplaceAll(at.network, " ", "%20"), maxSummary, func(r io.Reader) error {
			dec := json.NewDecoder(r)
			d, err = daysOf(dec, func() (int64, *float64, error) {
				var x struct {
					Date float64  `json:"date"`
					TVL  *float64 `json:"tvl"`
				}
				err := dec.Decode(&x)
				return secondsOf(x.Date), x.TVL, err
			})
			return err
		})
		return d, err
	}
	err = w.get(ctx, w.Llama, "/protocol/"+at.protocol, maxLocked, func(r io.Reader) error {
		return fieldOf(json.NewDecoder(r), "tvl", func(dec *json.Decoder) error {
			d, err = daysOf(dec, func() (int64, *float64, error) {
				var x struct {
					Date float64  `json:"date"`
					TVL  *float64 `json:"totalLiquidityUSD"`
				}
				err := dec.Decode(&x)
				return secondsOf(x.Date), x.TVL, err
			})
			return err
		})
	})
	return d, err
}

// network are all metrics of Coin Metrics in one answer.
func (w *Web) network(ctx context.Context, at place) (map[string]Days, error) {
	var ids, metrics []string
	for _, f := range chainFigures {
		if f.metric != "" && (f.id != "hashrate" || at.mined) && (f.id != "mvrv" || at.valuated) {
			ids, metrics = append(ids, f.id), append(metrics, f.metric)
		}
	}
	out := map[string]Days{}
	path := "/v4/timeseries/asset-metrics?assets=" + at.metrics + "&metrics=" + strings.Join(metrics, ",") + "&frequency=1d&page_size=10000"
	err := w.get(ctx, w.CoinMetrics, path, maxNetwork, func(r io.Reader) error {
		return fieldOf(json.NewDecoder(r), "data", func(dec *json.Decoder) error {
			lines := make([]line, len(ids))
			err := eachOf(dec, func() error {
				var x map[string]*string
				if err := dec.Decode(&x); err != nil {
					return err
				}
				if x["time"] == nil {
					return errBadDay(true)
				}
				t, err := time.Parse(time.RFC3339, *x["time"])
				if err != nil {
					return errBadDay(true)
				}
				for i, m := range metrics {
					if s := x[m]; s != nil {
						if v, err := strconv.ParseFloat(*s, 64); err == nil {
							if err := lines[i].add(t.Unix(), v); err != nil {
								return err
							}
						}
					}
				}
				return nil
			})
			for i, id := range ids {
				if d := lines[i].Days; len(d.V) > 0 {
					out[id] = d
				}
			}
			return err
		})
	})
	return out, err
}

func errBadDay(bad bool) error {
	if bad {
		return errors.New("a day without a date")
	}
	return nil
}

// secondsOf keeps an absurd number inside what a day can be.
func secondsOf(v float64) int64 {
	if !(v > 0 && v < 1e11) {
		return 0
	}
	return int64(v)
}

// fieldOf has read take one field of an object and passes over the others.
func fieldOf(dec *json.Decoder, name string, read func(*json.Decoder) error) error {
	found := false
	var skipped json.RawMessage
	err := object(dec, func(key string) error {
		if key != name || found {
			skipped = skipped[:0]
			return dec.Decode(&skipped)
		}
		found = true
		if err := read(dec); err != nil {
			return err
		}
		return errStop
	})
	if errors.Is(err, errStop) {
		return nil
	}
	if err == nil {
		err = fmt.Errorf("no %s in the answer", name)
	}
	return err
}

// eachOf calls each before every entry of a list of at most mostDays.
func eachOf(dec *json.Decoder, each func() error) error {
	if t, err := dec.Token(); err != nil || t != json.Delim('[') {
		return errors.Join(err, errors.New("no list where one should be"))
	}
	for n := 0; dec.More(); n++ {
		if n == mostDays {
			return fmt.Errorf("more than %d days", mostDays)
		}
		if err := each(); err != nil {
			return err
		}
	}
	_, err := dec.Token()
	return err
}

func daysOf(dec *json.Decoder, next func() (int64, *float64, error)) (Days, error) {
	var l line
	err := eachOf(dec, func() error {
		t, v, err := next()
		if err != nil || v == nil || t == 0 {
			return err
		}
		return l.add(t, *v)
	})
	return l.Days, err
}

// line is a series that grows by its days.
type line struct{ Days }

func (l *line) add(sec int64, v float64) error {
	day := sec / 86_400
	if len(l.V) == 0 {
		if v == 0 || math.IsInf(v, 0) || math.IsNaN(v) { // zeros before it began say nothing
			return nil
		}
		l.First = day
	}
	i := day - l.First
	switch n := int64(len(l.V)); {
	case i < 0:
		return errors.New("the days are not in order")
	case i >= mostDays:
		return fmt.Errorf("more than %d days", mostDays)
	case i >= n:
		for ; n < i; n++ {
			l.V = append(l.V, math.NaN())
		}
		l.V = append(l.V, math.NaN())
	}
	if !math.IsInf(v, 0) {
		l.V[i] = v
	}
	return nil
}

// before are the days before one.
func (d Days) before(day int64) Days {
	if n := day - d.First; n < int64(len(d.V)) {
		d.V = d.V[:max(n, 0)]
	}
	for len(d.V) > 0 && math.IsNaN(d.V[len(d.V)-1]) {
		d.V = d.V[:len(d.V)-1]
	}
	return d
}

// Point is a value and the first moment, in Unix milliseconds, at which it counts.
type Point struct {
	T int64
	V float64
}

// Points are the values of the figure that scripts call name; false when there
// is no figure of that name. asOf is when they were read.
func (c Chain) Points(name string, asOf int64) ([]Point, bool) {
	i := slices.IndexFunc(chainFigures, func(f chainFigure) bool { return f.name == name })
	if i < 0 {
		return nil, false
	}
	d := c.Series[chainFigures[i].id]
	out := make([]Point, 0, len(d.V))
	for i, v := range d.V {
		if !math.IsNaN(v) {
			end := (d.First + int64(i) + 1) * 86_400
			out = append(out, Point{T: 1000 * min(end+int64(dayKnown.Seconds()), max(end, asOf)), V: v})
		}
	}
	return out, true
}

// Network is a Chain as a page shows it.
type Network struct {
	Code     string        `json:"code"`
	Protocol bool          `json:"protocol,omitempty"`
	Figures  []ChainFigure `json:"figures"`
	Sources  []string      `json:"sources"`
}

// ChainFigure is one figure. Sum is that of the last 30 days for what is of a
// day, and Change the difference in percent to the 30 days before; for a state
// it is that to 30 days ago.
type ChainFigure struct {
	ID     string     `json:"id"`
	Date   string     `json:"date"` // of the newest value
	Value  float64    `json:"value"`
	Sum    *float64   `json:"sum,omitempty"`
	Change *float64   `json:"change,omitempty"`
	Days   []*float64 `json:"days"` // up to Date, a year at most
}

func (c Chain) network() Network {
	out := Network{Code: c.Code, Protocol: c.Protocol, Figures: []ChainFigure{}, Sources: c.Sources}
	for _, f := range chainFigures {
		d := c.Series[f.id]
		n := len(d.V)
		if n == 0 {
			continue
		}
		x := ChainFigure{ID: f.id, Date: time.Unix((d.First+int64(n)-1)*86_400, 0).UTC().Format(time.DateOnly), Value: short(d.V[n-1])}
		if f.flow {
			now, whole := sum(d.V[max(0, n-30):])
			if whole && n >= 30 {
				v := short(now)
				x.Sum = &v
				if then, whole := sum(d.V[max(0, n-60) : n-30]); whole && n >= 60 {
					x.Change = change(now, then)
				}
			}
		} else if n > 30 {
			x.Change = change(d.V[n-1], d.V[n-31])
		}
		for _, v := range d.V[max(0, n-paneDays):] {
			if math.IsNaN(v) {
				x.Days = append(x.Days, nil)
			} else {
				v = short(v)
				x.Days = append(x.Days, &v)
			}
		}
		out.Figures = append(out.Figures, x)
	}
	return out
}

// sum is false when a day is missing.
func sum(list []float64) (s float64, whole bool) {
	for _, v := range list {
		s += v
	}
	return s, !math.IsNaN(s) && !math.IsInf(s, 0)
}

func change(now, then float64) *float64 {
	v := math.Round((now/then-1)*10_000) / 100
	if !(then > 0) || math.IsNaN(v) || math.IsInf(v, 0) {
		return nil
	}
	return &v
}

// short is v with the six digits a page can show.
func short(v float64) float64 {
	v, _ = strconv.ParseFloat(strconv.FormatFloat(v, 'g', 6, 64), 64)
	return v
}

// Chain is what is known of the network or protocol of the coin with the code
// base; only in memory, as DefiLlama wants no copies of its data.
func (s *Service) Chain(ctx context.Context, symbol, base string) Reply[Chain] {
	base = strings.ToUpper(base)
	if _, ok := places[base]; !ok {
		return Reply[Chain]{Symbol: symbol, Status: "none"}
	}
	r := s.chains.get(ctx, base, func(ctx context.Context) (Chain, error) { return s.src.Chain(ctx, base) })
	r.Symbol = symbol
	return r
}

// Network is the same for a page.
func (s *Service) Network(ctx context.Context, symbol, base string) Reply[Network] {
	r := s.Chain(ctx, symbol, base)
	out := Reply[Network]{Symbol: symbol, Status: r.Status, AsOf: r.AsOf}
	if r.Data != nil {
		n := r.Data.network()
		out.Data = &n
	}
	return out
}

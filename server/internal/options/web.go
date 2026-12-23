package options

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"chartwick/internal/fetch"
)

const (
	mostChain = 4 << 20 // bitcoin's 986 options are 540 KB
	mostOne   = 16 << 10
	mostRows  = 5_000
)

// Web is Deribit's public interface. It takes no key and is asked for nothing
// that is not shown.
type Web struct{ host *fetch.Host }

// NewWeb is the real source.
func NewWeb() *Web {
	return &Web{host: fetch.New("https://www.deribit.com", 1500*time.Millisecond, time.Hour)}
}

// option is what a name says: "BTC-26MAR27-82000-C"; "d" stands for the point
// in strikes of the small coins.
type option struct {
	coin, code string
	strike     float64
	call       bool
	at         time.Time
}

var nameOf = regexp.MustCompile(`^([A-Z]{3})-(\d{1,2}[A-Z]{3}\d{2})-(\d{1,7}(?:d\d{1,4})?)-([CP])$`)

func parseName(name string) (option, bool) {
	m := nameOf.FindStringSubmatch(name)
	if m == nil {
		return option{}, false
	}
	day, err := time.Parse("2Jan06", m[2])
	strike, err2 := strconv.ParseFloat(strings.Replace(m[3], "d", ".", 1), 64)
	if err != nil || err2 != nil || !(strike > 0) {
		return option{}, false
	}
	return option{coin: m[1], code: m[2], strike: strike, call: m[4] == "C", at: day.Add(8 * time.Hour)}, true // all end at 08:00 UTC
}

type summary struct {
	Name       string   `json:"instrument_name"`
	Bid        *float64 `json:"bid_price"`
	Ask        *float64 `json:"ask_price"`
	Last       *float64 `json:"last"`
	Mark       float64  `json:"mark_price"`
	IV         float64  `json:"mark_iv"`
	Open       float64  `json:"open_interest"`
	Volume     float64  `json:"volume"`
	Underlying float64  `json:"underlying_price"`
	Index      float64  `json:"estimated_delivery_price"`
}

func (w *Web) Chain(ctx context.Context, coin string) (Chain, error) {
	body, err := w.host.Get(ctx, "/api/v2/public/get_book_summary_by_currency?currency="+url.QueryEscape(coin)+"&kind=option", mostChain)
	if err != nil {
		return Chain{}, err
	}
	c, err := parseChain(body, coin)
	if err != nil {
		return Chain{}, fmt.Errorf("%s: %w", w.host.Name(), err)
	}
	return c, nil
}

func parseChain(body []byte, coin string) (Chain, error) {
	var got struct {
		Result json.RawMessage `json:"result"`
	}
	if err := json.Unmarshal(body, &got); err != nil {
		return Chain{}, errors.New("not the list that is known")
	}
	list, err := fetch.List[summary](got.Result, mostRows)
	if err != nil {
		return Chain{}, fmt.Errorf("not the list that is known: %w", err)
	}
	out := Chain{Coin: coin}
	byCode := map[string]*Expiry{}
	rows := map[string]map[float64]*Row{}
	for _, x := range list {
		o, ok := parseName(x.Name)
		// Those in dollars, "BTC_USDC-…", are others with prices of their own.
		if !ok || o.coin != coin || !(x.Underlying > 0) || !(x.IV >= 0) || !(x.Mark >= 0) {
			continue
		}
		e := byCode[o.code]
		if e == nil {
			e = &Expiry{Code: o.code, At: o.at.Unix(), Forward: x.Underlying}
			byCode[o.code], rows[o.code] = e, map[float64]*Row{}
		}
		row := rows[o.code][o.strike]
		if row == nil {
			row = &Row{Strike: o.strike}
			rows[o.code][o.strike] = row
		}
		q := &Quote{Bid: above(x.Bid), Ask: above(x.Ask), Last: above(x.Last), Mark: x.Mark, IV: x.IV, Open: math.Max(0, x.Open), Volume: math.Max(0, x.Volume)}
		if o.call {
			row.Call = q
		} else {
			row.Put = q
		}
		out.Index = cmp.Or(out.Index, x.Index)
	}
	for code, e := range byCode {
		for _, r := range rows[code] {
			e.Rows = append(e.Rows, *r)
		}
		slices.SortFunc(e.Rows, func(a, b Row) int { return cmp.Compare(a.Strike, b.Strike) })
		out.Expiries = append(out.Expiries, *e)
	}
	if len(out.Expiries) == 0 {
		return Chain{}, errors.New("no options in the list")
	}
	slices.SortFunc(out.Expiries, func(a, b Expiry) int { return cmp.Compare(a.At, b.At) })
	return out, nil
}

// above is v, or nil for none: 0 is written for a side without an order.
func above(v *float64) *float64 {
	if v == nil || !(*v > 0) {
		return nil
	}
	return v
}

func (w *Web) Greeks(ctx context.Context, name string) (Greeks, error) {
	body, err := w.host.Get(ctx, "/api/v2/public/ticker?instrument_name="+url.QueryEscape(name), mostOne)
	if err != nil {
		return Greeks{}, err
	}
	g, err := parseGreeks(body)
	if err != nil {
		return Greeks{}, fmt.Errorf("%s: %w", w.host.Name(), err)
	}
	return g, nil
}

func parseGreeks(body []byte) (Greeks, error) {
	var got struct {
		Result struct {
			Forward float64 `json:"underlying_price"`
			IV      float64 `json:"mark_iv"`
			Greeks  *struct{ Delta, Gamma, Vega, Theta, Rho float64 }
		} `json:"result"`
	}
	if err := json.Unmarshal(body, &got); err != nil || got.Result.Greeks == nil {
		return Greeks{}, errors.New("no greeks in the answer")
	}
	g := got.Result.Greeks
	return Greeks{Delta: g.Delta, Gamma: g.Gamma, Vega: g.Vega, Theta: g.Theta, Rho: g.Rho, Forward: got.Result.Forward, IV: got.Result.IV}, nil
}

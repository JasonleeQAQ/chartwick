package news

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"chartwick/internal/company"
	"chartwick/internal/fetch"
)

const (
	googleNews = "Google News"
	mostFeed   = 1 << 20 // the largest had 0.3 MB
)

// A paper offers a feed of its own.
type paper struct {
	name    string
	base    string
	path    string
	markets []string
	pause   time.Duration
}

// papers were tried on 2026-12-23; docs/DATA-SOURCES.md has what they allow.
var papers = []paper{
	{"CoinDesk", "https://www.coindesk.com", "/arc/outboundfeeds/rss/", []string{"crypto"}, 5 * time.Second},
	{"Cointelegraph", "https://cointelegraph.com", "/rss", []string{"crypto"}, 5 * time.Second},
	{"FXStreet", "https://www.fxstreet.com", "/rss/news", []string{"currencies", "commodities"}, 5 * time.Second},
	{"Federal Reserve", "https://www.federalreserve.gov", "/feeds/press_all.xml", []string{"economy"}, 5 * time.Second},
	{"European Central Bank", "https://www.ecb.europa.eu", "/rss/press.html", []string{"economy"}, 5 * time.Second},
}

// searches are what Google News is asked for: English, Chinese.
var searches = map[string][2]string{
	"stocks":      {`"stock market" OR "Wall Street" OR stocks`, "美股 OR A股 OR 港股"},
	"crypto":      {"bitcoin OR ethereum OR cryptocurrency", "比特币 OR 以太坊 OR 加密货币"},
	"currencies":  {`forex OR "dollar index" OR "currency markets"`, "外汇 OR 人民币汇率 OR 美元指数"},
	"commodities": {`"oil prices" OR "gold price" OR "natural gas" OR copper price`, "原油 OR 国际金价 OR 大宗商品"},
	"economy":     {`inflation OR "central bank" OR "interest rates" OR GDP`, "央行 OR 通胀 OR 美联储"},
}

// Web is the real source. What Google and the SEC are asked goes through
// Company, whose requests to them wait for each other.
type Web struct {
	Company *company.Web
	// NoPapers leaves only what offices publish: central banks and filings.
	NoPapers bool
	hosts    map[string]*fetch.Host
}

// NewWeb is the real source.
func NewWeb(c *company.Web) *Web {
	w := &Web{Company: c, hosts: map[string]*fetch.Host{}}
	for _, p := range papers {
		w.hosts[p.name] = fetch.New(p.base, p.pause, time.Hour)
		w.hosts[p.name].Most = 12 * time.Hour
	}
	return w
}

func (w *Web) For(market string, zh bool) []Origin {
	out := []Origin{{googleNews, market}}
	if w.NoPapers {
		out = nil
	}
	for _, p := range papers {
		if w.NoPapers && !slices.Contains(p.markets, "economy") {
			continue
		}
		if !zh && slices.Contains(p.markets, market) {
			out = append(out, Origin{p.name, strings.Join(p.markets, ",")})
		}
	}
	return out
}

func (w *Web) Market(ctx context.Context, source, market string, zh bool) ([]company.Headline, error) {
	if source == googleNews {
		words, ok := searches[market]
		if !ok {
			return nil, errors.New("unknown market")
		}
		if zh {
			return w.Company.Search(ctx, words[1], 1, true)
		}
		return w.Company.Search(ctx, words[0], 1, false)
	}
	i := slices.IndexFunc(papers, func(p paper) bool { return p.name == source })
	if i < 0 {
		return nil, errors.New("unknown source")
	}
	body, err := w.hosts[source].Get(ctx, papers[i].path, mostFeed)
	if err != nil {
		return nil, err
	}
	list, err := company.ReadFeed(bytes.NewReader(body), source, source)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", w.hosts[source].Name(), err)
	}
	return list, nil
}

func (w *Web) Filings(ctx context.Context, code string) ([]company.Filing, error) {
	return w.Company.Filings(ctx, code)
}

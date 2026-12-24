package fixture

import (
	"cmp"
	"context"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"chartwick/internal/company"
	"chartwick/internal/events"
	"chartwick/internal/news"
)

// NewsDesk makes up the stories of the markets, and has those a test
// publishes.
type NewsDesk struct {
	P *Provider

	mu  sync.Mutex
	out []Published
}

// Published is a story about a market or a company, a company's filing, the day
// it names for its next report, or a split of its shares.
type Published struct {
	About string `json:"about"` // a market, a code, or a part of what is looked for
	Title string `json:"title"`
	Paper string `json:"paper"`
	URL   string `json:"url"`
	Zh    bool   `json:"zh"`

	Code  string   `json:"code"`
	Form  string   `json:"form"`
	Items []string `json:"items"`

	Report string `json:"report"`
	Split  string `json:"split"` // "4:1", of a US stock, from the first minute of today in New York

	at time.Time
}

// Publish makes p known from now on.
func (d *NewsDesk) Publish(p Published) {
	d.mu.Lock()
	defer d.mu.Unlock()
	p.at = d.P.Now()
	p.URL = cmp.Or(p.URL, fmt.Sprintf("https://example.com/published/%d", len(d.out)+1))
	d.out = append(d.out, p)
}

func (d *NewsDesk) list(of func(Published) bool) []company.Headline {
	out := []company.Headline{}
	if d == nil {
		return out
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, p := range slices.Backward(d.out) {
		if p.About != "" && of(p) {
			out = append(out, company.Headline{Title: p.Title, URL: p.URL, Paper: cmp.Or(p.Paper, "Example Times"), Time: p.at.Unix(), Source: "Fixture"})
		}
	}
	return out
}

func (d *NewsDesk) about(q company.Query) []company.Headline {
	return d.list(func(p Published) bool {
		return p.Zh == q.Zh && (p.About == q.Code || strings.Contains(q.Words, p.About))
	})
}

func (d *NewsDesk) filed(code string) (out []company.Filing) {
	if d == nil {
		return nil
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	for i, p := range d.out {
		if p.Code == code && p.Report == "" {
			day := p.at.UTC().Format(time.DateOnly)
			out = append(out, company.Filing{Form: p.Form, Filed: day, Of: day, At: p.at.Unix(), Title: p.Title, Items: p.Items, URL: fmt.Sprintf("https://www.sec.gov/Archives/edgar/data/2/%018d/%s.htm", i+1, strings.ToLower(code))})
		}
	}
	return out
}

// report is the day a test has named for the next report of a company, or "".
func (d *NewsDesk) report(code string) (day string) {
	if d == nil {
		return ""
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, p := range d.out {
		if p.Code == code && p.Report != "" {
			day = p.Report
		}
	}
	return day
}

// splits are those a test has made of a stock.
func (d *NewsDesk) splits(code string) (out []events.Event) {
	if d == nil {
		return nil
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, p := range d.out {
		if p.Code == code && p.Split != "" {
			out = append(out, events.Event{Kind: events.Split, Date: p.at.In(newYork).Format(time.DateOnly), Ratio: p.Split})
		}
	}
	return out
}

func (d *NewsDesk) For(market string, zh bool) []news.Origin {
	if market == "crypto" && !zh {
		return []news.Origin{{Name: "Fixture", Of: market}, {Name: "Coin Sample", Of: market}}
	}
	return []news.Origin{{Name: "Fixture", Of: market}}
}

var (
	paperNames = []string{"Example Times", "Sample Post", "Made-up Journal", "The Daily Specimen"}
	marketsOf  = map[string][3]string{ // English, Chinese, what it is about
		"stocks":      {"Shares", "股市", "chip makers"},
		"crypto":      {"Bitcoin", "比特币", "a large exchange"},
		"currencies":  {"The dollar", "美元", "the euro"},
		"commodities": {"Oil", "原油", "gold"},
		"economy":     {"Inflation", "通胀", "the central bank"},
	}
	moves   = []string{"rises after a quiet week for %s", "falls as traders look at %s and wait", "holds steady while %s makes no news at all", "ends the day higher, helped by %s", "slips before the numbers about %s"}
	movesZh = []string{"在平静的一周后上涨，投资者等待下一步消息", "走低，交易员在等待新的数据公布", "保持平稳，市场没有什么新的消息", "收盘走高，多家机构上调了预期", "在数据公布前小幅回落，成交清淡"}
)

// Market has forty stories of the last day, every fourth of them in three
// papers.
func (d *NewsDesk) Market(_ context.Context, source, market string, zh bool) ([]company.Headline, error) {
	out := d.list(func(p Published) bool { return p.About == market && p.Zh == zh && source == "Fixture" })
	about, now := marketsOf[market], d.P.Now()
	for i := range 40 {
		title, name := fmt.Sprintf("%s "+moves[i%len(moves)]+", part %d", about[0], about[2], i+1), paperNames[i%len(paperNames)]
		if zh {
			title, name = fmt.Sprintf("%s%s（之%d）", about[1], movesZh[i%len(movesZh)], i+1), []string{"样例日报", "虚构财经"}[i%2]
		}
		h := company.Headline{Title: title, Paper: name, Source: source, URL: fmt.Sprintf("https://example.com/%s/%s/%d?zh=%t", strings.ToLower(strings.ReplaceAll(source, " ", "-")), market, i+1, zh), Time: now.Add(-time.Duration(i*31+4) * time.Minute).Unix()}
		if source != "Fixture" {
			h.Title, h.Paper = "Coins: "+title, source
		}
		out = append(out, h)
		if i%4 == 1 && source == "Fixture" && !zh {
			for n, more := range []string{"Sample Post Weekend", "Copy & Paste Daily"} {
				c := h
				c.Paper, c.Time, c.URL = more, h.Time+int64(n+1)*600, fmt.Sprintf("%s&copy=%d", h.URL, n+1)
				out = append(out, c)
			}
		}
	}
	return out, nil
}

func (d *NewsDesk) Filings(ctx context.Context, code string) ([]company.Filing, error) {
	return CompanySource{P: d.P, Desk: d}.Filings(ctx, code)
}

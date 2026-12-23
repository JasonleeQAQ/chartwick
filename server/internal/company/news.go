package company

import (
	"cmp"
	"context"
	"encoding/xml"
	"errors"
	"html"
	"io"
	"log"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
)

// Query is what headlines are wanted for.
type Query struct {
	Words string // as one would type them
	Zh    bool
	Code  string // of a US stock, for the second source; or ""
}

// Subject is what the server knows of a symbol to look for.
type Subject struct {
	Symbol string
	Kind   string // stock, future, index, fx, crypto
	Code   string // SPX, ES1!, EURUSD, BTCUSD
	Name   string
	Base   string // of a pair of currencies or a coin
	Fund   bool
}

// zhNames are the words Chinese papers use where no profile has them.
var zhNames = map[string]string{
	"SPX": "标普500", "NDX": "纳斯达克100", "IXIC": "纳斯达克指数", "DJI": "道琼斯指数", "RUT": "罗素2000", "VIX": "恐慌指数 VIX", "DXY": "美元指数",
	"KOSPI": "韩国KOSPI", "NI225": "日经225", "HSI": "恒生指数",
	"ES1!": "标普500 期货", "NQ1!": "纳斯达克 期货", "YM1!": "道指 期货", "RTY1!": "罗素2000 期货", "GC1!": "黄金", "SI1!": "白银", "CL1!": "原油", "NG1!": "天然气", "HG1!": "铜价",
	"BTC": "比特币", "ETH": "以太坊", "SOL": "Solana", "XRP": "瑞波币 XRP", "DOGE": "狗狗币", "BNB": "币安币 BNB",
	"EURUSD": "欧元 美元", "USDJPY": "美元 日元", "GBPUSD": "英镑 美元", "USDCNH": "离岸人民币", "USDCNY": "人民币 汇率", "AUDUSD": "澳元 美元",
}

const (
	maxNews   = 30
	maxTitle  = 300
	newsReply = 2 << 20
)

// News are the newest headlines about a symbol.
func (s *Service) News(ctx context.Context, sub Subject, zh bool) Reply[[]Headline] {
	q := Query{Zh: zh, Code: codeOf(sub.Symbol)}
	switch {
	case sub.Kind == "crypto":
		name := sub.Base
		if c := s.Coin(ctx, sub.Symbol, sub.Base); c.Data != nil {
			name = c.Data.Name
		}
		if name == "" {
			return Reply[[]Headline]{Symbol: sub.Symbol, Status: "none"}
		}
		q.Words = name + " crypto"
	case q.Code != "":
		q.Words = q.Code + " ETF"
		p := s.Profile(ctx, sub.Symbol)
		if p.Data != nil && p.Data.Name != "" {
			q.Words = `"` + strings.ReplaceAll(plainName(p.Data.Name), `"`, "") + `" stock`
			if zh && p.Data.ShortZh != "" {
				q.Words = p.Data.ShortZh + " 股票"
			}
		} else if p.Status == "unavailable" {
			q.Words = q.Code + " stock"
		}
	case sub.Kind == "fx" && len(sub.Code) == 6:
		q.Words = sub.Code[:3] + "/" + sub.Code[3:]
	default:
		q.Words = cmp.Or(sub.Name, sub.Code)
	}
	if name := zhNames[cmp.Or(sub.Base, sub.Code)]; zh && name != "" {
		q.Words = name
	}
	lang := "en"
	if zh {
		lang = "zh"
	}
	out := s.news.get(ctx, sub.Symbol+" "+lang, func(ctx context.Context) ([]Headline, error) { return s.src.News(ctx, q) })
	out.Symbol = sub.Symbol
	return out
}

type feed struct {
	Items []struct {
		Title string `xml:"title"`
		Link  string `xml:"link"`
		Date  string `xml:"pubDate"`
		Paper string `xml:"source"`
	} `xml:"channel>item"`
}

// pages are not news but a site's page of prices or its forum.
var pages = regexp.MustCompile(`(?i)stock price, |stock price & |price today,|stock chart\b|live price|price, quote|quotes & news|讨论区|股票社区|股价行情|实时价格|走势图|行情与报价|数据报告`)

func (w *Web) News(ctx context.Context, q Query) ([]Headline, error) {
	place := "&hl=en-US&gl=US&ceid=US:en"
	if q.Zh {
		place = "&hl=zh-CN&gl=CN&ceid=CN:zh-Hans"
	}
	list, err := w.feed(ctx, w.Google, "/rss/search?q="+url.QueryEscape(q.Words+" when:7d")+place, "Google News")
	if q.Zh { // some are in English there
		list = slices.DeleteFunc(list, func(h Headline) bool {
			return !strings.ContainsFunc(h.Title, func(r rune) bool { return unicode.Is(unicode.Han, r) })
		})
	}
	list = list[:min(len(list), maxNews)]
	if len(list) > 0 || q.Code == "" {
		return list, err
	}
	if err != nil {
		log.Printf("company news of=%s from the second source, the first: %v", q.Code, err)
	}
	more, err2 := w.feed(ctx, w.Yahoo, "/rss/2.0/headline?s="+url.QueryEscape(q.Code)+"&region=US&lang=en-US", "Yahoo Finance")
	if err2 != nil {
		return nil, errors.Join(err, err2)
	}
	return more[:min(len(more), maxNews)], nil
}

func (w *Web) feed(ctx context.Context, base, path, source string) ([]Headline, error) {
	var f feed
	err := w.get(ctx, base, path, newsReply, func(r io.Reader) error { return xml.NewDecoder(r).Decode(&f) })
	if err != nil {
		return nil, err
	}
	out := []Headline{}
	seen := map[string]bool{}
	for _, x := range f.Items {
		at, ok := feedTime(x.Date)
		link := articleURL(x.Link)
		paper := clean(html.UnescapeString(x.Paper), 80)
		title := clean(html.UnescapeString(x.Title), maxTitle)
		if paper != "" { // which Google puts after the title too
			title = strings.TrimSpace(strings.TrimSuffix(title, "- "+paper))
		}
		if !ok || link == "" || title == "" || seen[strings.ToLower(title)] || pages.MatchString(title) {
			continue
		}
		seen[strings.ToLower(title)] = true
		out = append(out, Headline{Title: title, URL: link, Paper: paper, Time: at.Unix(), Source: source})
	}
	slices.SortStableFunc(out, func(a, b Headline) int { return cmp.Compare(b.Time, a.Time) })
	return out, nil
}

func feedTime(s string) (time.Time, bool) {
	for _, layout := range []string{time.RFC1123, time.RFC1123Z} {
		if t, err := time.Parse(layout, strings.TrimSpace(s)); err == nil && t.Year() > 1990 && t.Year() < 2200 {
			return t, true
		}
	}
	return time.Time{}, false
}

// articleURL lets only pages of the web through: a feed may hold anything.
func articleURL(s string) string {
	u, err := url.Parse(strings.TrimSpace(s))
	if err != nil || u.Scheme != "https" || u.User != nil || u.Port() != "" || !hostName.MatchString(u.Host) || len(s) > 2000 {
		return ""
	}
	return u.String()
}

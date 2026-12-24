package company

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net/url"
	"slices"
	"strings"
	"unicode"

	"chartwick/internal/provider"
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
	newsReply = 1 << 20
)

// News are the newest headlines about a symbol; old ones while they are asked
// for again.
func (s *Service) News(ctx context.Context, sub Subject, zh bool) Reply[[]Headline] {
	return s.headlines(ctx, sub, zh, false)
}

// NewsNow waits until they were asked for again. AsOf says whether that went
// well.
func (s *Service) NewsNow(ctx context.Context, sub Subject, zh bool) Reply[[]Headline] {
	return s.headlines(ctx, sub, zh, true)
}

func (s *Service) headlines(ctx context.Context, sub Subject, zh, fresh bool) Reply[[]Headline] {
	if s.NoPapers {
		return Reply[[]Headline]{Symbol: sub.Symbol, Status: "off"}
	}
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
	out := s.news.want(ctx, sub.Symbol+" "+lang, fresh, func(ctx context.Context) ([]Headline, error) { return s.src.News(ctx, q) })
	out.Symbol = sub.Symbol
	return out
}

// SubjectOf is what is looked for under a symbol.
func SubjectOf(i provider.Info) Subject {
	return Subject{Symbol: i.Symbol, Kind: i.Kind, Code: i.Code, Name: i.Name, Base: CoinOf(i)}
}

// CoinOf is BTC of BITSTAMP:BTCUSD, "" of what is no pair of a coin.
func CoinOf(i provider.Info) string {
	if i.Kind != "crypto" {
		return ""
	}
	static, err := provider.StaticInfo(i.Symbol) // a search may have given it another name
	base, _, ok := strings.Cut(static.Name, " / ")
	if err != nil || !ok {
		return ""
	}
	return base
}

func (w *Web) News(ctx context.Context, q Query) ([]Headline, error) {
	if w.Google == "" {
		return nil, ErrNone
	}
	list, err := w.Search(ctx, q.Words, 7, q.Zh)
	list = list[:min(len(list), maxNews)]
	if len(list) > 0 || q.Code == "" {
		return list, err
	}
	if err != nil {
		log.Printf("company news of=%s from the second source, the first: %.200v", q.Code, err)
	}
	more, err2 := w.feed(ctx, w.Yahoo, "/rss/2.0/headline?s="+url.QueryEscape(q.Code)+"&region=US&lang=en-US", "Yahoo Finance")
	if err2 != nil {
		return nil, errors.Join(err, err2)
	}
	return more[:min(len(more), maxNews)], nil
}

// Search are the headlines Google News has for words, of so many days, the
// newest first.
func (w *Web) Search(ctx context.Context, words string, days int, zh bool) ([]Headline, error) {
	if w.Google == "" { // see NoPapers
		return nil, ErrNone
	}
	place := "&hl=en-US&gl=US&ceid=US:en"
	if zh {
		place = "&hl=zh-CN&gl=CN&ceid=CN:zh-Hans"
	}
	list, err := w.feed(ctx, w.Google, "/rss/search?q="+url.QueryEscape(fmt.Sprintf("%s when:%dd", words, days))+place, "Google News")
	if zh { // some are in English there
		list = slices.DeleteFunc(list, func(h Headline) bool {
			return !strings.ContainsFunc(h.Title, func(r rune) bool { return unicode.Is(unicode.Han, r) })
		})
	}
	return list, err
}

func (w *Web) feed(ctx context.Context, base, path, source string) (out []Headline, err error) {
	err = w.get(ctx, base, path, newsReply, func(r io.Reader) (err error) {
		out, err = ReadFeed(r, source, "")
		return err
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

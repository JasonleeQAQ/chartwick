package calendar

import (
	"cmp"
	"context"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"html"
	"math"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"chartwick/internal/fetch"
)

// Eastmoney's list of securities has the day each began to trade; Nasdaq's
// site for traders tells of the splits at its exchange, in a feed for readers;
// Naver has what analysts expect, a share at a time.

const (
	mostListed  = 1 << 20 // 500 rows have 0.13 MB
	listedPages = 30      // all were 12
	mostFeed    = 512 << 10
	mostNotice  = 256 << 10
	mostItems   = 200
	mostRows    = 60 // funds in one announcement
	mostOutlook = 256 << 10
	mostNames   = 50
)

func (w *Web) Listings(ctx context.Context, all bool) ([]Listing, error) {
	var out []Listing
	for page := 1; page <= listedPages; page++ {
		q := url.Values{
			"reportName": {"RPT_USF10_INFO_SECURITYINFO"}, "columns": {"SECUCODE,SECURITY_NAME_ABBR,SECURITY_TYPE_CODE,LISTING_DATE,TRADE_MARKET,ISSUE_PRICE,ISSUE_NUM,CHANGE_RATE"},
			"filter": {`(LISTING_DATE>='1800-01-01')(TRADE_MARKET<>"OTCBB")`}, "sortColumns": {"LISTING_DATE,SECUCODE"}, "sortTypes": {"-1,1"},
			"pageNumber": {strconv.Itoa(page)}, "pageSize": {strconv.Itoa(pageRows)}, "source": {"INTLSECURITIES"}, "client": {"PC"},
		}
		body, err := w.securities.Get(ctx, "/securities/api/data/v1/get?"+q.Encode(), mostListed)
		if err != nil {
			return nil, err
		}
		list, pages, err := parseListings(body)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", w.securities.Name(), err)
		}
		out = append(out, list...)
		if !all || page >= pages {
			return out, nil
		}
	}
	return nil, fmt.Errorf("%s: more than %d pages of listings", w.securities.Name(), listedPages)
}

type security struct {
	Code     string   `json:"SECUCODE"`
	Name     string   `json:"SECURITY_NAME_ABBR"`
	Type     string   `json:"SECURITY_TYPE_CODE"`
	Date     string   `json:"LISTING_DATE"`
	Exchange string   `json:"TRADE_MARKET"`
	Price    *float64 `json:"ISSUE_PRICE"`
	Shares   *float64 `json:"ISSUE_NUM"`
	Change   *float64 `json:"CHANGE_RATE"`
}

var (
	securityKinds = map[string]string{"058003011": "receipt", "058003012": "unit"}
	shell         = regexp.MustCompile(`(?i)\b(acquisitions?|SPAC\w*|blank check)\b`)
)

func parseListings(body []byte) ([]Listing, int, error) {
	rows, pages, err := reportRows[security](body)
	if err != nil {
		return nil, 0, err
	}
	out := []Listing{}
	for _, x := range rows {
		code := listing.FindStringSubmatch(x.Code)
		date := day(x.Date)
		if code == nil || date == "" {
			continue
		}
		l := Listing{Symbol: "US:" + strings.ReplaceAll(code[1], "_", "-"), Name: clip(x.Name, 80), Date: date, Exchange: clip(x.Exchange, 12), Kind: securityKinds[x.Type]}
		if good(x.Price, 1e6) {
			l.Price = *x.Price
			if good(x.Shares, 1e12) {
				l.Shares = *x.Shares
			}
			if x.Change != nil && math.Abs(*x.Change) < 1e5 {
				l.First = *x.Change
			}
			l.Shell = l.Price == 10 && shell.MatchString(x.Name)
		}
		out = append(out, l)
	}
	return out, pages, nil
}

func good(v *float64, most float64) bool { return v != nil && *v > 0 && *v < most }

// reportRows are the rows of a report of Eastmoney's, and how many pages it has.
func reportRows[T any](body []byte) ([]T, int, error) {
	var r struct {
		Code   int    `json:"code"`
		Text   string `json:"message"`
		Result *struct {
			Pages int             `json:"pages"`
			Data  json.RawMessage `json:"data"`
		} `json:"result"`
	}
	if err := json.Unmarshal(body, &r); err != nil {
		return nil, 0, errUnknown
	}
	if r.Result == nil {
		if r.Code == 9201 { // nothing found
			return nil, 0, nil
		}
		return nil, 0, fmt.Errorf("answered %d %.60q", r.Code, r.Text)
	}
	list, err := fetch.List[T](r.Result.Data, 2*pageRows)
	if err != nil {
		return nil, 0, fmt.Errorf("%w: %w", errUnknown, err)
	}
	return list, r.Result.Pages, nil
}

const noticePage = "/TraderNews.aspx?id="

func (w *Web) Notices(ctx context.Context) ([]Notice, error) {
	// 105 are the corporate actions of shares.
	body, err := w.notices.Get(ctx, "/rss.aspx?feed=currentheadlines&categorylist=105", mostFeed)
	if err != nil {
		return nil, err
	}
	out, err := parseNotices(body)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", w.notices.Name(), err)
	}
	return out, nil
}

var (
	noticeTitle = regexp.MustCompile(`^(ECA\d{4}-\d{1,5})\s*-\s*(.+)$`)
	aboutSplit  = regexp.MustCompile(`(?i)\b(splits?|ratio change)\b`)
)

func parseNotices(body []byte) ([]Notice, error) {
	var r struct {
		XMLName xml.Name `xml:"rss"`
		Items   []struct {
			Title string `xml:"title"`
			At    string `xml:"pubDate"`
		} `xml:"channel>item"`
	}
	if err := xml.Unmarshal(body, &r); err != nil || len(r.Items) > mostItems {
		return nil, errUnknown
	}
	var out []Notice
	for _, x := range r.Items {
		m := noticeTitle.FindStringSubmatch(clip(x.Title, 400))
		if m == nil || !aboutSplit.MatchString(m[2]) {
			continue
		}
		out = append(out, Notice{ID: m[1], Title: m[2], Stamp: clip(x.At, 40)})
	}
	return out, nil
}

func (w *Web) Announced(ctx context.Context, n Notice) ([]Announced, error) {
	body, err := w.notices.Get(ctx, noticePage+url.QueryEscape(n.ID), mostNotice)
	if err != nil {
		return nil, err
	}
	out := parseAnnounced(n, string(body))
	if len(out) == 0 {
		return nil, fmt.Errorf("%s: %w", w.notices.Name(), fetch.Broken("no split in it"))
	}
	for i := range out {
		out[i].Notice, out[i].Link = n.ID, "https://www.nasdaqtrader.com"+noticePage+n.ID
	}
	return out, nil
}

var (
	noticeTag   = regexp.MustCompile(`<[^>]*>`)
	noticeRow   = regexp.MustCompile(`(?is)<tr\b.*?</tr>`)
	noticeCell  = regexp.MustCompile(`(?is)<t[dh]\b[^>]*>(.*?)</t[dh]>`)
	effective   = regexp.MustCompile(`(?i)effective\b[^.]{0,60}?\b(?:on|date:?)\s+(?:\w+day,?\s+)?([A-Z][a-z]+ \d{1,2}, \d{4})`)
	ratioPair   = regexp.MustCompile(`\(\s*(\d+(?:\.\d+)?)\s*[-:]\s*(\d+(?:\.\d+)?)\s*\)`)
	ratioFor    = regexp.MustCompile(`(?i)\b(\d+(?:\.\d+)?|one)[- ]for[- ](\d+(?:\.\d+)?)\b`)
	ratioBare   = regexp.MustCompile(`^(\d+(?:\.\d+)?)\s*(?:[-:]|for)\s*(\d+(?:\.\d+)?)$`)
	codeInTitle = regexp.MustCompile(`\(([A-Z]{1,5}(?:\.[A-Z])?)\)`)
	codeAlone   = regexp.MustCompile(`^[A-Z]{1,5}(?:\.[A-Z])?$`)
	codeAfter   = regexp.MustCompile(`New Symbol:\s*([A-Z]{1,5}(?:\.[A-Z])?)\b`)
	nameBefore  = regexp.MustCompile(`(?i)^.*\b(?:for|splits? of)\s+(.+?)\s*\([A-Z.]{1,7}\)`) // after the last "for"
	comma       = regexp.MustCompile(`\b\d{1,3}(?:,\d{3})+\b`)
)

func plainText(s string) string {
	return strings.Join(strings.Fields(html.UnescapeString(noticeTag.ReplaceAllString(s, " "))), " ")
}

// parseAnnounced reads the text of an announcement: written for people, in a
// few forms that come again and again. A split without its day is none; one
// whose ratio is not certain is told without it.
func parseAnnounced(n Notice, page string) []Announced {
	_, text, ok := strings.Cut(page, "newscontentbox2")
	if !ok {
		return nil
	}
	if _, after, found := strings.Cut(text, ">"); found {
		text = after
	}
	text, _, _ = strings.Cut(text, "register as a market maker")
	words := plainText(text)
	m := effective.FindStringSubmatch(words)
	if m == nil {
		return nil
	}
	at, err := time.Parse("January 2, 2006", m[1])
	if err != nil {
		return nil
	}
	date := at.Format(time.DateOnly)
	reverse := strings.Contains(strings.ToLower(n.Title+" "+words), "reverse")

	// Several funds stand in a table: code, name, ratio and other numbers.
	var out []Announced
	for _, row := range noticeRow.FindAllString(text, mostRows) {
		var cells []string
		for _, c := range noticeCell.FindAllStringSubmatch(row, 8) {
			cells = append(cells, plainText(c[1]))
		}
		if len(cells) < 3 || !codeAlone.MatchString(cells[0]) {
			continue
		}
		for _, c := range cells[2:] {
			if r := ratioBare.FindStringSubmatch(c); r != nil {
				out = append(out, Announced{Symbol: usSymbol(cells[0]), Name: clip(cells[1], 80), Date: date, Ratio: ratioOf(r[1], r[2], reverse)})
				break
			}
		}
	}
	if len(out) > 0 {
		return out
	}
	codes := codeInTitle.FindAllStringSubmatch(n.Title, -1)
	if len(codes) == 0 {
		return nil
	}
	code := codes[len(codes)-1][1]
	a := Announced{Symbol: usSymbol(code), Date: date}
	if x := nameBefore.FindStringSubmatch(n.Title); x != nil {
		a.Name = clip(x[1], 80)
	}
	numbers := comma.ReplaceAllStringFunc(words, func(s string) string { return strings.ReplaceAll(s, ",", "") })
	if r := cmp.Or(first(ratioPair, numbers), first(ratioFor, numbers)); r != nil {
		a.Ratio = ratioOf(r[1], r[2], reverse)
	}
	if to := codeAfter.FindStringSubmatch(words); to != nil && to[1] != code {
		a.To = usSymbol(to[1])
	}
	return []Announced{a}
}

func first(re *regexp.Regexp, s string) *[3]string {
	m := re.FindStringSubmatch(s)
	if m == nil {
		return nil
	}
	return &[3]string{m[0], strings.Replace(strings.ToLower(m[1]), "one", "1", 1), m[2]}
}

func usSymbol(code string) string { return "US:" + strings.ReplaceAll(code, ".", "-") }

// ratioOf is new shares for old ones, "" when that is not what the text calls
// the split.
func ratioOf(a, b string, reverse bool) string {
	n, err := strconv.ParseFloat(a, 64)
	o, err2 := strconv.ParseFloat(b, 64)
	if err != nil || err2 != nil || n <= 0 || o <= 0 || n == o || (n < o) != reverse || max(n/o, o/n) > 1e5 {
		return ""
	}
	return strconv.FormatFloat(n, 'f', -1, 64) + ":" + strconv.FormatFloat(o, 'f', -1, 64)
}

func (w *Web) Outlook(ctx context.Context, symbol string) (*Outlook, error) {
	code := strings.TrimPrefix(symbol, "US:")
	w.mu.Lock()
	of, known := w.codes[code]
	w.mu.Unlock()
	if !known {
		stem, _, _ := strings.Cut(code, "-")
		body, err := w.names.Get(ctx, "/ac?q="+url.QueryEscape(stem)+"&target=worldstock", mostOutlook)
		if err != nil {
			return nil, err
		}
		if of, err = parseNames(body, code); err != nil {
			return nil, fmt.Errorf("%s: %w", w.names.Name(), err)
		}
		w.mu.Lock()
		if w.codes == nil || len(w.codes) > mostOutlooks {
			w.codes = map[string]string{}
		}
		w.codes[code] = of
		w.mu.Unlock()
	}
	if of == "" { // it has no such share
		return nil, nil
	}
	body, err := w.expected.Get(ctx, "/stock/"+url.PathEscape(of)+"/integration", mostOutlook)
	if err != nil {
		return nil, err
	}
	out, err := parseOutlook(body, of)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", w.expected.Name(), err)
	}
	return out, nil
}

var reuters = regexp.MustCompile(`^[A-Za-z0-9_]{1,12}(\.[A-Z]{1,2})?$`)

// parseNames finds the source's own code of a share, "AAPL.O" of AAPL, "" when
// it has none.
func parseNames(body []byte, code string) (string, error) {
	var r struct {
		Items json.RawMessage `json:"items"`
	}
	if json.Unmarshal(body, &r) != nil || r.Items == nil {
		return "", errUnknown
	}
	list, err := fetch.List[struct {
		Code     string `json:"code"`
		Of       string `json:"reutersCode"`
		Nation   string `json:"nationCode"`
		Category string `json:"category"`
	}](r.Items, mostNames)
	if err != nil {
		return "", errUnknown
	}
	bare := strings.NewReplacer(" ", "", ".", "", "-", "", "/", "", "_", "")
	for _, x := range list {
		if x.Nation == "USA" && x.Category == "stock" && bare.Replace(x.Code) == bare.Replace(code) && reuters.MatchString(x.Of) {
			return x.Of, nil
		}
	}
	return "", nil
}

func parseOutlook(body []byte, of string) (*Outlook, error) {
	var r struct {
		Info *struct {
			Of       string `json:"reutersCode"`
			Date     string `json:"createDate"`
			Rating   string `json:"recommMean"`
			Mean     string `json:"priceTargetMean"`
			High     string `json:"priceTargetHigh"`
			Low      string `json:"priceTargetLow"`
			Currency struct {
				Code string `json:"code"`
			} `json:"currencyType"`
		} `json:"consensusInfo"`
	}
	if json.Unmarshal(body, &r) != nil {
		return nil, errUnknown
	}
	x := r.Info
	if x == nil || x.Date == "" || x.Mean == "" {
		return nil, nil
	}
	num := func(s string) float64 {
		v, err := strconv.ParseFloat(strings.ReplaceAll(s, ",", ""), 64)
		if err != nil || math.IsNaN(v) || v < 0 || v > 1e9 {
			return 0
		}
		return v
	}
	out := Outlook{Date: day(x.Date), Low: num(x.Low), Mean: num(x.Mean), High: num(x.High), Rating: num(x.Rating), Currency: clip(x.Currency.Code, 3)}
	if x.Of != of || out.Date == "" || out.Low <= 0 || out.Low > out.Mean || out.Mean > out.High {
		return nil, fetch.Broken("not the forecasts that are known")
	}
	if out.Rating < 1 || out.Rating > 5 {
		out.Rating = 0
	}
	return &out, nil
}

package calendar

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"chartwick/internal/fetch"
)

// Web asks Wallstreetcn for the figures, ForexFactory's file of the week when
// that fails, and Eastmoney for the dividends. None of them has terms for it
// that we found; see docs/DATA-SOURCES.md.
type Web struct {
	economic, week, dividends *fetch.Host
	// see web_lists.go
	securities, notices, names, expected *fetch.Host

	mu    sync.Mutex
	codes map[string]string // of the shares at expected, "" for none
}

// NewWeb is the real source.
func NewWeb() *Web {
	// These rest longer with every refusal in a row.
	at := func(base string, pause time.Duration) *fetch.Host {
		h := fetch.New(base, pause, time.Hour)
		h.Most = 12 * time.Hour
		return h
	}
	return &Web{
		economic:  fetch.New("https://api-one-wscn.awtmt.com", 4*time.Second, time.Hour),
		week:      fetch.New("https://nfs.faireconomy.media", 5*time.Minute, 3*time.Hour),
		dividends: fetch.New("https://datacenter-web.eastmoney.com", 3*time.Second, time.Hour),

		securities: at("https://datacenter.eastmoney.com", 3*time.Second),
		notices:    at("https://www.nasdaqtrader.com", 5*time.Second),
		names:      at("https://ac.stock.naver.com", 3*time.Second),
		expected:   at("https://api.stock.naver.com", 3*time.Second),
	}
}

const (
	mostEconomic  = 3 << 20 // a month has 0.5 MB
	mostWeek      = 256 << 10
	mostDividends = 1 << 20 // 500 rows have 0.2 MB
	mostEvents    = 5000
	pageRows      = 500
	mostPages     = 10 // a week back and all to come were 4
)

func (w *Web) Economic(ctx context.Context, from, to time.Time) ([]Event, error) {
	body, err := w.economic.Get(ctx, fmt.Sprintf("/apiv1/finance/macrodatas?start=%d&end=%d", from.Unix(), to.Unix()), mostEconomic)
	if err != nil {
		return nil, err
	}
	out, err := parseEconomic(body)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", w.economic.Name(), err)
	}
	return out, nil
}

// clip is a word of a source as it can be shown.
func clip(s string, most int) string {
	s = strings.Join(strings.FieldsFunc(s, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }), " ")
	if r := []rune(s); len(r) > most {
		s = string(r[:most])
	}
	return s
}

var (
	unitAtEnd = regexp.MustCompile(`[(（][^()（）]{1,6}[)）]$`)
	stages    = map[string]string{"初值": "first", "修正值": "second", "终值": "final"}
	periods   = map[string]string{"周": "week", "月": "month", "季": "quarter"}
)

type figure struct {
	ID       int64  `json:"id"`
	At       int64  `json:"public_date"`
	Of       string `json:"observation_date"`
	Key      string `json:"wscn_ticker"`
	Country  string `json:"country"`
	Title    string `json:"title"`
	Name     string `json:"event"`
	Unit     string `json:"unit"`
	Level    int    `json:"importance"`
	Actual   string `json:"actual"`
	Forecast string `json:"forecast"`
	Previous string `json:"previous"`
	Revised  string `json:"revised"`
	Period   string `json:"period"`
	Kind     string `json:"calendar_type"`
	Deleted  int64  `json:"deleted_at"`
}

var errUnknown = errors.New("not the answer that is known")

func parseEconomic(body []byte) ([]Event, error) {
	var r struct {
		Code int    `json:"code"`
		Text string `json:"message"`
		Data struct {
			Items json.RawMessage `json:"items"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &r); err != nil {
		return nil, errUnknown
	}
	if r.Code != 20000 || r.Data.Items == nil {
		return nil, fmt.Errorf("answered %d %.60q", r.Code, r.Text)
	}
	list, err := fetch.List[figure](r.Data.Items, mostEvents)
	if err != nil {
		return nil, fmt.Errorf("%w: %w", errUnknown, err)
	}
	out := []Event{}
	for _, x := range list {
		// The others are speeches, conferences and news.
		if x.Kind != "FD" || x.Deleted != 0 || x.At <= 0 || x.ID <= 0 {
			continue
		}
		title := clip(x.Title, 120)
		name := clip(cmp.Or(x.Name, x.Title), 80)
		e := Event{
			ID: strconv.FormatInt(x.ID, 10), At: x.At, Country: countries[strings.TrimSpace(x.Country)], Title: title, Name: name,
			Period: periods[x.Period], Level: min(max(x.Level, 1), 3), Topic: topicOf(name), Unit: clip(x.Unit, 12),
			Actual: clip(x.Actual, 24), Forecast: clip(x.Forecast, 24), Previous: clip(x.Previous, 24), Revised: clip(x.Revised, 24),
		}
		if IsSeries(x.Key) {
			e.Key = x.Key
		}
		if _, err := time.Parse(time.DateOnly, x.Of); err == nil {
			e.Of = x.Of
		}
		end := unitAtEnd.ReplaceAllString(title, "")
		for word, stage := range stages {
			if strings.HasSuffix(end, word) {
				e.Stage = stage
			}
		}
		out = append(out, e)
	}
	return out, nil
}

func (w *Web) ThisWeek(ctx context.Context) ([]Event, error) {
	body, err := w.week.Get(ctx, "/ff_calendar_thisweek.json", mostWeek)
	if err != nil {
		return nil, err
	}
	out, err := parseWeek(body)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", w.week.Name(), err)
	}
	return out, nil
}

type weekFigure struct {
	Title    string    `json:"title"`
	Currency string    `json:"country"`
	At       time.Time `json:"date"`
	Impact   string    `json:"impact"`
	Forecast string    `json:"forecast"`
	Previous string    `json:"previous"`
}

func parseWeek(body []byte) ([]Event, error) {
	list, err := fetch.List[weekFigure](body, mostEvents)
	if err != nil { // it answers with a page when it refuses
		return nil, errUnknown
	}
	levels := map[string]int{"Low": 1, "Medium": 2, "High": 3}
	out := []Event{}
	for _, x := range list {
		title := clip(x.Title, 120)
		if levels[x.Impact] == 0 || title == "" || x.At.Unix() <= 0 { // holidays have no time
			continue
		}
		h := fnv.New64a()
		fmt.Fprint(h, x.Currency, title, x.At.Unix())
		out = append(out, Event{
			ID: "ff" + strconv.FormatUint(h.Sum64(), 36), At: x.At.Unix(), Country: currencies[x.Currency], Title: title, Name: title,
			Level: levels[x.Impact], Topic: topicOf(title), Forecast: clip(x.Forecast, 24), Previous: clip(x.Previous, 24),
		})
	}
	return out, nil
}

func (w *Web) Dividends(ctx context.Context, from string, part func([]Dividend)) ([]Dividend, error) {
	var out []Dividend
	for page := 1; page <= mostPages; page++ {
		q := url.Values{
			"reportName": {"RPT_USF10_INFO_DIVIDEND"}, "columns": {"SECUCODE,SECURITY_NAME_ABBR,ASSIGN_TYPE,ASSIGN_PERIOD,NOTICE_DATE,PLAN_EXPLAIN,EQUITY_RECORD_DATE,BONUS_PAY_DATE,EX_DIVIDEND_DATE"},
			"filter": {"(EX_DIVIDEND_DATE>='" + from + "')"}, "sortColumns": {"EX_DIVIDEND_DATE,SECUCODE"}, "sortTypes": {"1,1"},
			"pageNumber": {strconv.Itoa(page)}, "pageSize": {strconv.Itoa(pageRows)}, "source": {"WEB"}, "client": {"WEB"},
		}
		body, err := w.dividends.Get(ctx, "/api/data/v1/get?"+q.Encode(), mostDividends)
		if err != nil {
			return nil, err
		}
		list, pages, err := parseDividends(body)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", w.dividends.Name(), err)
		}
		out = append(out, list...)
		if page >= pages {
			return out, nil
		}
		part(out)
	}
	return nil, fmt.Errorf("%s: more than %d pages of dividends", w.dividends.Name(), mostPages)
}

var (
	planned = regexp.MustCompile(`^每(\d+)(?:股|份[^派]*)派([\d.]+)(美元|加元|欧元|英镑|港元|日元|人民币|澳元|瑞士法郎)`)
	money   = map[string]string{"美元": "USD", "加元": "CAD", "欧元": "EUR", "英镑": "GBP", "港元": "HKD", "日元": "JPY", "人民币": "CNY", "澳元": "AUD", "瑞士法郎": "CHF"}
	often   = map[string]int{"月度": 12, "季度": 4, "半年度": 2, "年度": 1}
	paying  = regexp.MustCompile(`(月度|季度|半年度|年度)分配$`)
	// O is Nasdaq, N New York, A the smaller ones; the others are traded over
	// the counter.
	listing = regexp.MustCompile(`^([A-Z]{1,5}(?:_[A-Z]{1,2})?)\.[ONA]$`)
)

type plan struct {
	Code     string `json:"SECUCODE"`
	Name     string `json:"SECURITY_NAME_ABBR"`
	Kind     string `json:"ASSIGN_TYPE"`
	Period   string `json:"ASSIGN_PERIOD"`
	Declared string `json:"NOTICE_DATE"`
	Plan     string `json:"PLAN_EXPLAIN"`
	Record   string `json:"EQUITY_RECORD_DATE"`
	Paid     string `json:"BONUS_PAY_DATE"`
	Ex       string `json:"EX_DIVIDEND_DATE"`
}

func parseDividends(body []byte) (list []Dividend, pages int, err error) {
	plans, pages, err := reportRows[plan](body)
	if err != nil {
		return nil, 0, err
	}
	for _, x := range plans {
		code := listing.FindStringSubmatch(x.Code)
		ex := day(x.Ex)
		if code == nil || ex == "" {
			continue
		}
		d := Dividend{
			Symbol: "US:" + strings.ReplaceAll(code[1], "_", "-"), Name: clip(x.Name, 80), Ex: ex,
			Declared: near(day(x.Declared), ex, -400, 7), Record: near(day(x.Record), ex, -7, 30), Paid: near(day(x.Paid), ex, 0, 400),
			Special: strings.HasPrefix(x.Kind, "Special"),
		}
		if m := planned.FindStringSubmatch(x.Plan); m != nil {
			per, _ := strconv.ParseFloat(m[1], 64)
			sum, _ := strconv.ParseFloat(m[2], 64)
			if per > 0 && sum > 0 && sum < 1e6 {
				d.Amount, d.Currency = sum/per, money[m[3]]
			}
		}
		if m := paying.FindStringSubmatch(x.Period); m != nil && !d.Special {
			d.Yearly = often[m[1]]
		}
		if !slices.Contains(list, d) {
			list = append(list, d)
		}
	}
	return list, pages, nil
}

func day(s string) string {
	s, _, _ = strings.Cut(s, " ")
	if _, err := time.Parse(time.DateOnly, s); err != nil {
		return ""
	}
	return s
}

// near is date when it is so many days before or after another, "" for what
// can only be a slip of the source's.
func near(date, of string, least, most int) string {
	a, err := time.Parse(time.DateOnly, date)
	b, err2 := time.Parse(time.DateOnly, of)
	if days := int(a.Sub(b).Hours() / 24); err != nil || err2 != nil || days < least || days > most {
		return ""
	}
	return date
}

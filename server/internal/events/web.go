package events

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"candle/market"

	"chartwick/internal/fetch"
	"chartwick/internal/large"
	"chartwick/internal/provider"
)

const (
	userAgent = "chartwick/1.0"
	maxReply  = 2 << 20
	maxFiled  = 8 << 20       // a year of a bank's filings are 5 MB
	hostPause = time.Second   // between two requests to one host
	hostRest  = 3 * time.Hour // for a host that refuses, twice as long each time
	mostRest  = 24 * time.Hour
	timeout   = 12 * time.Second
	stuck     = 5 * time.Second // then another address of the source is asked
	mostTimes = 20              // what Yahoo has for a day, of what Nasdaq has: a special dividend is seldom more
)

// Web asks Nasdaq's public pages for the earnings and dividends of US stocks
// and Yahoo's chart for their splits and for the dividends Nasdaq lacks. Some
// addresses get no answer from either: then the SEC's filings have the past
// earnings, and Sina's price factors the dividends and splits.
type Web struct {
	HTTP          *http.Client
	Nasdaq, Yahoo string // base addresses, for tests
	SEC           string
	// Actions are the dividends and splits without Nasdaq and Yahoo.
	Actions func(ctx context.Context, symbol string) ([]market.Action, error)
	// Once is the same for one who asks for a stock once a month: nothing of
	// the answer stays in memory. Nil for Actions.
	Once func(ctx context.Context, symbol string) ([]market.Action, error)
	// Count asks the company's filings what divisions did to its shares; may
	// be nil.
	Count func(ctx context.Context, symbol string, list []Division) Counted
	pause time.Duration
	rest  time.Duration

	mu   sync.Mutex
	turn map[string]*fetch.Turns // by host
	down map[string]time.Time    // until when one that refused is left alone
	no   map[string]int          // how often it refused, one time after the other
}

var (
	errNotFound = errors.New("not found")
	errResting  = errors.New("refused lately")
)

// NewWeb is the real source.
func NewWeb() *Web {
	c := &http.Client{Transport: provider.Limited{Next: provider.NewSteady(http.DefaultTransport.(*http.Transport).Clone(), stuck)}, Timeout: timeout, CheckRedirect: fetch.SameHost}
	return &Web{
		HTTP: c, Actions: market.NewBackup(c).Actions,
		Once: func(ctx context.Context, symbol string) ([]market.Action, error) {
			return market.NewBackup(c).Actions(ctx, symbol)
		},
		Nasdaq: "https://api.nasdaq.com", Yahoo: "https://query1.finance.yahoo.com",
		SEC:   "https://data.sec.gov",
		pause: hostPause, rest: hostRest, turn: map[string]*fetch.Turns{}, down: map[string]time.Time{}, no: map[string]int{},
	}
}

func (w *Web) Covers(symbol string) bool {
	return market.IsUSStock(symbol) && !strings.ContainsAny(symbol, "/*+^()")
}

// wait keeps the requests to a host apart.
func (w *Web) wait(ctx context.Context, host string) error {
	w.mu.Lock()
	t := w.turn[host]
	if t == nil {
		t = fetch.NewTurns()
		w.turn[host] = t
	}
	w.mu.Unlock()
	return t.Wait(ctx, w.pause)
}

// get reads one address, and leaves its host alone for a while when that does
// not answer, and longer each time when it refuses.
func (w *Web) get(ctx context.Context, address string, into any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return err
	}
	host := req.URL.Host
	w.mu.Lock()
	resting := time.Now().Before(w.down[host])
	w.mu.Unlock()
	if resting {
		return fmt.Errorf("%s: %w", host, errResting)
	}
	failed, err := w.ask(req, into)
	w.mu.Lock()
	defer w.mu.Unlock()
	switch {
	case !failed:
		if !errors.Is(err, errNotFound) && !errors.As(err, new(fetch.Status)) && ctx.Err() == nil {
			delete(w.no, host)
		}
	case ctx.Err() == nil && w.rest > 0:
		long := w.rest
		if refuses(err) {
			long = min(w.rest<<min(w.no[host], 10), mostRest)
			w.no[host]++
		}
		w.down[host] = time.Now().Add(long)
	}
	return err
}

// refuses is whether err is a host's no, and not a line that is down.
func refuses(err error) bool {
	for _, no := range []error{fetch.ErrElsewhere, fetch.Status(http.StatusForbidden), fetch.Status(http.StatusTooManyRequests), fetch.Status(http.StatusBadGateway)} {
		if errors.Is(err, no) {
			return true
		}
	}
	return false
}

func (w *Web) ask(req *http.Request, into any) (failed bool, err error) {
	ctx := req.Context()
	if err := w.wait(ctx, req.URL.Host); err != nil {
		return false, err
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Accept", "application/json")
	resp, err := w.HTTP.Do(req)
	if err != nil {
		return true, err
	}
	defer resp.Body.Close()
	switch s := resp.StatusCode; {
	case s == http.StatusNotFound:
		return false, fmt.Errorf("%s: %w", req.URL.Host, errNotFound)
	case s != http.StatusOK:
		err := fmt.Errorf("%s: %w", req.URL.Host, fetch.Status(s))
		return refuses(err), err
	}
	var read func(io.Reader) error
	long := int64(maxFiled)
	switch v := into.(type) {
	case *submissions:
		read = v.read
	case *yahooReply:
		read, long = v.read, maxDays
	}
	if read != nil {
		done, err := large.Turn(ctx)
		if err != nil {
			return false, err
		}
		defer done()
		body := &io.LimitedReader{R: resp.Body, N: long}
		if err := read(body); err != nil {
			return false, fmt.Errorf("%s: %w, %d bytes left", req.URL.Host, err, body.N)
		}
		return false, nil
	}
	const most = maxReply
	data, err := io.ReadAll(io.LimitReader(resp.Body, most+1))
	if err != nil {
		return true, err
	}
	if int64(len(data)) > most {
		return false, fmt.Errorf("%s: the answer is longer than %d bytes", req.URL.Host, most)
	}
	return false, json.Unmarshal(data, into)
}

func (w *Web) Events(ctx context.Context, symbol string) (Found, error) {
	code := strings.TrimPrefix(symbol, "US:")
	nasdaq := url.PathEscape(strings.ReplaceAll(code, "-", ".")) // BRK.B there
	var f Found
	var errs []error
	add := func(source string, got []Event) {
		got = newest(got, mostEvents, func(e Event) string { return e.Date })
		f.Events = append(f.Events, got...)
		if len(got) > 0 && !slices.Contains(f.Sources, source) {
			f.Sources = append(f.Sources, source)
		}
	}

	var surprise surpriseReply
	err := w.get(ctx, w.Nasdaq+"/api/company/"+nasdaq+"/earnings-surprise", &surprise)
	add("Nasdaq", surprise.events())
	if err == nil && len(surprise.events()) > 0 { // funds have none to come either
		var next nextReply
		if err := w.get(ctx, w.Nasdaq+"/api/analyst/"+nasdaq+"/earnings-date", &next); err != nil {
			errs = append(errs, err)
		}
		add("Nasdaq", next.events())
	}
	if err != nil {
		got, serr := w.secEarnings(ctx, code)
		add("SEC", got)
		switch {
		case serr == nil:
			f.Lacks = append(f.Lacks, "estimates")
		case errors.Is(serr, errNotFiled): // a fund, a foreign company: asking again changes nothing
			f.Lacks = append(f.Lacks, "earnings")
		default:
			f.Lacks = append(f.Lacks, "earnings")
			errs = append(errs, err, serr)
		}
	}

	var div dividendReply
	derr := w.get(ctx, w.Nasdaq+"/api/quote/"+nasdaq+"/dividends?assetclass=stocks", &div)
	dividends := div.events()
	add("Nasdaq", dividends)
	var y yahooReply
	yerr := w.get(ctx, w.yahooDays(code), &y)
	if yerr == nil {
		splits, all := y.events()
		all = newest(all, mostEvents, func(e Event) string { return e.Date })
		add("Yahoo Finance", append(splits, lacking(dividends, all)...))
		f.Whole = len(all) > 0
		settle(f.Events, all)
		f.Counted = w.count(ctx, symbol, f.Events)
		perShare(f.Events, all, f.Counted)
		return f, errors.Join(errs...) // it has the dividends too
	}
	actions, aerr := w.Actions(ctx, symbol)
	add("Sina", actionEvents(actions, len(dividends) == 0))
	f.Counted = w.count(ctx, symbol, f.Events)
	perShare(f.Events, nil, f.Counted)
	if aerr != nil {
		f.Lacks = append(f.Lacks, "splits")
		if derr != nil {
			f.Lacks = append(f.Lacks, "dividends")
		}
		if !errors.Is(aerr, market.ErrBackupNone) { // or asking again changes nothing
			errs = append(errs, derr, yerr, aerr)
		}
	}
	return f, errors.Join(errs...)
}

// count asks for the shares only where a ratio leaves them open.
func (w *Web) count(ctx context.Context, symbol string, list []Event) Counted {
	all := divisions(list)
	if w.Count == nil || !slices.ContainsFunc(all, Division.mixed) {
		return nil
	}
	return w.Count(ctx, symbol, all)
}

func actionEvents(list []market.Action, dividends bool) []Event {
	var out []Event
	for _, a := range list {
		switch {
		case a.New > 0 && a.Old > 0:
			out = append(out, Event{Kind: Split, Date: a.Date, Ratio: fmt.Sprintf("%d:%d", a.New, a.Old), Source: "Sina"})
		case dividends && a.Dividend > 0:
			e := Event{Kind: Dividend, Date: a.Date, Amount: a.Dividend, Currency: "USD", Source: "Sina",
				Declared: a.Declared, Record: a.Record, Paid: a.Paid}
			if a.Unsure { // rather no amount than twice the right one
				e.Amount, e.Currency = 0, ""
			}
			out = append(out, e)
		}
	}
	return out
}

type surpriseReply struct {
	Data *struct {
		Table *struct {
			Rows []struct {
				Quarter  string `json:"fiscalQtrEnd"`
				Date     string `json:"dateReported"`
				EPS      any    `json:"eps"`
				Forecast any    `json:"consensusForecast"`
				Surprise any    `json:"percentageSurprise"`
			} `json:"rows"`
		} `json:"earningsSurpriseTable"`
	} `json:"data"`
}

func (r *surpriseReply) events() []Event {
	var out []Event
	if r.Data == nil || r.Data.Table == nil {
		return nil
	}
	for _, x := range r.Data.Table.Rows {
		if d := usDate(x.Date); d != "" {
			out = append(out, Event{Kind: Earnings, Date: d, Period: clip(x.Quarter), EPS: num(x.EPS), Forecast: num(x.Forecast), Surprise: num(x.Surprise)})
		}
	}
	return out
}

// nextReply is a page's text; the date and the forecast are all it says.
type nextReply struct {
	Data *struct {
		Text         string `json:"reportText"`
		Announcement string `json:"announcement"`
	} `json:"data"`
}

var (
	announced   = regexp.MustCompile(`: ([A-Z][a-z]{2} \d{1,2}, \d{4})$`)
	forecastEPS = regexp.MustCompile(`consensus EPS forecast for the quarter is \$?(-?\$?[\d.]*\d)`)
)

func (r *nextReply) events() []Event {
	if r.Data == nil {
		return nil
	}
	m := announced.FindStringSubmatch(strings.TrimSpace(r.Data.Announcement))
	if m == nil {
		return nil
	}
	at, err := time.Parse("Jan 2, 2006", m[1])
	if err != nil {
		return nil
	}
	e := Event{Kind: Earnings, Date: at.Format(time.DateOnly), Expected: true}
	if f := forecastEPS.FindStringSubmatch(r.Data.Text); f != nil {
		e.Forecast = num(f[1])
	}
	return []Event{e}
}

type dividendReply struct {
	Data *struct {
		Dividends *struct {
			Rows []struct {
				Ex       string `json:"exOrEffDate"`
				Type     string `json:"type"`
				Amount   string `json:"amount"`
				Declared string `json:"declarationDate"`
				Record   string `json:"recordDate"`
				Paid     string `json:"paymentDate"`
				Currency string `json:"currency"`
			} `json:"rows"`
		} `json:"dividends"`
	} `json:"data"`
}

func (r *dividendReply) events() []Event {
	var out []Event
	if r.Data == nil || r.Data.Dividends == nil {
		return nil
	}
	for _, x := range r.Data.Dividends.Rows {
		d, amount := usDate(x.Ex), num(x.Amount)
		if d == "" || amount == nil || *amount <= 0 || strings.Contains(x.Amount, "%") { // "5%" is paid in shares
			continue
		}
		e := Event{
			Kind: Dividend, Date: d, Amount: *amount, Currency: clip(x.Currency),
			Declared: usDate(x.Declared), Record: usDate(x.Record), Paid: usDate(x.Paid),
		}
		at := slices.IndexFunc(out, func(o Event) bool {
			return o.Date == d && (o.Currency == e.Currency || o.Currency == "" || e.Currency == "")
		})
		if at < 0 {
			out = append(out, e)
			continue
		}
		if out[at].rows == nil {
			out[at].rows = []Event{out[at]}
		}
		out[at].rows = append(out[at].rows, e)
	}
	for i := range out {
		if rows := out[i].rows; rows != nil {
			out[i] = together(rows)
			out[i].rows = rows
		}
	}
	return out
}

// together makes one event of the rows of a day: a special dividend can share
// the ex-date of the usual one. Rows of one amount count once, whatever else
// they differ in, as one may be told twice, corrected. If they were two, too
// little can be entered by hand, but money that was never paid would go
// unnoticed. The later day of payment counts.
func together(rows []Event) Event {
	e := rows[0]
	for i, x := range rows[1:] {
		if !slices.ContainsFunc(rows[:i+1], func(o Event) bool { return o.Amount == x.Amount }) {
			e.Amount = tidy(e.Amount + x.Amount)
		}
		e.Currency, e.Declared, e.Record, e.Paid = cmp.Or(e.Currency, x.Currency), cmp.Or(e.Declared, x.Declared), cmp.Or(e.Record, x.Record), max(e.Paid, x.Paid)
	}
	return e
}

// settle has Yahoo, which has one sum for a day, judge the amounts of the days
// it knows: a row that says the same is the whole of the day, else those that
// differ are, or all of them. If none of it fits, or the only row has less than
// the sum, a row is missing or told in a way not thought of: then it is the sum.
// Only a single row that has more stays as it is, and is not confirmed. The same
// where the sum is that of the shares before a split and the rows are not, and
// where it is beyond belief. For a day that Yahoo has one day beside, its sum
// only says which of the rows is right.
func settle(list, yahoo []Event) {
	splits := divisions(list)
	for i := range list {
		e, rows := &list[i], list[i].rows
		e.rows = nil
		at := slices.IndexFunc(yahoo, func(o Event) bool { return o.Kind == e.Kind && o.Date == e.Date && o.Amount > 0 })
		beside := at < 0
		if beside {
			at = slices.IndexFunc(yahoo, func(o Event) bool {
				off := daysBetween(o.Date, e.Date)
				return o.Kind == e.Kind && o.Amount > 0 && (off == 1 || off == -1) &&
					!slices.ContainsFunc(list, func(x Event) bool { return x.Kind == o.Kind && x.Date == o.Date })
			})
		}
		if e.Kind != Dividend || at < 0 || e.Currency != "" && yahoo[at].Currency != "" && !strings.EqualFold(e.Currency, yahoo[at].Currency) {
			continue
		}
		if rows == nil {
			rows = []Event{*e}
		}
		sum, all := yahoo[at].Amount, 0.0
		for _, x := range rows {
			all += x.Amount
		}
		// Nasdaq may have it as it was paid, before a split; perShare sees to that.
		_, prices, _ := Counted(nil).since(splits, e.Date)
		amount := e.Amount
		if apart(amount/prices, sum) < apart(amount, sum) {
			amount /= prices
		}
		is := func(v float64) bool { return apart(v, sum) < 0.002 || apart(v, sum*prices) < 0.002 }
		one := slices.IndexFunc(rows, func(x Event) bool { return is(x.Amount) })
		switch {
		case one >= 0:
			told := rows[one].Amount
			*e = together(slices.DeleteFunc(rows, func(x Event) bool { return x.Amount != told }))
		case is(e.Amount):
		case is(all):
			e.Amount = tidy(all)
		case beside || sum > mostTimes*max(all, all/prices):
			continue
		case prices != 1 && (apart(e.Amount*prices, sum) < 0.002 || apart(all*prices, sum) < 0.002): // Yahoo's is still of the old shares
			continue
		case len(rows) > 1 || sum > amount:
			e.Amount = sum
		default:
			continue
		}
		e.Confirmed = true
	}
}

func short(v float64) string { return strconv.FormatFloat(v, 'f', -1, 64) }

// usDate turns "11/2/2026" into 2026-11-02, and "N/A" into "".
func usDate(s string) string {
	at, err := time.Parse("1/2/2006", strings.TrimSpace(s))
	if err != nil {
		return ""
	}
	return at.Format(time.DateOnly)
}

// num reads 2.05, "2.05", "$0.27" and "(0.12)"; nil for "N/A".
func num(v any) *float64 {
	var f float64
	switch x := v.(type) {
	case float64:
		f = x
	case string:
		s := strings.NewReplacer("$", "", ",", "", "%", "").Replace(strings.TrimSpace(x))
		if in, ok := strings.CutPrefix(s, "("); ok {
			s = "-" + strings.TrimSuffix(in, ")")
		}
		p, err := strconv.ParseFloat(s, 64)
		if err != nil {
			return nil
		}
		f = p
	default:
		return nil
	}
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return nil
	}
	return &f
}

func clip(s string) string {
	s = strings.TrimSpace(s)
	return s[:min(len(s), 24)]
}

package market

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Sina counts some dividends that are not the regular ones two or three times
// (Costco's $30 of 24 November 2026 as $60, three of Main Street Capital's in
// 2026) and has one that nobody else knows (Wynn, 15 May 2026). Every price
// before is wrong by as much. So its dividends are held against Eastmoney's
// report, and where the two differ against Tencent's days: what two of the
// three say is taken. Others it lacks for days, or for good: QQQ's of 21 December
// 2026 and TQQQ's of the 23rd were not there on the 24th. Those that both others
// have are put in. The report alone is not enough, it lists only one of two
// dividends of the same day (Progressive's in January).

const (
	dividendReport = "https://datacenter-web.eastmoney.com/api/data/v1/get"
	appUA          = "chartwick/1.0"
	tencentDays    = 640 // the most days of a US stock Tencent gives at once
	// dividendsMost bounds both answers, which have some 100 KB: a row of the report
	// can be three bytes, and is a hundred in memory.
	dividendsMost = 1 << 20
)

func (b Backup) dividendAnswer(ctx context.Context, u string) ([]byte, error) {
	body, err := b.getAs(ctx, u, "", appUA)
	if err == nil && len(body) > dividendsMost {
		return nil, fmt.Errorf("dividends: an answer of %d bytes", len(body))
	}
	return body, err
}

// A paidDividend is one as a second source has it.
type paidDividend struct {
	amount                 float64 // a share
	declared, record, paid string  // YYYY-MM-DD, "" where not known
}

// settled holds Sina's factors against the other sources and returns them with
// the wrong dividends put right and the uncertain ones marked. It is false when
// a source that is needed did not answer, so that it is worth asking again.
func (b Backup) settled(ctx context.Context, code string, factors []sinaQfqFactor) ([]sinaQfqFactor, bool) {
	out := slices.Clone(factors)
	list := dividendsOf(out)
	if len(list) == 0 {
		return out, true
	}
	report, listing, err := b.reportedDividends(ctx, code)
	var differ []sinaDividend
	for _, d := range list {
		r, ok := report[d.date]
		if ok && sameDividend(r.amount, d.amount) {
			out[d.i].of = &r
			continue
		}
		differ = append(differ, d)
	}
	if err != nil || len(report) == 0 { // no second opinion: only what looks odd is in doubt
		for _, d := range list {
			out[d.i].unsure = d.special
		}
		return out, err == nil
	}
	since := b.time().AddDate(0, 0, -tencentDays*7/5).In(newYork).Format(time.DateOnly)
	today := b.time().In(newYork).Format(time.DateOnly)
	absent := lackingDividends(list, report, max(since, lastSplit(out)), today) // list has none from before it
	if len(differ) == 0 && len(absent) == 0 {
		return out, true
	}
	var other map[string]float64
	last := ""
	if len(absent) > 0 || differ[len(differ)-1].date >= since {
		if other, since, last, err = b.tencentDividends(ctx, code, listing); err != nil {
			since = "9999"
		}
	}
	var fix []sinaDividend
	for _, d := range differ {
		r := report[d.date]
		t, known := other[d.date]
		switch {
		case d.date < since: // too old for a third opinion
			out[d.i].unsure = d.special || err != nil && d.recent(b.time())
		case known && sameDividend(t, d.amount):
		case !known && d.date >= last: // not among the days it has yet
			out[d.i].unsure = true
		case r.amount == t || sameDividend(r.amount, t):
			if d.off = d.amount - r.amount; r.amount > 0 {
				out[d.i].of = &r
			}
			fix = append(fix, d)
		default:
			out[d.i].unsure = true
		}
	}
	for _, d := range fix {
		for i := range out[:d.i] {
			out[i].c += d.off * factors[d.i].f
		}
	}
	for _, date := range absent {
		if r := report[date]; sameDividend(other[date], r.amount) {
			out = withDividend(out, date, r)
		}
	}
	return out, err == nil
}

// lackingDividends are the days between two of dividends that the report has
// and list has not, nor one like it within a few days.
func lackingDividends(list []sinaDividend, report map[string]paidDividend, from, to string) []string {
	var out []string
	for date, r := range report {
		if date < from || date > to || !(r.amount > 0) || slices.ContainsFunc(list, func(d sinaDividend) bool {
			return d.date == date || sameDividend(d.amount, r.amount) && math.Abs(daysBetween(d.date, date)) <= 5
		}) {
			continue
		}
		out = append(out, date)
	}
	slices.Sort(out)
	return out
}

func daysBetween(a, b string) float64 {
	from, _ := time.Parse(time.DateOnly, a)
	to, _ := time.Parse(time.DateOnly, b)
	return to.Sub(from).Hours() / 24
}

// withDividend takes a dividend that factors lack out of the prices before it.
func withDividend(factors []sinaQfqFactor, date string, d paidDividend) []sinaQfqFactor {
	ex, err := time.ParseInLocation(time.DateOnly, date, newYork)
	if err != nil || len(factors) == 0 {
		return factors
	}
	i := sort.Search(len(factors), func(i int) bool { return factors[i].t >= ex.UnixMilli() })
	if i == 0 {
		return factors
	}
	if i == len(factors) || factors[i].t != ex.UnixMilli() {
		factors = slices.Insert(factors, i, sinaQfqFactor{t: ex.UnixMilli(), f: factors[i-1].f, c: factors[i-1].c})
	}
	factors[i].of = &d
	for k := range factors[:i] {
		factors[k].c -= d.amount * factors[i].f
	}
	return factors
}

// paidSince is whether factors take a dividend out of the prices at t.
func paidSince(factors []sinaQfqFactor, t int64) bool {
	_, c := sinaQfqAt(factors, t)
	return c != 0
}

// inProportion makes of factors that take a dividend away from the prices
// before it (p*f+c) such that make them smaller by the share it was of the last
// close, as Yahoo and everyone else who gives adjusted prices has it. By the
// amount, a fund that has paid out much goes below zero in its early years, and
// its changes in percent are too large. days are the prices as they were traded.
func inProportion(factors []sinaQfqFactor, days []Bar) []sinaQfqFactor {
	out := slices.Clone(factors)
	r := 1.0
	for i := len(out) - 1; i >= 0; i-- {
		out[i].f, out[i].c = factors[i].f*r, 0
		if i == 0 {
			break
		}
		older, newer := factors[i-1], factors[i]
		n := sort.Search(len(days), func(k int) bool { return days[k].T >= newer.t })
		if n == 0 || !(older.f > 0) {
			continue
		}
		if x := 1 - (newer.c-older.c)/(days[n-1].C*older.f); x > 0 && x < 2 {
			r *= x
		}
	}
	return out
}

// A sinaDividend is one that the factors have in them.
type sinaDividend struct {
	i       int // of the factor from which on the price is without it
	date    string
	amount  float64
	special bool    // many times the one before
	off     float64 // too much by
}

func (d sinaDividend) recent(now time.Time) bool {
	return d.date >= now.AddDate(-2, 0, 0).Format(time.DateOnly)
}

// lastSplit is the day of the last split in factors, "" for none.
func lastSplit(factors []sinaQfqFactor) string {
	for i := len(factors) - 1; i > 0; i-- {
		if isSplit(factors[i-1], factors[i]) {
			return time.UnixMilli(factors[i].t).In(newYork).Format(time.DateOnly)
		}
	}
	return ""
}

func isSplit(older, newer sinaQfqFactor) bool { return math.Abs(newer.f/older.f-1) > 1e-6 }

// dividendsOf are the dividends in factors since the last split: the sources
// differ in whether they restate the older ones.
func dividendsOf(factors []sinaQfqFactor) []sinaDividend {
	var out []sinaDividend
	usual := 0.0
	for i := 1; i < len(factors); i++ {
		older, newer := factors[i-1], factors[i]
		amount := math.Round((newer.c-older.c)/newer.f*1e4) / 1e4
		if isSplit(older, newer) {
			out, usual = nil, 0
		}
		if amount < 0.0005 {
			continue
		}
		d := sinaDividend{i: i, amount: amount, special: usual > 0 && amount > 5*usual}
		d.date = time.UnixMilli(newer.t).In(newYork).Format(time.DateOnly)
		if !d.special {
			usual = amount
		}
		out = append(out, d)
	}
	return out
}

// sameDividend allows for the digits the sources round to.
func sameDividend(a, b float64) bool {
	return a > 0 && b > 0 && math.Abs(a-b) <= 0.0006+0.002*max(a, b)
}

var (
	reportedAmount = regexp.MustCompile(`^每(\d+)(?:股|份[^派]*)派([\d.]+)美元`)
	tencentAmount  = regexp.MustCompile(`^每股分配([\d.]+)美元`)
	tencentListing = map[string]string{"O": "OQ", "N": "N", "A": "AM"}
)

// reportedDividends are a stock's dividends in Eastmoney's report by their
// ex-date, and the exchange it is listed on as Tencent writes it. Those of one
// day are added up. An amount that cannot be read, as one in another currency,
// is NaN: it agrees with nothing.
func (b Backup) reportedDividends(ctx context.Context, code string) (map[string]paidDividend, string, error) {
	q := url.Values{
		"reportName": {"RPT_USF10_INFO_DIVIDEND"}, "columns": {"SECUCODE,NOTICE_DATE,PLAN_EXPLAIN,EQUITY_RECORD_DATE,BONUS_PAY_DATE,EX_DIVIDEND_DATE"},
		"filter": {`(SECURITY_CODE="` + code + `")`}, "sortColumns": {"EX_DIVIDEND_DATE"}, "sortTypes": {"-1"},
		"pageNumber": {"1"}, "pageSize": {"500"}, "source": {"WEB"}, "client": {"WEB"},
	}
	body, err := b.dividendAnswer(ctx, dividendReport+"?"+q.Encode())
	if err != nil {
		return nil, "", err
	}
	var r struct {
		Code   int    `json:"code"`
		Text   string `json:"message"`
		Result *struct {
			Data []struct {
				Code     string `json:"SECUCODE"`
				Declared string `json:"NOTICE_DATE"`
				Plan     string `json:"PLAN_EXPLAIN"`
				Record   string `json:"EQUITY_RECORD_DATE"`
				Paid     string `json:"BONUS_PAY_DATE"`
				Ex       string `json:"EX_DIVIDEND_DATE"`
			} `json:"data"`
		} `json:"result"`
	}
	if err := json.Unmarshal(body, &r); err != nil {
		return nil, "", fmt.Errorf("eastmoney dividends: %w", err)
	}
	if r.Result == nil {
		if r.Code == 9201 { // nothing found
			return nil, "", nil
		}
		return nil, "", fmt.Errorf("eastmoney dividends: %d %.100s", r.Code, r.Text)
	}
	out, listing := map[string]paidDividend{}, ""
	for _, x := range r.Result.Data {
		_, at, _ := strings.Cut(x.Code, ".")
		if tencentListing[at] == "" { // traded over the counter: another company
			continue
		}
		listing = tencentListing[at]
		ex := dateOnly(x.Ex)
		if ex == "" {
			continue
		}
		d := paidDividend{amount: math.NaN(), declared: dateOnly(x.Declared), record: dateOnly(x.Record), paid: dateOnly(x.Paid)}
		if m := reportedAmount.FindStringSubmatch(x.Plan); m != nil {
			per, _ := strconv.ParseFloat(m[1], 64)
			sum, _ := strconv.ParseFloat(m[2], 64)
			if per > 0 && sum > 0 {
				d.amount = sum / per
			}
		}
		if have, ok := out[ex]; ok {
			d.amount += have.amount
		}
		out[ex] = d
	}
	return out, listing, nil
}

func dateOnly(s string) string {
	s, _, _ = strings.Cut(s, " ")
	if _, err := time.Parse(time.DateOnly, s); err != nil {
		return ""
	}
	return s
}

// tencentDividends are those beside Tencent's days of a stock, and the first
// and the last of the days.
func (b Backup) tencentDividends(ctx context.Context, code, listing string) (out map[string]float64, first, last string, err error) {
	key := "us" + code + "." + listing
	q := url.Values{"param": {fmt.Sprintf("%s,day,,,%d,qfq", key, tencentDays)}}
	body, err := b.dividendAnswer(ctx, tencentWeb+"/appstock/app/usfqkline/get?"+q.Encode())
	if err != nil {
		return nil, "", "", err
	}
	var r struct {
		Data map[string]struct {
			Days [][]json.RawMessage `json:"qfqday"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &r); err != nil {
		return nil, "", "", fmt.Errorf("tencent dividends: %w", err)
	}
	days := r.Data[key].Days
	out = map[string]float64{}
	for _, row := range days {
		var date string
		if len(row) == 0 || json.Unmarshal(row[0], &date) != nil {
			continue
		}
		if first == "" {
			first = date
		}
		last = date
		var x struct {
			Text string `json:"FHcontent"`
			Ex   string `json:"cqr"`
		}
		if len(row) < 7 || json.Unmarshal(row[6], &x) != nil || x.Text == "" {
			continue
		}
		out[x.Ex] = math.NaN()
		if m := tencentAmount.FindStringSubmatch(x.Text); m != nil {
			out[x.Ex], _ = strconv.ParseFloat(m[1], 64)
		}
	}
	if first == "" {
		return nil, "", "", fmt.Errorf("tencent: no days of %s", key)
	}
	return out, first, last, nil
}

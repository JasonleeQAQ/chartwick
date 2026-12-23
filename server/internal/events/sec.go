package events

import (
	"cmp"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"sync"
	"time"

	"chartwick/internal/fetch"
	"chartwick/internal/large"
)

// The filings of a company at the SEC's data.sec.gov say when it reported: an
// 8-K with item 2.02, "Results of Operations", is the press release. The
// diluted earnings a share are in the 10-Q and 10-K that follow. There is no
// forecast and nothing still to come, and companies that file 20-F and 6-K,
// most foreign ones, do not mark their results.

// ciks.txt has the SEC's number of each listed company. Its own list is at
// www.sec.gov, which refuses programs that give no person to write to, so
// scripts/sec-ciks.py makes this one of other public lists. A company whose
// filings do not name the symbol is not taken for it.
//
//go:embed ciks.txt
var cikList string

var cikOf = sync.OnceValue(func() map[string]string {
	out := map[string]string{}
	for line := range strings.Lines(cikList) {
		if code, cik, ok := strings.Cut(strings.TrimSpace(line), " "); ok && code != "#" {
			out[code] = cik
		}
	}
	return out
})

// CIK is the SEC's number of a listed company by its symbol's code ("BRK-B"),
// "" where it is not known.
func CIK(code string) string { return cikOf()[code] }

const (
	mostFilings = 100_000 // in an answer
	mostTickers = 1000
)

var errNotFiled = errors.New("sec: no quarterly reports of this symbol")

type submissions struct {
	Tickers []string `json:"tickers"`
	Filings struct {
		Recent struct {
			Form   []string `json:"form"`
			Filed  []string `json:"filingDate"`
			Report []string `json:"reportDate"`
			Items  []string `json:"items"`
			// Accepted is when the SEC took them in, UTC. It may be missing.
			Accepted []string `json:"acceptanceDateTime"`
		} `json:"recent"`
	} `json:"filings"`
}

// read takes what is in use out of the list: the whole of it is megabytes for
// a bank and, decoded at once, many times as much.
func (s *submissions) read(r io.Reader) error {
	dec := json.NewDecoder(r)
	var skipped json.RawMessage
	skip := func() error { skipped = skipped[:0]; return dec.Decode(&skipped) }
	column := func(to *[]string, most int) error {
		err := skip()
		if err == nil {
			*to, err = fetch.List[string](skipped, most)
		}
		return err
	}
	recent := &s.Filings.Recent
	columns := map[string]*[]string{"form": &recent.Form, "filingDate": &recent.Filed, "reportDate": &recent.Report, "items": &recent.Items, "acceptanceDateTime": &recent.Accepted}
	return large.Object(dec, func(key string) error {
		switch key {
		case "tickers":
			return column(&s.Tickers, mostTickers)
		case "filings":
			return large.Object(dec, func(key string) error {
				if key != "recent" {
					return skip()
				}
				return large.Object(dec, func(name string) error {
					if to := columns[name]; to != nil {
						return column(to, mostFilings)
					}
					return skip()
				})
			})
		}
		return skip()
	})
}

type concept struct {
	Units map[string][]struct {
		Start string   `json:"start"`
		End   string   `json:"end"`
		Value *float64 `json:"val"`
		Filed string   `json:"filed"`
	} `json:"units"`
}

// secEarnings are the past reports of a US company.
func (w *Web) secEarnings(ctx context.Context, code string) ([]Event, error) {
	cik, ok := cikOf()[code]
	if !ok {
		return nil, errNotFiled
	}
	var s submissions
	if err := w.get(ctx, w.SEC+"/submissions/CIK"+fmt.Sprintf("%010s", cik)+".json", &s); err != nil {
		return nil, err
	}
	if !slices.ContainsFunc(s.Tickers, func(t string) bool { return strings.ReplaceAll(t, ".", "-") == code }) {
		return nil, fmt.Errorf("sec: CIK %s is not %s", cik, code)
	}
	ciks := []string{cik}
	old, changed := Before(code)
	if changed {
		var before submissions
		if err := w.get(ctx, w.SEC+"/submissions/CIK"+fmt.Sprintf("%010s", old.CIK)+".json", &before); err != nil {
			return nil, err
		}
		s.goOn(before, old.Until)
		ciks = append(ciks, old.CIK)
	}
	list := s.reports()
	if len(list) == 0 {
		return nil, errNotFiled
	}
	eps := concept{}
	for _, tag := range []string{"EarningsPerShareDiluted", "EarningsPerShareBasicAndDiluted"} {
		var c concept
		found := false
		for _, number := range ciks {
			var x concept
			err := w.get(ctx, w.SEC+"/api/xbrl/companyconcept/CIK"+fmt.Sprintf("%010s", number)+"/us-gaap/"+tag+".json", &x)
			if err != nil && !errors.Is(err, errNotFound) {
				return nil, err
			}
			if err == nil {
				c, found = c.and(x), true
			}
		}
		if found && c.newest() >= eps.newest() {
			eps = c
		}
		if eps.newest() >= list[0].end {
			break
		}
	}
	out, at := make([]Event, 0, len(list)), s.releasedAt()
	for _, r := range list {
		e := Event{Kind: Earnings, Date: r.date, Period: monthOf(r.end), Source: "SEC", FiledAt: at[r.date]}
		if r.end != "" {
			e.EPS, e.YearEPS, e.filed = eps.at(r.end)
		}
		out = append(out, e)
	}
	return out, nil
}

// goOn puts what old filed until a day after the filings of s.
func (s *submissions) goOn(old submissions, until string) {
	a, b := &s.Filings.Recent, old.Filings.Recent
	n := min(len(a.Form), len(a.Filed), len(a.Report), len(a.Items))
	a.Form, a.Filed, a.Report, a.Items = a.Form[:n], a.Filed[:n], a.Report[:n], a.Items[:n]
	a.Accepted = append(a.Accepted, make([]string, max(n-len(a.Accepted), 0))...)[:n]
	for i := range min(len(b.Form), len(b.Filed), len(b.Report), len(b.Items)) {
		if b.Filed[i] < until {
			a.Form, a.Filed, a.Report, a.Items = append(a.Form, b.Form[i]), append(a.Filed, b.Filed[i]), append(a.Report, b.Report[i]), append(a.Items, b.Items[i])
			accepted := ""
			if i < len(b.Accepted) {
				accepted = b.Accepted[i]
			}
			a.Accepted = append(a.Accepted, accepted)
		}
	}
}

// and is c with the figures of x: the same company under another number.
func (c concept) and(x concept) concept {
	if len(c.Units) == 0 {
		return x
	}
	for unit, list := range x.Units {
		c.Units[unit] = append(c.Units[unit], list...)
	}
	return c
}

// releasedAt says when the releases of results were filed, Unix seconds by the
// day in New York, the first of a day. One that was filed on a later day than
// that of the results says nothing about them, and its day is not among those
// of reports.
func (s *submissions) releasedAt() map[string]int64 {
	r, out := s.Filings.Recent, map[string]int64{}
	for i := range min(len(r.Form), len(r.Items), len(r.Accepted)) {
		if r.Form[i] != "8-K" || !slices.Contains(strings.Split(r.Items[i], ","), "2.02") {
			continue
		}
		if at, err := time.Parse(time.RFC3339, r.Accepted[i]); err == nil {
			day := at.In(newYork).Format(time.DateOnly)
			if had, ok := out[day]; !ok || at.Unix() < had {
				out[day] = at.Unix()
			}
		}
	}
	return out
}

type report struct{ date, end string }

// reports are the days results came out with the end of the period they are
// of, newest first. The release is the last before the filing of the report.
func (s *submissions) reports() []report {
	r := s.Filings.Recent
	n := min(len(r.Form), len(r.Filed), len(r.Report), len(r.Items))
	var releases []string
	var out []report
	for i := range n {
		if r.Form[i] == "8-K" && slices.Contains(strings.Split(r.Items[i], ","), "2.02") && isDate(r.Filed[i]) {
			d := r.Filed[i]
			if isDate(r.Report[i]) && r.Report[i] < d && daysBetween(r.Report[i], d) <= 4 {
				d = r.Report[i] // filed some days after
			}
			releases = append(releases, d)
		}
	}
	slices.SortFunc(releases, func(a, b string) int { return cmp.Compare(b, a) })
	seen := map[string]bool{}
	for i := range n {
		if f := r.Form[i]; f != "10-Q" && f != "10-K" || !isDate(r.Filed[i]) || !isDate(r.Report[i]) || seen[r.Report[i]] {
			continue
		}
		end := r.Report[i]
		seen[end] = true
		date := r.Filed[i] // without a release the report itself is the news
		// The work must not grow with the square of the filings an answer has.
		at, _ := slices.BinarySearchFunc(releases, r.Filed[i], func(d, filed string) int { return cmp.Compare(filed, d) })
		if at < len(releases) && releases[at] > end {
			date = releases[at]
		}
		out = append(out, report{date, end})
	}
	slices.SortFunc(out, func(a, b report) int { return cmp.Compare(b.end, a.end) })
	// Released already, the report still to be filed.
	if len(out) > 0 && len(releases) > 0 && releases[0] > out[0].date {
		if d := daysBetween(out[0].end, releases[0]); d > 95 && d < 190 {
			end, _ := time.Parse(time.DateOnly, out[0].end)
			out = slices.Insert(out, 0, report{releases[0], end.AddDate(0, 0, 91).Format(time.DateOnly)})
		}
	}
	return out[:min(len(out), mostEvents)]
}

func (c *concept) newest() string {
	last := ""
	for _, x := range c.Units["USD/shares"] {
		last = max(last, x.End)
	}
	return last
}

// at are the earnings a share of the quarter that ended on a day, or, where
// the filings have only the year's, those: the last quarter of a year is not
// reported by itself, and the difference to the others is not what it earned.
// Of several filings, the last of which has the day filed, the newest counts:
// it has the splits until then.
func (c *concept) at(end string) (quarter, year *float64, filed string) {
	var q, y string
	for _, x := range c.Units["USD/shares"] {
		if x.End != end || x.Value == nil {
			continue
		}
		switch d := daysBetween(x.Start, x.End); {
		case d >= 75 && d <= 125 && x.Filed >= q:
			quarter, q = x.Value, x.Filed
		case d >= 340 && d <= 380 && x.Filed >= y:
			year, y = x.Value, x.Filed
		}
	}
	if quarter != nil {
		return quarter, nil, q
	}
	return nil, year, y
}

// monthOf names a period as Nasdaq does, "Sep 2026". Some end on a weekday
// near the end of the month, in the first days of the next.
func monthOf(end string) string {
	t, err := time.Parse(time.DateOnly, end)
	if err != nil {
		return ""
	}
	return t.AddDate(0, 0, -7).Format("Jan 2006")
}

func isDate(s string) bool { _, err := time.Parse(time.DateOnly, s); return err == nil }

func daysBetween(a, b string) int {
	from, err := time.Parse(time.DateOnly, a)
	to, err2 := time.Parse(time.DateOnly, b)
	if err != nil || err2 != nil {
		return 0
	}
	return int(to.Sub(from).Hours() / 24)
}

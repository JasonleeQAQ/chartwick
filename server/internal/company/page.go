package company

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"math"
	"regexp"
	"slices"
	"strings"
	"time"

	"chartwick/internal/events"
	"chartwick/internal/fetch"
)

// Page are the statements of one kind of period next to each other, after all
// corrections, the oldest first.
type Page struct {
	Currency string `json:"currency"`
	Period   string `json:"period"` // "FQ", "FY" or "TTM"
	// Quarterly is false for a company that reports once a year.
	Quarterly bool     `json:"quarterly"`
	Ends      []string `json:"ends"`
	// Why says of what has no periods what is missing: "yearly" when the
	// company reports once a year, "few" when it has not filed for as long yet,
	// "gap" when a quarter between is not known.
	Why string `json:"why,omitempty"`
	// Filed is the first filing of each period.
	Filed []string `json:"filed"`
	// Rows are the figures by their ids in formulas; those nobody can tell of
	// any period are not there.
	Rows          map[string][]*float64 `json:"rows"`
	Splits        []Split               `json:"splits,omitempty"`
	SplitsUnknown bool                  `json:"splitsUnknown,omitempty"`
	Source        string                `json:"source"`
}

// page is false for a period there is no such thing as.
func (s Statements) page(period string) (Page, bool) {
	out := Page{Currency: s.Currency, Period: period, Ends: []string{}, Filed: []string{}, Rows: map[string][]*float64{}, SplitsUnknown: s.SplitsUnknown, Source: "SEC"}
	if period != "FQ" && period != "FY" && period != "TTM" {
		return out, false
	}
	now, first := s.book(true), s.book(false)
	out.Quarterly = len(now.quarters) > 0
	filed := first.filed(period, math.MaxInt)
	out.Ends = slices.AppendSeq(out.Ends, maps.Keys(filed))
	slices.Sort(out.Ends)
	out.Ends = out.Ends[max(0, len(out.Ends)-mostEnds):]
	for _, end := range out.Ends {
		out.Filed = append(out.Filed, filed[end])
	}
	if len(out.Ends) == 0 {
		switch {
		case period == "FQ" && !out.Quarterly:
			out.Why = "yearly"
		case period == "TTM" && len(now.quarters) >= 4:
			out.Why = "gap"
		default:
			out.Why = "few"
		}
	}
	for _, ids := range [][]string{slices.Collect(maps.Keys(formulas)), slices.Collect(maps.Keys(growths))} {
		for _, id := range ids {
			row := make([]*float64, len(out.Ends))
			some := false
			list, _ := now.values(id, period)
			for _, d := range list {
				if i, ok := slices.BinarySearch(out.Ends, d.End); ok {
					v := round(d.V)
					row[i], some = &v, true
				}
			}
			if some {
				out.Rows[id] = row
			}
		}
	}
	for _, x := range s.splits {
		out.Splits = append(out.Splits, x.split)
	}
	return out, true
}

// filed are the periods of a page among the last n, with their first filing.
func (b book) filed(period string, n int) map[string]string {
	out := map[string]string{}
	for _, id := range []string{"TOTAL_REVENUE", "NET_INCOME"} {
		list, _ := b.last(id, period, n)
		for _, d := range list {
			if old, ok := out[d.End]; !ok || d.Filed < old {
				out[d.End] = d.Filed
			}
		}
	}
	return out
}

// round leaves out what a division has made up.
func round(v float64) float64 {
	if math.Abs(v) >= 1e6 {
		return math.Round(v)
	}
	return math.Round(v*1e4) / 1e4
}

// Page is for the page of a company's statements; an empty period is "FQ".
func (s *Service) Page(ctx context.Context, symbol, period string) Reply[Page] {
	r := s.Statements(ctx, symbol)
	out := Reply[Page]{Symbol: r.Symbol, Status: r.Status, AsOf: r.AsOf}
	if r.Data == nil {
		return out
	}
	if p, ok := r.Data.page(cmp.Or(period, "FQ")); ok {
		out.Data = &p
	} else {
		out.Status = "none"
	}
	return out
}

// Filing is a document a company filed with the SEC.
type Filing struct {
	Form  string `json:"form"`
	Filed string `json:"filed"`
	At    int64  `json:"at,omitempty"` // when the SEC took it, Unix seconds
	Of    string `json:"of,omitempty"` // the end of the period, or the day of what is told
	Title string `json:"title,omitempty"`
	// Items are the numbers of what an 8-K tells: 2.02 are results.
	Items []string `json:"items,omitempty"`
	URL   string   `json:"url"` // at www.sec.gov
}

const (
	archives    = "https://www.sec.gov"
	mostEnds    = 200 // of periods on a page: quarters of fifty years
	keepFilings = 300
	mostFilings = 100_000 // in an answer
	mostTickers = 1000
)

// forms are those that tell of the company; banks file thousands of
// prospectuses for notes, and each officer one for every sale.
var forms = map[string]bool{
	"10-K": true, "10-Q": true, "8-K": true, "20-F": true, "40-F": true, "6-K": true, "10-KT": true, "10-QT": true, "11-K": true, "ARS": true,
	"DEF 14A": true, "DEFA14A": true, "DEFM14A": true, "PRE 14A": true, "S-1": true, "S-3": true, "S-3ASR": true, "S-4": true, "S-8": true, "F-1": true, "F-3": true, "F-4": true,
	"424B4": true, "SC 13D": true, "SCHEDULE 13D": true, "SC TO-I": true, "NT 10-K": true, "NT 10-Q": true, "25-NSE": true, "SD": true,
}

var (
	accession = regexp.MustCompile(`^\d{10}-\d{2}-\d{6}$`)
	document  = regexp.MustCompile(`^[A-Za-z0-9_-][A-Za-z0-9._-]*(/[A-Za-z0-9_-][A-Za-z0-9._-]*)?$`)
	itemOf    = regexp.MustCompile(`^\d{1,2}(\.\d{2})?$`)
)

// readFilings takes the columns in use out of the SEC's list; code is "" for a
// company that has no symbol any more.
func readFilings(r io.Reader, cik, code string) ([]Filing, error) {
	columns := map[string][]string{"accessionNumber": nil, "filingDate": nil, "acceptanceDateTime": nil, "reportDate": nil, "form": nil, "items": nil, "primaryDocument": nil, "primaryDocDescription": nil}
	dec := json.NewDecoder(r)
	var skipped json.RawMessage
	skip := func() error { skipped = skipped[:0]; return dec.Decode(&skipped) }
	theirs := code == ""
	err := object(dec, func(key string) error {
		switch key {
		case "tickers":
			if err := skip(); err != nil {
				return err
			}
			list, err := fetch.List[string](skipped, mostTickers)
			theirs = theirs || slices.ContainsFunc(list, func(t string) bool { return strings.ReplaceAll(t, ".", "-") == code })
			return err
		case "filings":
			err := object(dec, func(key string) error {
				if key != "recent" {
					return skip()
				}
				return object(dec, func(name string) error {
					if _, ok := columns[name]; !ok {
						return skip()
					}
					if err := skip(); err != nil {
						return err
					}
					list, err := fetch.List[string](skipped, mostFilings)
					columns[name] = list
					if name == "acceptanceDateTime" { // it can be done without
						return nil
					}
					return err
				})
			})
			return cmp.Or(err, errStop)
		}
		return skip()
	})
	if err != nil && !errors.Is(err, errStop) {
		return nil, err
	}
	if !theirs {
		return nil, ErrNone
	}
	at := func(name string, i int) string {
		if list := columns[name]; i < len(list) {
			return list[i]
		}
		return ""
	}
	out := []Filing{}
	for i, form := range columns["form"] {
		number, filed, doc := at("accessionNumber", i), at("filingDate", i), at("primaryDocument", i)
		if !forms[strings.TrimSuffix(form, "/A")] || !accession.MatchString(number) || !isDate(filed) {
			continue
		}
		f := Filing{Form: form, Filed: filed, URL: archives + "/Archives/edgar/data/" + strings.TrimLeft(cik, "0") + "/" + strings.ReplaceAll(number, "-", "") + "/"}
		if document.MatchString(doc) && !strings.Contains(doc, "..") {
			f.URL += doc
		} else {
			f.URL += number + "-index.htm"
		}
		if t, err := time.Parse(time.RFC3339, at("acceptanceDateTime", i)); err == nil && t.Unix() > 0 {
			f.At = t.Unix()
		}
		if of := at("reportDate", i); isDate(of) {
			f.Of = of
		}
		if title := clean(at("primaryDocDescription", i), 120); !strings.EqualFold(title, form) {
			f.Title = title
		}
		for item := range strings.SplitSeq(at("items", i), ",") {
			if itemOf.MatchString(item) && len(f.Items) < 12 {
				f.Items = append(f.Items, item)
			}
		}
		out = append(out, f)
	}
	slices.SortStableFunc(out, func(a, b Filing) int { return cmp.Compare(b.Filed, a.Filed) })
	return slices.Clone(out[:min(len(out), keepFilings)]), nil
}

func (w *Web) Filings(ctx context.Context, code string) (list []Filing, err error) {
	_, cik, err := w.secHead(ctx, code)
	if err != nil {
		return nil, err
	}
	err = w.get(ctx, w.SEC, "/submissions/CIK"+cik+".json", maxFilings, func(r io.Reader) (err error) {
		list, err = readFilings(r, cik, code)
		return err
	})
	if old, changed := events.Before(code); err == nil && changed {
		err = w.get(ctx, w.SEC, "/submissions/CIK"+fmt.Sprintf("%010s", old.CIK)+".json", maxFilings, func(r io.Reader) error {
			before, err := readFilings(r, old.CIK, "")
			for _, f := range before {
				if f.Filed < old.Until && len(list) < keepFilings {
					list = append(list, f)
				}
			}
			return err
		})
	}
	if err == nil && len(list) == 0 {
		err = ErrNone
	}
	return list, err
}

// Filings are the newest of a US company.
func (s *Service) Filings(ctx context.Context, symbol string) Reply[[]Filing] {
	code := codeOf(symbol)
	if code == "" {
		return Reply[[]Filing]{Symbol: symbol, Status: "none"}
	}
	return s.papers.get(ctx, symbol, func(ctx context.Context) ([]Filing, error) { return s.src.Filings(ctx, code) })
}

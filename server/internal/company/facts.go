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
	"slices"
	"strings"
	"time"

	"chartwick/internal/events"
	"chartwick/internal/large"
)

// A company's facts at data.sec.gov are every number of its reports, megabytes
// of them, each under a tag. Companies choose among several tags for the same
// thing and change them over the years.
var tags = map[string][]string{
	"revenue": {
		"us-gaap:Revenues", "us-gaap:RevenuesNetOfInterestExpense",
		"us-gaap:RevenueFromContractWithCustomerExcludingAssessedTax", "us-gaap:RevenueFromContractWithCustomerIncludingAssessedTax",
		"us-gaap:SalesRevenueNet", "us-gaap:SalesRevenueGoodsNet", "ifrs-full:Revenue", "ifrs-full:RevenueFromContractsWithCustomers",
	},
	"operating": {"us-gaap:OperatingIncomeLoss", "ifrs-full:ProfitLossFromOperatingActivities"},
	"income": {
		"us-gaap:NetIncomeLoss", "us-gaap:NetIncomeLossAvailableToCommonStockholdersBasic", "us-gaap:ProfitLoss",
		"ifrs-full:ProfitLossAttributableToOwnersOfParent", "ifrs-full:ProfitLoss",
	},
	"eps":    {"us-gaap:EarningsPerShareDiluted", "us-gaap:EarningsPerShareBasicAndDiluted", "ifrs-full:DilutedEarningsLossPerShare"},
	"shares": {"us-gaap:WeightedAverageNumberOfDilutedSharesOutstanding", "ifrs-full:AdjustedWeightedAverageShares"},
	"cash": {
		"us-gaap:NetCashProvidedByUsedInOperatingActivities", "us-gaap:NetCashProvidedByUsedInOperatingActivitiesContinuingOperations",
		"ifrs-full:CashFlowsFromUsedInOperatingActivities",
	},
	"assets": {"us-gaap:Assets", "ifrs-full:Assets"},
	"debts":  {"us-gaap:Liabilities", "ifrs-full:Liabilities"},
	"equity": {
		"us-gaap:StockholdersEquity", "us-gaap:StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest",
		"ifrs-full:EquityAttributableToOwnersOfParent", "ifrs-full:Equity",
	},
}

const (
	keepYears    = 10
	keepQuarters = 20
)

type fact struct {
	Start string   `json:"start"`
	End   string   `json:"end"`
	Value *float64 `json:"val"`
	Filed string   `json:"filed"`
}

// facts are by tag and unit.
type facts map[string]map[string][]fact

const (
	// mostTag is how much of the answer one tag may take, mostKept how many
	// numbers all tags in use may have together, far more than decades of
	// reports. Three bytes of an answer can be a fact of 56 in memory.
	mostTag  = 2 << 20
	mostKept = 50_000
)

// tagMeter fails when a tag takes more than its share.
type tagMeter struct {
	r    io.Reader
	left int
}

func (m *tagMeter) Read(p []byte) (int, error) {
	if m.left <= 0 {
		return 0, errors.New("a value is too long")
	}
	n, err := m.r.Read(p[:min(len(p), m.left)])
	m.left -= n
	return n, err
}

// readFacts takes the tags in use out of a stream and passes over the rest,
// so that only one tag's numbers are in memory at a time.
func readFacts(r io.Reader, tables ...map[string][]string) (name string, out facts, err error) {
	want := map[string]bool{}
	for _, table := range tables {
		for _, list := range table {
			for _, t := range list {
				want[t] = true
			}
		}
	}
	out = facts{}
	in := &tagMeter{r: r, left: mostTag}
	dec := json.NewDecoder(in)
	kept := 0
	var skipped json.RawMessage
	skip := func() error { skipped = skipped[:0]; return dec.Decode(&skipped) }
	err = object(dec, func(key string) error {
		in.left = mostTag
		switch key {
		case "entityName":
			return dec.Decode(&name)
		case "facts":
			return object(dec, func(space string) error {
				return object(dec, func(tag string) error {
					in.left = mostTag
					id := space + ":" + tag
					if !want[id] {
						return skip()
					}
					var v struct {
						Units map[string][]fact `json:"units"`
					}
					if err := dec.Decode(&v); err != nil {
						return err
					}
					for _, list := range v.Units {
						kept += 1 + len(list)
					}
					if kept > mostKept {
						return errors.New("too many numbers")
					}
					out[id] = v.Units
					return nil
				})
			})
		}
		return skip()
	})
	return clean(name, 120), out, err
}

var errStop = errors.New("enough")

// object calls each with every key of an object; each reads the value.
func object(dec *json.Decoder, each func(key string) error) error { return large.Object(dec, each) }

// head is the begin of a company's list of filings.
type head struct {
	Name     string
	Tickers  []string
	Industry string
}

// secHead reads until the filings themselves, which are megabytes for some.
func (w *Web) secHead(ctx context.Context, code string) (head, string, error) {
	cik := events.CIK(code)
	if cik == "" {
		return head{}, "", ErrNone
	}
	cik = fmt.Sprintf("%010s", cik)
	w.mu.Lock()
	h, ok := w.heads[code]
	w.mu.Unlock()
	if ok {
		return h, cik, nil
	}
	err := w.get(ctx, w.SEC, "/submissions/CIK"+cik+".json", maxReply, func(r io.Reader) error {
		dec := json.NewDecoder(r)
		err := object(dec, func(key string) error {
			switch key {
			case "name":
				return dec.Decode(&h.Name)
			case "tickers":
				return dec.Decode(&h.Tickers)
			case "sicDescription":
				return dec.Decode(&h.Industry)
			case "filings":
				return errStop
			}
			var skipped json.RawMessage
			return dec.Decode(&skipped)
		})
		if errors.Is(err, errStop) {
			return nil
		}
		return err
	})
	if err != nil {
		return head{}, "", err
	}
	if !slices.ContainsFunc(h.Tickers, func(t string) bool { return strings.ReplaceAll(t, ".", "-") == code }) {
		return head{}, "", fmt.Errorf("sec: %s names other symbols: %w", cik, ErrNone)
	}
	h.Name, h.Industry = clean(h.Name, 120), clean(h.Industry, 120)
	w.mu.Lock()
	if len(w.heads) >= 200 || w.heads == nil {
		w.heads = map[string]head{}
	}
	w.heads[code] = h
	w.mu.Unlock()
	return h, cik, nil
}

// factsOf asks for a company's numbers under the tags of the tables.
func (w *Web) factsOf(ctx context.Context, code string, tables ...map[string][]string) (name string, all facts, err error) {
	_, cik, err := w.secHead(ctx, code)
	if err != nil {
		return "", nil, err
	}
	err = w.get(ctx, w.SEC, "/api/xbrl/companyfacts/CIK"+cik+".json", maxFacts, func(r io.Reader) (err error) {
		name, all, err = readFacts(r, tables...)
		return err
	})
	if errors.Is(err, errNotFound) {
		err = ErrNone
	}
	if old, changed := events.Before(code); err == nil && changed {
		err = w.get(ctx, w.SEC, "/api/xbrl/companyfacts/CIK"+fmt.Sprintf("%010s", old.CIK)+".json", maxFacts, func(r io.Reader) error {
			_, before, err := readFacts(r, tables...)
			if err == nil {
				all.goOn(before, old.Until)
			}
			return err
		})
	}
	return name, all, err
}

// goOn adds what the same business filed under another number until a day.
func (all facts) goOn(old facts, until string) {
	for tag, units := range old {
		if all[tag] == nil {
			all[tag] = map[string][]fact{}
		}
		for unit, list := range units {
			for _, x := range list {
				if x.Filed < until {
					all[tag][unit] = append(all[tag][unit], x)
				}
			}
		}
	}
}

func (w *Web) Financials(ctx context.Context, code string) (Financials, error) {
	name, all, err := w.factsOf(ctx, code, tags)
	if err != nil {
		return Financials{}, err
	}
	f := all.report()
	if len(f.Years)+len(f.Quarters) == 0 {
		return Financials{}, ErrNone
	}
	f.Name, f.Source = name, "SEC"
	if strings.Contains(code, "-") { // figures a share are of another class
		f.EPS12 = nil
		for _, list := range [][]Period{f.Years, f.Quarters} {
			for i := range list {
				list[i].EPS, list[i].EPSFiled = nil, ""
			}
		}
	}
	return f, nil
}

type span struct{ start, end string }

// figure is a value with the day of its filing.
type figure struct {
	v       float64
	filed   string
	derived bool
}

// series are one tag's figures by the last day of their period.
type series struct{ years, quarters, days map[string]figure }

func usable(x fact) bool {
	return x.Value != nil && math.Abs(*x.Value) < 1e300 && isDate(x.End) && isDate(x.Filed) && (x.Start == "" || isDate(x.Start))
}

// seriesOf sorts a tag's figures by length. Of several filings the newest
// counts, which has the corrections and the splits since, or with asFiled the
// first. With derive, quarters that are missing are the difference of two
// periods with one beginning; for those the figures first filed count, which
// were made in the same way.
func seriesOf(list []fact, derive, asFiled bool) series {
	s := series{map[string]figure{}, map[string]figure{}, map[string]figure{}}
	first := map[span]figure{}
	for _, x := range list {
		if !usable(x) {
			continue
		}
		f := figure{v: *x.Value, filed: x.Filed}
		to := s.days
		if x.Start != "" {
			switch d := daysBetween(x.Start, x.End); {
			case isQuarter(d):
				to = s.quarters
			case isYear(d):
				to = s.years
			default:
				to = nil
			}
			if old, ok := first[span{x.Start, x.End}]; !ok || x.Filed < old.filed {
				first[span{x.Start, x.End}] = f
			}
		}
		if to == nil {
			continue
		}
		if old, ok := to[x.End]; !ok || !asFiled && x.Filed >= old.filed || asFiled && x.Filed < old.filed {
			to[x.End] = f
		}
	}
	if !derive {
		return s
	}
	byStart := map[string][]string{}
	for k := range first {
		byStart[k.start] = append(byStart[k.start], k.end)
	}
	for start, ends := range byStart {
		slices.Sort(ends)
		for i := 1; i < len(ends); i++ {
			a, b := ends[i-1], ends[i]
			q, have := s.quarters[b]
			if asFiled && have && first[span{start, b}].filed < q.filed { // told by itself a year later
				have = false
			}
			if have || !isQuarter(daysBetween(a, b)+1) || daysBetween(start, b) > 380 {
				continue
			}
			x, y := first[span{start, a}], first[span{start, b}]
			s.quarters[b] = figure{v: y.v - x.v, filed: y.filed, derived: true}
		}
	}
	return s
}

// Some have quarters of 12 and 16 weeks.
func isQuarter(days int) bool { return days >= 75 && days <= 125 }
func isYear(days int) bool    { return days >= 340 && days <= 380 }

func newest(m map[string]figure) string {
	last := ""
	for end := range m {
		last = max(last, end)
	}
	return last
}

// join makes one series of a metric's tags: the first of those that go on
// longest, and before its begin the others. Those with the same figures fill
// its gaps too, and tell with asFiled what it has only of a later day.
func join(list []map[string]figure, asFiled bool) map[string]figure {
	list = slices.DeleteFunc(slices.Clone(list), func(m map[string]figure) bool { return len(m) == 0 })
	slices.SortStableFunc(list, func(a, b map[string]figure) int { return cmp.Compare(newest(b), newest(a)) })
	out := map[string]figure{}
	oldest := "9999"
	for _, m := range list {
		begin := oldest
		same := len(out) > 0
		for end, f := range m {
			if x, ok := out[end]; ok && math.Abs(f.v-x.v) > 0.001*math.Abs(x.v) {
				same = false
			}
		}
		for end, f := range m {
			if x, ok := out[end]; end < oldest || same && (!ok || asFiled && f.filed < x.filed) {
				out[end] = f
				begin = min(begin, end)
			}
		}
		oldest = begin
	}
	return out
}

// currency is that of the newest revenue or income, and of most of it.
func (all facts) currency() string {
	last, count := map[string]string{}, map[string]int{}
	for _, metric := range []string{"revenue", "income"} {
		for _, tag := range tags[metric] {
			for unit, list := range all[tag] {
				if len(unit) != 3 {
					continue
				}
				count[unit] += len(list)
				for _, x := range list {
					last[unit] = max(last[unit], x.End)
				}
			}
		}
	}
	units := slices.Sorted(maps.Keys(count))
	if len(units) == 0 {
		return ""
	}
	return slices.MaxFunc(units, func(a, b string) int {
		return cmp.Or(cmp.Compare(last[a], last[b]), cmp.Compare(count[a], count[b]))
	})
}

func (all facts) metric(name, unit string) series {
	return all.series(tags[name], unit, name != "eps", false) // the parts of a year's earnings a share do not add up
}

func (all facts) series(tags []string, unit string, derive, asFiled bool) series {
	var years, quarters, days []map[string]figure
	for _, list := range all.lists(tags, unit) {
		s := seriesOf(list, derive, asFiled)
		years, quarters, days = append(years, s.years), append(quarters, s.quarters), append(days, s.days)
	}
	return series{join(years, asFiled), join(quarters, asFiled), join(days, asFiled)}
}

// lists are the facts of each tag. A company that writes the same figure under
// another tag from one report to the next has one list: the quarter between is
// the difference of the two.
func (all facts) lists(tags []string, unit string) (out [][]fact) {
	for _, tag := range tags {
		list := all[tag][unit]
		if len(list) == 0 {
			continue
		}
		i := slices.IndexFunc(out, func(other []fact) bool { return sameFigure(other, list) })
		if i < 0 {
			out = append(out, list)
		} else {
			out[i] = slices.Concat(out[i], list)
		}
	}
	return out
}

// sameFigure is whether two lists have periods in common and say the same of
// each: any of the numbers filed, as both may have been corrected.
func sameFigure(a, b []fact) bool {
	said := map[span]map[float64]bool{}
	for _, x := range a {
		if usable(x) && *x.Value != 0 {
			k := span{x.Start, x.End}
			if said[k] == nil {
				said[k] = map[float64]bool{}
			}
			said[k][*x.Value] = true
		}
	}
	both, agree := map[span]bool{}, map[span]bool{}
	for _, x := range b {
		k := span{x.Start, x.End}
		if !usable(x) || *x.Value == 0 || said[k] == nil {
			continue
		}
		both[k] = true
		if said[k][*x.Value] {
			agree[k] = true
		}
	}
	return len(both) > 0 && len(both) == len(agree)
}

// report puts the metrics next to each other.
func (all facts) report() Financials {
	unit := all.currency()
	f := Financials{Currency: unit, Years: []Period{}, Quarters: []Period{}}
	if unit == "" {
		return f
	}
	m := map[string]series{}
	for name := range tags {
		switch name {
		case "eps":
			m[name] = all.metric(name, unit+"/shares")
		case "shares": // for restated only
		default:
			m[name] = all.metric(name, unit)
		}
	}
	table := func(of func(series) map[string]figure, most int) []Period {
		ends := map[string]bool{}
		for _, name := range []string{"revenue", "income"} {
			for end := range of(m[name]) {
				ends[end] = true
			}
		}
		list := slices.Sorted(maps.Keys(ends))
		list = list[max(0, len(list)-most):]
		out := make([]Period, 0, len(list))
		for _, end := range list {
			p := Period{End: end}
			take := func(from map[string]figure) *float64 {
				x, ok := from[end]
				if !ok {
					return nil
				}
				p.Derived = p.Derived || x.derived
				f.Filed = max(f.Filed, x.filed)
				return &x.v
			}
			p.Revenue, p.Income, p.Operating = take(of(m["revenue"])), take(of(m["income"])), take(of(m["operating"]))
			derived := p.Derived // the cash flow is reported from the year's begin on: that alone says nothing
			p.Cash = take(of(m["cash"]))
			p.Derived = derived
			if p.EPS = take(of(m["eps"])); p.EPS != nil {
				p.EPSFiled = of(m["eps"])[end].filed
			}
			p.Assets, p.Debts, p.Equity = take(m["assets"].days), take(m["debts"].days), take(m["equity"].days)
			out = append(out, p)
		}
		return out
	}
	years := fiscalYears(m["revenue"], m["income"])
	for _, name := range []string{"revenue", "income"} { // what is left has the ends of the years
		maps.DeleteFunc(m[name].years, func(end string, _ figure) bool { return !years[end] })
	}
	f.Years = table(func(s series) map[string]figure { return s.years }, keepYears)
	f.Quarters = table(func(s series) map[string]figure { return s.quarters }, keepQuarters)
	f.Restated = all.restated()
	last := ""
	for _, list := range [][]Period{f.Years, f.Quarters} {
		if n := len(list); n > 0 {
			last = max(last, list[n-1].End)
		}
	}
	if unit == "USD" {
		f.EPS12 = all.lastYear(last)
	}
	return f
}

// lastYear are the diluted earnings a share of the twelve months until last:
// a year's, or the last year's with this year's so far in place of the same
// part of it.
func (all facts) lastYear(last string) *Amount {
	for _, tag := range tags["eps"] {
		by := map[span]figure{}
		year := span{}
		for _, x := range all[tag]["USD/shares"] {
			if !usable(x) || x.Start == "" {
				continue
			}
			k := span{x.Start, x.End}
			if x.Filed >= by[k].filed {
				by[k] = figure{v: *x.Value, filed: x.Filed}
			}
			if isYear(daysBetween(x.Start, x.End)) && x.End > year.end {
				year = k
			}
		}
		if year.end == "" {
			continue
		}
		if year.end == last {
			return &Amount{Value: by[year].v, Date: last, Filed: by[year].filed, Parts: []Part{{by[year].v, by[year].filed}}}
		}
		now := span{}
		for k := range by {
			if k.end == last && abs(daysBetween(year.end, k.start)) <= 5 && daysBetween(k.start, k.end) < 340 {
				now = k
			}
		}
		if now.end == "" {
			continue
		}
		for k, x := range by {
			if abs(daysBetween(year.start, k.start)) <= 5 && abs(daysBetween(k.end, now.end)-365) <= 10 && k != year {
				return &Amount{
					Value: math.Round((by[year].v+by[now].v-x.v)*1e4) / 1e4, Date: last,
					Filed: min(by[year].filed, by[now].filed, x.filed),
					Parts: []Part{{by[year].v, by[year].filed}, {by[now].v, by[now].filed}, {-x.v, x.filed}},
				}
			}
		}
	}
	return nil
}

func abs(n int) int { return max(n, -n) }

func isDate(s string) bool { _, err := time.Parse(time.DateOnly, s); return err == nil }

func daysBetween(a, b string) int {
	from, err := time.Parse(time.DateOnly, a)
	to, err2 := time.Parse(time.DateOnly, b)
	if err != nil || err2 != nil {
		return 0
	}
	return int(to.Sub(from).Hours() / 24)
}

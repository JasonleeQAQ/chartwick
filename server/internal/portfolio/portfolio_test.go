package portfolio

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"testing"
	"time"
)

type fake struct {
	closes map[string]Closes
	facts  map[string]Facts
	events map[string]Events
	now    time.Time
}

func (f *fake) service(doc []byte) *Service {
	now := f.now
	if now.IsZero() {
		now = time.Date(2026, 3, 27, 22, 0, 0, 0, time.UTC)
	}
	return New(Config{
		Now:       func() time.Time { return now },
		Normalize: func(s string) (string, bool) { return s, s != "" && !strings.ContainsAny(s, " <") },
		Doc:       func(string) ([]byte, int64, error) { return doc, 1, nil },
		Source: Source{
			Facts: func(s string) Facts { return f.facts[s] },
			Closes: func(_ context.Context, s string, _ bool) (Closes, error) {
				c, ok := f.closes[s]
				if !ok {
					return c, errors.New("no such symbol")
				}
				return c, nil
			},
			Events: func(_ context.Context, s string) Events { return f.events[s] },
		},
	})
}

func (f *fake) report(t *testing.T, doc []byte) *Report {
	t.Helper()
	r, err := f.service(doc).Report(context.Background(), "p")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := json.Marshal(r); err != nil {
		t.Fatal(err)
	}
	return r
}

func dayNumber(t *testing.T, year, month int) int {
	d, ok := dayOf(fmt.Sprintf("%04d-%02d-01", year, month))
	if !ok {
		t.Fatal("no such day")
	}
	return d
}

func on(date string) int {
	d, _ := dayOf(date)
	return d
}

// flat has the same price on every weekday between two dates.
func flat(from, to string, price float64) Closes {
	var c Closes
	for d := on(from); d <= on(to); d++ {
		if w := (d + 4) % 7; w != 0 && w != 6 {
			c.Days, c.Price = append(c.Days, d), append(c.Price, price)
		}
	}
	return c
}

func set(c Closes, date string, price float64) Closes {
	for i, d := range c.Days {
		if d >= on(date) {
			c.Price[i] = price
		}
	}
	return c
}

func market1() *fake {
	return &fake{
		closes: map[string]Closes{"US:A": set(flat("2026-01-01", "2026-03-27", 10), "2026-02-02", 12), "SPX": set(flat("2026-01-01", "2026-03-27", 100), "2026-02-02", 110), "FX:EURUSD": flat("2025-12-01", "2026-03-27", 1.25)},
		facts:  map[string]Facts{"US:A": {Currency: "USD", Kind: "stock", Dividends: true}, "US:GONE": {Currency: "USD", Kind: "stock"}, "KRX:K": {Currency: "KRW", Kind: "stock"}, "CME:NQ": {Currency: "USD", Kind: "future", Point: 20}},
		events: map[string]Events{"US:A": {Known: true}},
	}
}

func portfolio(rest string, txs ...string) []byte {
	for i := range txs {
		txs[i] = fmt.Sprintf(`{"id":"t%d","seq":%d,%s}`, i, i, txs[i])
	}
	return []byte(fmt.Sprintf(`{"name":"x","currency":"USD","benchmark":"SPX"%s,"txs":[%s]}`, rest, strings.Join(txs, ",")))
}

func trade(kind, date, qty, price string) string {
	return fmt.Sprintf(`"type":%q,"date":%q,"symbol":"US:A","qty":%q,"price":%q`, kind, date, qty, price)
}

func holding(t *testing.T, r *Report, symbol string, short bool) Holding {
	t.Helper()
	for _, h := range r.Holdings {
		if h.Symbol == symbol && h.Short == short {
			// What there is and what came out, less what was put in, is the whole gain.
			if v := h.Value; v != nil {
				if off := *v + h.Out - h.In - (*v - h.Cost + h.Realised + h.Income - h.Fees); math.Abs(off) > 1e-9 {
					t.Errorf("the gains of %s do not add up by %v", symbol, off)
				}
			}
			return h
		}
	}
	t.Fatalf("%s is not among %+v", symbol, r.Holdings)
	return Holding{}
}

func equal(t *testing.T, what string, got, want float64) {
	t.Helper()
	if math.Abs(got-want) > 1e-9 {
		t.Errorf("%s = %v, want %v", what, got, want)
	}
}

func codes(r *Report) string {
	var out []string
	for _, p := range r.Problems {
		out = append(out, p.Tx+":"+p.Code+":"+p.Counted)
	}
	return strings.Join(out, " ")
}

func TestSellMoreThanIsHeld(t *testing.T) {
	r := market1().report(t, portfolio("", trade("buy", "2026-01-05", "10", "10"), trade("sell", "2026-02-10", "15", "12"), trade("sell", "2026-02-11", "1", "12"), trade("cover", "2026-02-11", "1", "12")))
	if got := codes(r); got != "t1:too_much:part t2:nothing_held:none t3:nothing_held:none" || r.Problems[0].Held != "10" {
		t.Errorf("problems %s, held %s", got, r.Problems[0].Held)
	}
	h := holding(t, r, "US:A", false)
	if h.Qty != "0" || h.Cost != 0 {
		t.Errorf("there is still %s for %v", h.Qty, h.Cost)
	}
	equal(t, "realised", h.Realised, 20)
}

func TestSameDay(t *testing.T) {
	r := market1().report(t, portfolio("", trade("buy", "2026-02-10", "10", "11"), trade("sell", "2026-02-10", "10", "12.5"), trade("buy", "2026-02-10", "4", "12")))
	h := holding(t, r, "US:A", false)
	if h.Qty != "4" || len(r.Problems) != 0 {
		t.Errorf("quantity %s, problems %s", h.Qty, codes(r))
	}
	equal(t, "realised", h.Realised, 15)
	equal(t, "cost", h.Cost, 48)
	// 158 were put in, and 48 are left with 125 taken out.
	equal(t, "growth", *r.Series.Growth[0], math.Round(173.0/158*1e6)/1e6)
}

func TestFractionsDoNotDrift(t *testing.T) {
	list := []string{}
	for range 1000 {
		list = append(list, trade("buy", "2026-02-10", "0.1", "0.3"))
	}
	for range 999 {
		list = append(list, trade("sell", "2026-02-11", "0.1", "0.3"))
	}
	r := market1().report(t, portfolio("", list...))
	h := holding(t, r, "US:A", false)
	if h.Qty != "0.1" || h.Cost != 0.03 || h.Realised != 0 || h.In != 30 {
		t.Errorf("after 999 of 1000 sales: %s for %v, realised %v, in %v", h.Qty, h.Cost, h.Realised, h.In)
	}
	third := market1().report(t, portfolio("", trade("buy", "2026-02-10", "3", "10"), trade("buy", "2026-02-10", "4", "11.11"), trade("sell", "2026-02-11", "1", "12"), trade("sell", "2026-02-11", "2.3333333333", "12"), trade("sell", "2026-02-11", "3.6666666667", "12")))
	h = holding(t, third, "US:A", false)
	if h.Qty != "0" || h.Cost != 0 || h.OwnCost != 0 {
		t.Errorf("a closed holding still has %s for %v", h.Qty, h.Cost)
	}
	if want := 84 - 74.44; h.Realised != want && math.Abs(h.Realised-want) > 1e-13 {
		t.Errorf("realised %v, want %v", h.Realised, want)
	}
}

func TestClosedAndOpenedAgain(t *testing.T) {
	r := market1().report(t, portfolio("", trade("buy", "2026-01-05", "10", "10"), trade("sell", "2026-01-12", "10", "10"), trade("buy", "2026-02-10", "5", "12")))
	h := holding(t, r, "US:A", false)
	equal(t, "average", h.Average, 12)
	equal(t, "value", r.Value, 60)
	if len(r.Holdings) != 1 {
		t.Errorf("%d holdings of one symbol", len(r.Holdings))
	}
	// While nothing was held nothing was earned, though the price rose.
	equal(t, "return", *r.Spans[len(r.Spans)-1].Return, 0)
	equal(t, "of the benchmark", *r.Spans[len(r.Spans)-1].Benchmark, 0.1)
}

func TestNoPriceAnyMore(t *testing.T) {
	f := market1()
	f.closes["US:A"] = flat("2026-01-01", "2026-01-30", 10)
	r := f.report(t, portfolio("", trade("buy", "2026-01-05", "10", "10"), `"type":"buy","date":"2026-01-06","symbol":"US:GONE","qty":"2","price":"7"`))
	equal(t, "value", r.Value, 114)
	if len(r.Gaps) != 2 || !slices.Equal(r.Failed, []string{"US:GONE"}) {
		t.Fatalf("gaps %+v, failed %v", r.Gaps, r.Failed)
	}
	for _, g := range r.Gaps {
		want := Gap{Symbol: "US:GONE", From: "2026-01-06", To: "2026-03-27", Why: "none", Used: "trade", Price: 7, Of: "2026-01-06"}
		if g.Symbol == "US:A" {
			want = Gap{Symbol: "US:A", From: "2026-02-10", To: "2026-03-27", Why: "after", Used: "close", Price: 10, Of: "2026-01-30"}
		}
		if g.to = 0; *g != want {
			t.Errorf("gap %+v, want %+v", g, want)
		}
	}
	if h := holding(t, r, "US:GONE", false); !h.Traded || h.PriceOn != "2026-01-06" {
		t.Errorf("%+v", h)
	}
}

func TestShort(t *testing.T) {
	for _, rest := range []string{"", `,"cash":"on"`} {
		r := market1().report(t, portfolio(rest, `"type":"deposit","date":"2026-01-02","amount":"1000"`, trade("short", "2026-01-05", "10", "10")+`,"fee":"1"`, trade("cover", "2026-02-10", "4", "12"), `"type":"dividend","date":"2026-02-12","symbol":"US:A","amount":"3"`))
		h := holding(t, r, "US:A", true)
		equal(t, "cost", h.Cost, 59.4)
		equal(t, "value", *h.Value, 2*59.4-72)
		equal(t, "realised", h.Realised, 39.6-48)
		equal(t, "income", h.Income, -3)
		if len(r.Income) != 1 || r.Income[0].Year != 2026 || r.Income[0].Months != [12]float64{1: -3} || r.Income[0].Total != -3 {
			t.Errorf("income by month %+v", r.Income)
		}
		equal(t, "value of all", r.Value, 1000+99-48-72-3)
	}
}

func TestSplitAndOffers(t *testing.T) {
	f := market1()
	// Four for one on 2 March; the closes are in the shares of today.
	f.closes["US:A"] = flat("2026-01-01", "2026-03-27", 25)
	f.events["US:A"] = Events{Known: true, Splits: []Division{{Day: on("2026-03-02"), New: 4, Old: 1, Plain: true}}, Paid: []Paid{{Day: on("2026-02-10"), Amount: 0.25, Currency: "USD"}, {Day: on("2026-03-10"), Amount: 0.25, Currency: "USD"}, {Day: on("2025-12-10"), Amount: 0.25}}}
	r := f.report(t, portfolio("", trade("buy", "2026-01-05", "3", "100")))
	equal(t, "value before the split", r.Series.Value[0], 300)
	equal(t, "value while it is not entered", r.Value, 75)
	if len(r.Offers) != 3 || len(r.Problems) != 0 {
		t.Fatalf("offers %+v, problems %s", r.Offers, codes(r))
	}
	if o := r.Offers[0]; o.Kind != Dividend || o.Amount != "3" || o.Each != "1" || o.Held != "3" {
		t.Errorf("the dividend before the split: %+v", o)
	}
	if o := r.Offers[1]; o.Kind != Split || o.Ratio != "4:1" || o.Date != "2026-03-02" || o.Key != "split:US:A:2026-03-02" {
		t.Errorf("the split: %+v", o)
	}
	r = f.report(t, portfolio(`,"skip":["dividend:US:A:2026-03-10"]`, trade("buy", "2026-01-05", "3", "100"), `"type":"split","date":"2026-03-02","symbol":"US:A","ratio":"4:1"`, `"type":"dividend","date":"2026-02-20","symbol":"US:A","amount":"3"`))
	equal(t, "value with the split", r.Value, 300)
	if len(r.Offers) != 0 {
		t.Errorf("still offered: %+v", r.Offers)
	}
	equal(t, "return", *r.Spans[len(r.Spans)-1].Return, 0.01)
	// A price of today's shares entered for a day before the split.
	r = f.report(t, portfolio("", trade("buy", "2026-01-05", "12", "25")))
	if got := codes(r); got != "t0:price_far:all" || r.Problems[0].Close != "100" {
		t.Errorf("problems %s", got)
	}
}

func TestCurrencies(t *testing.T) {
	f := market1()
	doc := strings.Replace(string(portfolio("", trade("buy", "2026-01-05", "10", "10"), `"type":"buy","date":"2026-01-06","symbol":"KRX:K","qty":"100","price":"1600"`, `"type":"buy","date":"2026-01-07","symbol":"KRX:K","qty":"100","price":"1600","rate":"0.000625"`)), `"USD"`, `"EUR"`, 1)
	r := f.report(t, []byte(doc))
	if got := codes(r); got != "" {
		// The rate that is entered later holds for the day before too.
		t.Errorf("problems %s", got)
	}
	equal(t, "value", r.Value, 10*12/1.25+200)
	if len(r.Rates) != 2 || !slices.Equal(r.Rates[0].Pairs, []string{"FX:EURUSD"}) || len(r.Rates[1].Pairs) != 0 || !r.Benchmark.Known {
		t.Errorf("rates %+v", r.Rates)
	}
	r = f.report(t, portfolio("", `"type":"buy","date":"2026-01-06","symbol":"KRX:K","qty":"100","price":"1600"`))
	if got := codes(r); got != "t0:no_rate:none" || r.Holdings[0].Value != nil || r.Value != 0 || r.Holdings[0].OwnCost != 160000 {
		t.Errorf("problems %s, %+v", got, r.Holdings[0])
	}
}

// A pair that has no close for weeks still converts, and says from when.
func TestOldRateIsTold(t *testing.T) {
	f := market1()
	f.closes["FX:EURUSD"] = flat("2026-01-01", "2026-02-02", 1.25)
	doc := strings.Replace(string(portfolio("", trade("buy", "2026-01-05", "10", "10"))), `"USD"`, `"EUR"`, 1)
	r := f.report(t, []byte(doc))
	equal(t, "value", r.Value, 10*12/1.25)
	if len(r.Gaps) != 1 || r.Gaps[0].Symbol != "FX:EURUSD" || r.Gaps[0].Why != "after" || r.Gaps[0].Of != "2026-02-02" || r.Gaps[0].From != "2026-02-13" {
		t.Errorf("gaps %+v", r.Gaps)
	}
}

// The pairs of the charts go back two years, purchases further.
func TestRatesBeforeThePair(t *testing.T) {
	f := market1()
	f.closes["HK:T"] = flat("2023-01-02", "2026-03-27", 300)
	f.closes["FX:USDHKD"] = flat("2025-01-01", "2026-03-27", 8)
	f.facts["HK:T"] = Facts{Currency: "HKD", Kind: "stock"}
	s := f.service(portfolio("", `"type":"buy","date":"2023-03-15","symbol":"HK:T","qty":"100","price":"250"`))
	asked := 0
	s.load.src.Older = func(_ context.Context, list []string) (map[string]Closes, error) {
		asked++
		if !slices.Contains(list, "HKD") {
			t.Errorf("asked for %v", list)
		}
		return map[string]Closes{"HKD": flat("1999-01-04", "2026-03-26", 0.1275)}, nil
	}
	s.cfg.Source.Older = s.load.src.Older
	for range 3 {
		clear(s.last)
		r, err := s.Report(context.Background(), "p")
		if err != nil || codes(r) != "" || len(r.Gaps) != 0 {
			t.Fatalf("%v, problems %s, gaps %+v", err, codes(r), r.Gaps)
		}
		h := holding(t, r, "HK:T", false)
		equal(t, "cost", h.Cost, 100*250*0.1275)
		equal(t, "value", *h.Value, 100*300/8.0)
		equal(t, "the first value", r.Series.Value[0], 100*300*0.1275)
		if x := r.Rates[0]; x.Older != "2025-01-01" || x.On != "2026-03-27" || !slices.Contains(r.Sources, olderSource) {
			t.Errorf("%+v, sources %v", x, r.Sources)
		}
	}
	// One that begins with the pair needs none.
	s = f.service(portfolio("", `"type":"buy","date":"2025-03-15","symbol":"HK:T","qty":"100","price":"250"`))
	s.cfg.Source.Older = func(context.Context, []string) (map[string]Closes, error) { asked++; return nil, nil }
	s.load.src.Older = s.cfg.Source.Older
	if r, err := s.Report(context.Background(), "p"); err != nil || r.Rates[0].Older != "" || asked != 1 {
		t.Errorf("%v, asked %d times, %+v", err, asked, r)
	}
}

func TestFutureCountsWithItsSize(t *testing.T) {
	f := market1()
	f.closes["CME:NQ"] = flat("2026-01-01", "2026-03-27", 20100)
	r := f.report(t, portfolio("", `"type":"buy","date":"2026-01-06","symbol":"CME:NQ","qty":"1","price":"20000"`))
	h := holding(t, r, "CME:NQ", false)
	equal(t, "gain", *h.Value-h.Cost, 2000)
	equal(t, "average", h.Average, 20000)
}

func TestWhatCannotBeRead(t *testing.T) {
	r := market1().report(t, portfolio("", trade("buy", "2026-02-30", "1", "1"), trade("buy", "2026-02-10", "1e9", "1"), trade("buy", "2027-02-10", "1", "1"), trade("buy", "2026-02-10", "-1", "1"), trade("buy", "2026-02-10", "1", ""), trade("gift", "2026-02-10", "1", "1"),
		`"type":"buy","date":"2026-02-10","symbol":"<b>","qty":"1","price":"1"`, `"type":"buy","date":5`, trade("buy", "2026-02-10", "0", "1"), trade("buy", "2026-02-10", "1", "0"), `"type":"split","date":"2026-02-10","symbol":"US:A","ratio":"1:0"`))
	want := "t0:date:none t1:number:none t2:future:none t3:number:none t4:number:none t5:unreadable:none t6:symbol:none t7:unreadable:none t8:number:none t10:number:none"
	if got := codes(r); got != want {
		t.Errorf("problems\n%s, want\n%s", got, want)
	}
	if h := holding(t, r, "US:A", false); h.Qty != "1" {
		t.Errorf("a gift of one share gave %s", h.Qty)
	}
	for _, bad := range []string{"", "[]", "{}", `{"txs":5}`} {
		if _, _, err := market1().service(nil).Check(context.Background(), []byte(bad)); !errors.Is(err, ErrDocument) {
			t.Errorf("%q: %v", bad, err)
		}
	}
	if r := market1().report(t, portfolio("")); r.From != "" || r.Holdings == nil || len(r.Spans) != 0 {
		t.Errorf("an empty one: %+v", r)
	}
}

func TestLimits(t *testing.T) {
	list := []string{}
	for i := range MaxTxs + 1 {
		list = append(list, fmt.Sprintf(`"type":"buy","date":"2026-02-10","symbol":"S%d","qty":"1","price":"1"`, i%(MaxSymbols+1)))
	}
	problems, more, err := market1().service(nil).Check(context.Background(), portfolio("", list...))
	if err != nil {
		t.Fatal(err)
	}
	n := map[string]int{}
	for _, p := range problems {
		n[p.Code]++
	}
	if n[tooMany] != 1 || n[tooManySyms] != MaxTxs/(MaxSymbols+1) || more != 0 {
		t.Errorf("%v and %d more", n, more)
	}
}

func TestPendingAndLater(t *testing.T) {
	f := market1()
	s := f.service(portfolio("", trade("buy", "2026-01-05", "10", "10")))
	slow, asked := make(chan struct{}), 0
	inner := s.load.src.Closes
	s.load.src.Closes = func(ctx context.Context, sym string, total bool) (Closes, error) {
		if sym == "US:A" {
			asked++
			<-slow
		}
		return inner(ctx, sym, total)
	}
	d, _ := Read(portfolio("", trade("buy", "2026-01-05", "10", "10")), s.cfg.Normalize, s.today())
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	got := s.load.need(ctx, []want{{"closes", "US:A"}, {"closes", "SPX"}}, d.txs[0].day)
	if got[want{"closes", "US:A"}].entry != nil || got[want{"closes", "SPX"}].entry == nil {
		t.Errorf("before it came: %v", got)
	}
	close(slow)
	r, err := s.Report(context.Background(), "p")
	if err != nil || len(r.Pending) != 0 || r.Value != 120 || asked != 1 {
		t.Errorf("%v: pending %v, value %v, asked %d times", err, r.Pending, r.Value, asked)
	}
}

func TestDec(t *testing.T) {
	for in, want := range map[string]string{"0.10": "0.1", "100": "100", "0": "0", "0.0000000001": "0.0000000001", "007.5": "7.5"} {
		if d, ok := ParseDec(in); !ok || d.String() != want {
			t.Errorf("%s became %s", in, d)
		}
	}
	for _, bad := range []string{"", ".5", "5.", "1,5", "-1", "+1", "1e5", "0.00000000001", "1234567890123456", "NaN", "1 "} {
		if _, ok := ParseDec(bad); ok {
			t.Errorf("%q was read", bad)
		}
	}
	a, _ := ParseDec("2")
	b, _ := ParseDec("3")
	if got := a.Div(b).String(); got != "0."+strings.Repeat("6", 23)+"7" {
		t.Errorf("2/3 = %s", got)
	}
	if got := a.Neg().Div(b).String(); got != "-0."+strings.Repeat("6", 23)+"7" {
		t.Errorf("-2/3 = %s", got)
	}
}

func TestMoneyWeighted(t *testing.T) {
	year := []flow{{0, -100}, {365, 110}}
	if r, ok := moneyWeighted(year); !ok || math.Abs(r-0.1) > 1e-12 {
		t.Errorf("a year of 10%%: %v", r)
	}
	if r, ok := moneyWeighted([]flow{{0, -100}, {365, 10}}); !ok || math.Abs(r+0.9) > 1e-12 {
		t.Errorf("a loss of 90%%: %v", r)
	}
	if _, ok := moneyWeighted([]flow{{0, 100}, {365, 10}}); ok {
		t.Error("only money that came out has no rate")
	}
	if r, ok := moneyWeighted([]flow{{0, -100}, {30, 100}}); !ok || r != 0 {
		t.Errorf("nothing gained: %v", r)
	}
}

func BenchmarkReport(b *testing.B) {
	f := &fake{closes: map[string]Closes{"SPX": flat("2010-01-01", "2026-03-27", 100)}, facts: map[string]Facts{}, events: map[string]Events{}}
	list := []string{}
	for i := range MaxTxs {
		s := fmt.Sprintf("S%d", i%MaxSymbols)
		f.closes[s] = f.closes["SPX"]
		f.facts[s] = Facts{Currency: "USD"}
		list = append(list, fmt.Sprintf(`"type":"buy","date":%q,"symbol":%q,"qty":"1.5","price":"100.25","fee":"1"`, dateText(on("2010-01-04")+i%5900), s))
	}
	s := f.service(nil)
	doc := portfolio("", list...)
	for b.Loop() {
		d, err := Read(doc, s.cfg.Normalize, s.today())
		if err != nil {
			b.Fatal(err)
		}
		if _, err := s.work(context.Background(), d); err != nil {
			b.Fatal(err)
		}
	}
}

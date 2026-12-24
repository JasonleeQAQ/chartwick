package indicators

import (
	"context"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"testing"
	"time"

	"chartwick/internal/bars"
	"chartwick/internal/company"
	"chartwick/internal/events"
	"chartwick/internal/macro"
	"chartwick/internal/provider"
)

type calendar struct{ reply events.Reply }

func (c calendar) Get(_ context.Context, symbol string) events.Reply {
	if symbol != "US:AAPL" {
		return events.Reply{Symbol: symbol, Status: "none"}
	}
	return c.reply
}

func TestScriptsReadEventsAndRates(t *testing.T) {
	now := time.Date(2026, 3, 20, 20, 0, 0, 0, time.UTC)
	eng, m := marketEngine(t, now)
	m.factor = map[string]float64{"US:AAPL": 1, "FX:EURUSD": 0.001}
	eps, guess, later := 1.5, 1.4, 9.0
	list := []events.Event{
		{Kind: events.Dividend, Date: "2026-02-10", Amount: 0.25, Currency: "USD"},
		{Kind: events.Earnings, Date: "2026-02-18", Period: "Dec 2025", EPS: &eps, Forecast: &guess},
		{Kind: events.Split, Date: "2026-03-03", Ratio: "4:1"},
		{Kind: events.Earnings, Date: "2026-05-01", Forecast: &later, Expected: true},
	}
	eng.events = calendar{events.Reply{Symbol: "US:AAPL", Status: "ok", Events: list}}
	src := `//@version=6
indicator("x")
plot(request.dividends(syminfo.tickerid), "paid")
plot(request.dividends(syminfo.tickerid, dividends.net), "after tax")
plot(request.earnings(syminfo.tickerid), "earned")
plot(request.earnings(syminfo.tickerid, earnings.estimate), "expected")
plot(request.splits(syminfo.tickerid, splits.numerator), "new")
plot(request.splits(syminfo.tickerid, splits.denominator), "old")
plot(request.financial(syminfo.tickerid, "TOTAL_REVENUE", "FQ", ignore_invalid_symbol = true), "sold")
plot(request.currency_rate("EUR", "USD"), "euro")
plot(request.currency_rate("USD", "EUR"), "dollar")
`
	run := func(symbol string) func(name string, day string) float64 {
		res := plotsOf(t, eng, RunRequest{Symbol: symbol, TF: "1D", Source: src, Limit: 100})
		return func(name, day string) float64 {
			for _, p := range res.Plots {
				if p.Title != name {
					continue
				}
				v := math.NaN()
				for i, at := range res.T {
					if time.Unix(at, 0).UTC().Format(time.DateOnly) <= day {
						v = p.Values[i]
					}
				}
				return v
			}
			t.Fatalf("no plot %q", name)
			return 0
		}
	}
	at := run("US:AAPL")
	same := func(a, b float64) bool { return math.Abs(a-b) < 1e-9 || a != a && b != b }
	na := math.NaN()
	for _, c := range []struct {
		name, day string
		want      float64
	}{
		{"paid", "2026-02-08", na}, {"paid", "2026-02-11", 0.25}, {"after tax", "2026-03-19", na},
		{"earned", "2026-02-18", na}, {"earned", "2026-02-19", 1.5}, {"earned", "2026-03-19", 1.5}, {"expected", "2026-03-19", 1.4},
		{"new", "2026-03-01", na}, {"new", "2026-03-19", 4}, {"old", "2026-03-19", 1}, {"sold", "2026-03-19", na},
	} {
		if got := at(c.name, c.day); !same(got, c.want) {
			t.Errorf("%s on %s: %v, want %v", c.name, c.day, got, c.want)
		}
	}
	euro, dollar := at("euro", "2026-03-19"), at("dollar", "2026-03-19")
	if !(euro > 1) || !same(euro*dollar, 1) {
		t.Errorf("euro %v, dollar %v", euro, dollar)
	}

	// A market without events has none; a source that is down says so.
	m.factor["BTCUSDT"] = 1
	if v := run("BTCUSDT")("paid", "2026-03-19"); v == v {
		t.Errorf("a coin pays %v", v)
	}
	eng.events = calendar{events.Reply{Symbol: "US:AAPL", Status: "unavailable"}}
	_, serr, err := eng.Run(context.Background(), RunRequest{Symbol: "US:AAPL", TF: "1D", Source: src + "\n", Limit: 100})
	if err != nil || serr == nil {
		t.Errorf("%v %v", serr, err)
	}
}

type filings struct {
	company.Reply[company.Statements]
}

func (f filings) Statements(_ context.Context, symbol string) company.Reply[company.Statements] {
	if symbol != "US:AAPL" {
		return company.Reply[company.Statements]{Symbol: symbol, Status: "none"}
	}
	return f.Reply
}

// A figure is there from the day after its filing, not from the end of its quarter.
func TestScriptsReadStatements(t *testing.T) {
	eng, m := marketEngine(t, time.Date(2026, 3, 20, 20, 0, 0, 0, time.UTC))
	m.factor = map[string]float64{"US:AAPL": 1, "BTCUSDT": 1}
	s := company.Statements{Currency: "USD", Years: map[string][]company.Dated{}, Quarters: map[string][]company.Dated{
		"revenue": {{End: "2025-09-30", Filed: "2025-10-30", V: 90}, {End: "2025-12-31", Filed: "2026-02-10", V: 100}},
		"eps":     {{End: "2025-09-30", Filed: "2025-10-30", V: 1}, {End: "2025-12-31", Filed: "2026-02-10", V: 2}},
	}}
	eng.company = filings{company.Reply[company.Statements]{Symbol: "US:AAPL", Status: "ok", Data: &s}}
	src := `//@version=6
indicator("x")
plot(request.financial(syminfo.tickerid, "TOTAL_REVENUE", "FQ"), "sold")
plot(request.financial(syminfo.tickerid, "TOTAL_REVENUE", "FQ", currency = "EUR"), "in euros")
plot(request.financial(syminfo.tickerid, "NO_SUCH_THING", "FQ"), "nothing")
`
	for _, c := range []struct{ symbol, plot, day, want string }{
		{"US:AAPL", "sold", "2026-02-09", "90"}, {"US:AAPL", "sold", "2026-02-10", "90"}, {"US:AAPL", "sold", "2026-02-11", "100"},
		{"US:AAPL", "in euros", "2026-03-19", "NaN"}, {"US:AAPL", "nothing", "2026-03-19", "NaN"}, {"BTCUSDT", "sold", "2026-03-19", "NaN"},
	} {
		res := plotsOf(t, eng, RunRequest{Symbol: c.symbol, TF: "1D", Source: src, Limit: 100})
		got := "no bar"
		for _, p := range res.Plots {
			for i, at := range res.T {
				if p.Title == c.plot && time.Unix(at, 0).UTC().Format(time.DateOnly) == c.day {
					got = fmt.Sprint(p.Values[i])
				}
			}
		}
		if got != c.want {
			t.Errorf("%s of %s on %s: %s, want %s", c.plot, c.symbol, c.day, got, c.want)
		}
	}

	// Without the splits earnings a share cannot be told, the revenue can.
	s.SplitsUnknown = true
	eps := "//@version=6\nindicator(\"y\")\nplot(request.financial(syminfo.tickerid, \"EARNINGS_PER_SHARE_DILUTED\", \"FQ\"))\n"
	if _, serr, err := eng.Run(t.Context(), RunRequest{Symbol: "US:AAPL", TF: "1D", Source: eps, Limit: 100}); err != nil || serr == nil {
		t.Errorf("%v %v", serr, err)
	}
	if _, serr, err := eng.Run(t.Context(), RunRequest{Symbol: "US:AAPL", TF: "1D", Source: src + "\n", Limit: 100}); err != nil || serr != nil {
		t.Errorf("%v %v", serr, err)
	}
}

// The price to the earnings is of the price that was paid, also where the
// chart has the dividends taken out of its older bars, and is told of no
// company that files no quarters.
func TestThePriceAgainstTheReports(t *testing.T) {
	eng, m := marketEngine(t, time.Date(2026, 3, 20, 20, 0, 0, 0, time.UTC))
	m.factor = map[string]float64{"US:AAPL": 1}
	four := func(v float64) (list []company.Dated) {
		for _, end := range []string{"2025-03-31", "2025-06-30", "2025-09-30", "2025-12-31"} {
			list = append(list, company.Dated{End: end, Filed: "2026-02-10", V: v})
		}
		return list
	}
	s := company.Statements{Currency: "USD", Years: map[string][]company.Dated{}, Quarters: map[string][]company.Dated{"revenue": four(100), "eps": four(2), "shares": four(10)}}
	fresh := func() *Engine { // a result is kept for a while
		return NewEngine(eng.bars, eng.mapper, nil, Config{Now: eng.now, Company: filings{company.Reply[company.Statements]{Symbol: "US:AAPL", Status: "ok", Data: &s}}})
	}
	req := RunRequest{ID: "lib:financials", Symbol: "US:AAPL", TF: "1D", Limit: 100, Inputs: map[string]any{"Item": "Price to earnings"}}
	last := func() float64 {
		res := plotsOf(t, fresh(), req)
		if len(res.Plots) != 2 || res.Plots[0].NoStatus || !res.Plots[1].NoStatus {
			t.Fatalf("%+v", res.Plots)
		}
		return res.Plots[0].Values[len(res.T)-2]
	}
	if v := last(); v < 100 || v > 400 {
		t.Errorf("price to earnings %v", v)
	}
	if !slices.ContainsFunc(m.asked, func(s string) bool { return strings.HasPrefix(s, "US:AAPL ") && provider.SplitsOnly(s) }) {
		t.Errorf("asked for %v", m.asked)
	}
	// The newest bar has the price of the chart where the source has no other yet.
	newest := func() float64 {
		eng, m = marketEngine(t, time.Date(2026, 3, 20, 20, 0, 0, 0, time.UTC))
		m.factor, m.late = map[string]float64{"US:AAPL": 1}, true
		res := plotsOf(t, fresh(), req)
		return res.Plots[0].Values[len(res.T)-1]
	}
	if v, want := newest(), (1000+float64((31+28+19)*24+20))/8; v != want {
		t.Errorf("price to earnings of the newest bar %v, want %v", v, want)
	}
	s.Years, s.Quarters = s.Quarters, map[string][]company.Dated{}
	if v := last(); v == v {
		t.Errorf("of a receipt %v", v)
	}
}

type chains struct{ of company.Chain }

func (c chains) Chain(_ context.Context, symbol, base string) company.Reply[company.Chain] {
	if base != "BTC" {
		return company.Reply[company.Chain]{Symbol: symbol, Status: "unavailable"}
	}
	return company.Reply[company.Chain]{Symbol: symbol, Status: "ok", AsOf: 1 << 40, Data: &c.of}
}

// The figure of a day is on the bar of the day after, when it is out.
func TestScriptsReadCoins(t *testing.T) {
	eng, m := marketEngine(t, time.Date(2026, 3, 20, 20, 0, 0, 0, time.UTC))
	m.factor = map[string]float64{"US:AAPL": 1, "BTCUSDT": 1, "ETHUSDT": 1}
	day := time.Date(2026, 3, 10, 0, 0, 0, 0, time.UTC).Unix() / 86_400
	eng.chains = chains{company.Chain{Code: "BTC", Series: map[string]company.Days{"fees": {First: day, V: []float64{5, 6, 7}}}}}
	src := `//@version=6
indicator("x")
plot(request.financial(syminfo.tickerid, "COIN_FEES", "D"), "fees")
plot(request.financial(syminfo.tickerid, "COIN_FEES", "D", currency = "EUR"), "in euros")
plot(request.financial(syminfo.tickerid, "COIN_FEES", "FQ"), "of a quarter")
plot(request.financial(syminfo.tickerid, "COIN_NOTHING", "D"), "nothing")
`
	for _, c := range []struct{ symbol, plot, day, want string }{
		{"BTCUSDT", "fees", "2026-03-10", "NaN"}, {"BTCUSDT", "fees", "2026-03-11", "5"}, {"BTCUSDT", "fees", "2026-03-12", "6"}, {"BTCUSDT", "fees", "2026-03-19", "7"},
		{"BTCUSDT", "in euros", "2026-03-19", "NaN"}, {"BTCUSDT", "of a quarter", "2026-03-19", "NaN"}, {"BTCUSDT", "nothing", "2026-03-19", "NaN"},
		{"US:AAPL", "fees", "2026-03-19", "NaN"},
	} {
		res := plotsOf(t, eng, RunRequest{Symbol: c.symbol, TF: "1D", Source: src, Limit: 100})
		got := "no bar"
		for _, p := range res.Plots {
			for i, at := range res.T {
				if p.Title == c.plot && time.Unix(at, 0).UTC().Format(time.DateOnly) == c.day {
					got = fmt.Sprint(p.Values[i])
				}
			}
		}
		if got != c.want {
			t.Errorf("%s of %s on %s: %s, want %s", c.plot, c.symbol, c.day, got, c.want)
		}
	}
	// A source that does not answer is said, not shown as nothing.
	if _, serr, err := eng.Run(t.Context(), RunRequest{Symbol: "ETHUSDT", TF: "1D", Source: src, Limit: 100}); err != nil || serr == nil {
		t.Errorf("%v %v", serr, err)
	}
}

type usFigures struct {
	out  time.Time
	fail error
}

func (e usFigures) Figure(_ context.Context, country, name string) ([]macro.Point, error) {
	if country != "US" || name != "UR" {
		return nil, macro.ErrNone
	}
	return []macro.Point{{T: 0, V: 4.2}, {T: e.out.UnixMilli(), V: 4.1}}, e.fail
}

func TestScriptsReadTheEconomy(t *testing.T) {
	now := time.Date(2026, 3, 20, 20, 0, 0, 0, time.UTC)
	eng, _ := marketEngine(t, now)
	eng.economy = usFigures{out: time.Date(2026, 3, 11, 4, 0, 0, 0, time.UTC)}
	src := `//@version=6
indicator("x")
plot(request.economic("US", "UR"), "jobless")
plot(request.economic("US", "UR", gaps = barmerge.gaps_on), "new")
plot(request.economic("CN", "UR"), "elsewhere")
`
	q := RunRequest{Symbol: "BTCUSDT", TF: "1D", Source: src, Limit: 20}
	res := plotsOf(t, eng, q)
	for i, at := range res.T {
		day := time.Unix(at, 0).UTC().Format(time.DateOnly)
		want, fresh := 4.2, math.NaN()
		if day >= "2026-03-11" {
			want = 4.1
		}
		if day == "2026-03-11" {
			fresh = 4.1
		}
		got := []float64{res.Plots[0].Values[i], res.Plots[1].Values[i], res.Plots[2].Values[i]}
		if got[0] != want || i > 0 && got[1] != fresh && got[1] == got[1] || i > 0 && fresh == fresh && got[1] != fresh || got[2] == got[2] {
			t.Errorf("%s: %v, want %v and %v", day, got, want, fresh)
		}
	}

	if res.Banks != nil {
		t.Errorf("banks %v of a figure of a bureau", res.Banks)
	}

	eng, _ = marketEngine(t, now)
	eng.economy = usFigures{fail: errors.New("down")}
	q.Source = "//@version=6\nindicator(\"x\")\nplot(request.economic(\"US\", \"UR\"))"
	if _, serr, err := eng.Run(context.Background(), q); err != nil || serr == nil || serr.Line != 3 {
		t.Errorf("a source that is down: %v, %v", serr, err)
	}
}

type policyRates struct{}

func (policyRates) Figure(_ context.Context, country, _ string) ([]macro.Point, error) {
	if country == "CN" {
		return nil, macro.ErrNone
	}
	return []macro.Point{{T: 0, V: 3}}, nil
}

// Whose rates a result has is said with it, for the words the banks ask for; also
// by a live update, when the machine goes on without asking again.
func TestAResultNamesTheBanks(t *testing.T) {
	now := time.Date(2026, 3, 20, 20, 0, 0, 0, time.UTC)
	m := &markets{factor: map[string]float64{"BTCUSDT": 1}, now: now.UnixMilli()}
	clock := func() time.Time { return now }
	store, err := bars.NewStore(m, bars.Config{Now: clock})
	if err != nil {
		t.Fatal(err)
	}
	eng := NewEngine(store, nil, nil, Config{Now: clock, Economy: policyRates{}})
	q := RunRequest{Symbol: "BTCUSDT", TF: "5m", Limit: 20, Source: `//@version=6
indicator("x")
plot(request.economic("US", "INTR"), "a")
plot(request.economic("DE", "policy"), "b")
plot(request.economic("EU", "INTR"), "c")
plot(request.economic("CN", "INTR"), "none")
plot(request.economic("JP", "UR"), "of another office")
`}
	first := plotsOf(t, eng, q)
	if want := []string{"EA", "US"}; !slices.Equal(first.Banks, want) {
		t.Errorf("banks %v, want %v", first.Banks, want)
	}
	now = now.Add(6 * time.Minute)
	m.now = now.UnixMilli()
	again := plotsOf(t, eng, q)
	if again.Rev == first.Rev {
		t.Fatal("no new bar")
	}
	if up := BuildLiveUpdate("k", first, again); !slices.Equal(again.Banks, first.Banks) || !slices.Equal(up.Banks, first.Banks) {
		t.Errorf("then %v, live %v", again.Banks, up.Banks)
	}
}

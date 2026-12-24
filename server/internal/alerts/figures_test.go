package alerts

import (
	"bytes"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

// firms are the made-up companies of a test.
type firms struct {
	eps      map[string]float64 // over four quarters
	shares   map[string]float64
	why      map[string]string
	results  map[string]Results
	followed []string
	asked    int
}

func (b *bench) companies() Companies {
	if b.firms == nil {
		b.firms = &firms{
			eps: map[string]float64{"US:SPY": 10, "US:AAPL": 5}, shares: map[string]float64{"US:SPY": 1e9, "US:AAPL": 1e10},
			why: map[string]string{}, results: map[string]Results{},
		}
	}
	return b.firms
}

func (f *firms) Covers(symbol string) bool { return f.shares[symbol] > 0 }
func (f *firms) Follow(symbols []string)   { f.followed = symbols }
func (f *firms) Look(string)               {}

func (f *firms) Worth(symbol string, price float64, _ time.Time) Worth {
	f.asked++
	if price == 0 {
		price = 100
	}
	return Worth{Price: price, Figure: func(id string) Figure {
		if why := f.why[symbol]; why != "" {
			return Figure{Why: why}
		}
		v := 0.0
		switch id {
		case "pe":
			v = price / f.eps[symbol]
		case "cap":
			v = price * f.shares[symbol]
		case "roe.t":
			v = 31.4
		default:
			return Figure{Why: "blank"}
		}
		return Figure{Value: &v, End: "2026-09-30", Source: "SEC, Sina"}
	}}
}

func (f *firms) Results(symbols []string) map[string]Results {
	out := map[string]Results{}
	for _, s := range symbols {
		out[s] = f.results[s]
	}
	return out
}

func figure(id, op string, level float64) Condition {
	return Condition{Left: Operand{Type: SrcFigure, Figure: id}, Op: op, Right: number(level)}
}

func reported(id, op string, right *Operand) Condition {
	return Condition{Left: Operand{Type: SrcReport, Figure: id}, Op: op, Right: right}
}

func forecast() *Operand { return &Operand{Type: SrcForecast} }

var bothRead = map[string]bool{ReportEPS: true, ReportRevenue: true}

func ptr(v float64) *float64 { return &v }

// judged looks at the figures after d and returns what was new in the log.
func (b *bench) judged(d time.Duration) []LogEntry {
	b.t.Helper()
	before := len(b.Log(0))
	b.clock.Lock()
	b.at = b.at.Add(d)
	b.clock.Unlock()
	b.LookAtFigures()
	log := b.Log(0)
	return log[:len(log)-before]
}

func TestAFigureCrosses(t *testing.T) {
	b := newBench(t)
	b.OnQuote("US:SPY", 320)
	in := on("US:SPY", "5m", TriggerBarClose, figure("pe", OpCrossingDown, 30))
	in.Session = "eth"
	a := b.create(in)
	if a.Type != TypeCompany || a.TF != "" || a.Session != "" || a.Trigger != TriggerEvery || a.Status != StatusActive || a.Kind != "other" {
		t.Fatalf("%+v", a)
	}
	if quotes, charts := b.RequiredFeeds(); !slices.Equal(quotes, []string{"US:SPY"}) || len(charts) > 0 {
		t.Errorf("%v %v", quotes, charts)
	}
	b.judged(0)
	if !slices.Equal(b.firms.followed, []string{"US:SPY"}) {
		t.Errorf("follows %v", b.firms.followed)
	}
	b.OnQuote("US:SPY", 299)
	asked := b.firms.asked
	if got := b.judged(4 * time.Minute); len(got) != 0 || b.firms.asked != asked {
		t.Fatalf("within five minutes: %+v, asked %d", got, b.firms.asked-asked)
	}
	got := b.judged(time.Minute)
	if len(got) != 1 {
		t.Fatalf("%+v", got)
	}
	e := got[0]
	if e.Message != "SPY P/E 29.9, crossing down 30 (price 299; to 2026-09-30; SEC, Sina)" || e.Type != TypeCompany || e.Price != 299 || e.Value == nil || *e.Value != 29.9 || e.Level != 30 || e.Symbol != "US:SPY" {
		t.Errorf("%+v", e)
	}
	if got := b.judged(6 * time.Minute); len(got) != 0 {
		t.Errorf("again: %+v", got)
	}
	// New earnings move it as well as a price does.
	b.firms.eps["US:SPY"] = 8
	b.judged(6 * time.Minute)
	b.firms.eps["US:SPY"] = 12
	if got := b.judged(6 * time.Minute); len(got) != 1 || *got[0].Value != 299.0/12 {
		t.Errorf("%+v", got)
	}
}

func TestAStateOfAFigure(t *testing.T) {
	b := newBench(t)
	b.OnQuote("US:SPY", 250)
	b.lists["l"] = []string{"US:SPY", "US:AAPL", "CRYPTO:BTC"}
	once := b.create(on("US:SPY", "", TriggerOnce, figure("pe", OpLess, 30)))
	b.judged(0)
	if a := b.get(once.ID); a.Status != StatusTriggered || a.TriggerCount != 1 {
		t.Errorf("what holds already is told of at once: %+v", a)
	}
	in := on("", "", TriggerEvery, figure("cap", OpGreater, 1e12))
	in.Watchlist, in.CooldownSec = "l", 3600
	in.Message = `{"s":"{{ticker}}","n":"{{figure.name}}","v":{{figure.value}},"l":{{figure.level}},"p":"{{figure.period}}","by":"{{figure.source}}","t":"{{figure.text}}"}`
	list := b.create(in)
	b.judged(0)
	if a := b.get(list.ID); a.Status != StatusActive || a.Symbols["BITSTAMP:BTC"] != ErrNoCompany || a.TriggerCount != 0 && a.TriggerCount != 1 {
		t.Errorf("%+v", a)
	}
	b.OnQuote("US:SPY", 1500)
	b.OnQuote("US:AAPL", 150)
	b.Update(list.ID, in) // the same: nothing begins anew
	got := b.judged(5 * time.Minute)
	if len(got) == 0 || !json.Valid([]byte(got[0].Message)) || !strings.Contains(got[0].Message, `"n":"market value"`) || !strings.Contains(got[0].Message, "above 1T") {
		t.Fatalf("%+v", got)
	}
	n := b.get(list.ID).TriggerCount
	b.judged(30 * time.Minute)
	if now := b.get(list.ID).TriggerCount; now > n+1 {
		t.Errorf("within the hour: %d after %d", now, n)
	}
	b.judged(time.Hour)
	if now := b.get(list.ID).TriggerCount; now < n+2 {
		t.Errorf("after the hour: %d after %d", now, n)
	}
}

func TestOnceForEachOfAList(t *testing.T) {
	b := newBench(t)
	b.lists["l"] = []string{"US:SPY", "US:AAPL", "CRYPTO:BTC"}
	in := on("", "", TriggerOnce, figure("pe", OpLess, 15))
	in.Watchlist = "l"
	a := b.create(in) // 10 and 20
	b.judged(0)
	if a = b.get(a.ID); a.TriggerCount != 1 || a.Status != StatusActive {
		t.Fatalf("%+v", a)
	}
	b.reopen()
	b.judged(6 * time.Minute)
	if a = b.get(a.ID); a.TriggerCount != 1 {
		t.Fatalf("again after a restart: %+v", a)
	}
	b.firms.eps["US:AAPL"] = 9
	if got := b.judged(6 * time.Minute); len(got) != 1 || got[0].Symbol != "US:AAPL" {
		t.Errorf("%+v", got)
	}
	if a = b.get(a.ID); a.Status != StatusTriggered || a.TriggerCount != 2 {
		t.Errorf("%+v", a)
	}
}

func TestAFigureThatIsNotThere(t *testing.T) {
	b := newBench(t)
	b.OnQuote("US:SPY", 320)
	b.firms.why["US:SPY"] = whyReading
	a := b.create(on("US:SPY", "", TriggerOnce, figure("pe", OpCrossingDown, 30)))
	b.judged(0)
	if a = b.get(a.ID); a.Status != StatusActive || a.Error != nil || a.Hint == nil || a.Hint.Code != HintReading || a.Hint.Zh == "" {
		t.Errorf("%+v %+v", a, a.Hint)
	}
	b.firms.why["US:SPY"] = ""
	b.judged(6 * time.Minute)
	b.firms.why["US:SPY"] = whyLoss
	b.judged(6 * time.Minute)
	if a = b.get(a.ID); a.Status != StatusError || a.Error.Code != ErrNoFigure || !strings.Contains(a.Error.Message, "lost money") {
		t.Errorf("%+v %+v", a, a.Error)
	}
	// It crossed while nothing was known, over a restart.
	b.reopen()
	b.firms.why["US:SPY"] = ""
	b.OnQuote("US:SPY", 280)
	if got := b.judged(6 * time.Minute); len(got) != 1 {
		t.Errorf("%+v", got)
	}
	if a = b.get(a.ID); a.Status != StatusTriggered {
		t.Errorf("%+v", a)
	}
}

func TestAReportAgainstItsForecast(t *testing.T) {
	b := newBench(t)
	old := &Report{Date: "2026-10-30", Period: "Sep 2026", Value: ptr(1.8), Forecast: ptr(1.7), Source: "Nasdaq"}
	b.firms.results["US:AAPL"] = Results{Read: bothRead, EPS: old, Next: &Ahead{Date: "2027-01-28"}}
	above := b.create(on("US:AAPL", "", TriggerEvery, reported(ReportEPS, OpGreater, forecast())))
	below := b.create(on("US:AAPL", "", TriggerEvery, reported(ReportEPS, OpLess, forecast())))
	number := b.create(on("US:AAPL", "", TriggerOnce, reported(ReportEPS, OpGreater, number(1.5))))
	if quotes, _ := b.RequiredFeeds(); len(quotes) != 0 {
		t.Errorf("a report needs no prices: %v", quotes)
	}
	if got := b.judged(0); len(got) != 0 {
		t.Fatalf("what is out already: %+v", got)
	}
	if a := b.get(above.ID); a.Hint == nil || a.Hint.Code != HintNoForecast || a.Status != StatusActive {
		t.Errorf("without a forecast it says so: %+v", a)
	}
	if a := b.get(number.ID); a.Hint != nil {
		t.Errorf("a number needs none: %+v", a.Hint)
	}
	b.firms.results["US:AAPL"] = Results{Read: bothRead, EPS: old, Next: &Ahead{Date: "2027-01-28", Forecast: ptr(2.5)}}
	b.judged(6 * time.Minute)
	if a := b.get(above.ID); a.Hint != nil {
		t.Errorf("%+v", a.Hint)
	}
	b.setClock(time.Date(2027, 1, 28, 22, 0, 0, 0, time.UTC))
	next := &Report{Date: "2027-01-28", Period: "Dec 2026", At: b.at.Add(-time.Hour).Unix(), Source: "Nasdaq"}
	b.firms.results["US:AAPL"] = Results{Read: bothRead, EPS: next}
	if got := b.judged(0); len(got) != 0 {
		t.Fatalf("without its figure: %+v", got)
	}
	b.reopen()
	next.Value = ptr(2.61)
	got := b.judged(6 * time.Minute)
	if len(got) != 1 || got[0].AlertID != number.ID || got[0].Message != "AAPL reported EPS 2.61 for Dec 2026, above 1.5 (Nasdaq)" {
		t.Fatalf("%+v", got)
	}
	next.Forecast = ptr(2.5)
	got = b.judged(6 * time.Minute)
	if len(got) != 1 || got[0].AlertID != above.ID || got[0].Message != "AAPL reported EPS 2.61 for Dec 2026: above the forecast of 2.5 by 4.4% (Nasdaq)" || got[0].BarTime != next.At {
		t.Fatalf("%+v", got)
	}
	if a := b.get(below.ID); a.TriggerCount != 0 || a.Status != StatusActive {
		t.Errorf("%+v", a)
	}
	// Another source has another day for it.
	next.Date = "2027-01-29"
	if got := b.judged(24 * time.Hour); len(got) != 0 {
		t.Errorf("twice: %+v", got)
	}
	// The next one never gets a forecast.
	b.setClock(time.Date(2027, 4, 30, 12, 0, 0, 0, time.UTC))
	b.firms.results["US:AAPL"] = Results{Read: bothRead, EPS: &Report{Date: "2027-04-29", Value: ptr(1), Source: "SEC"}}
	b.judged(0)
	if a := b.get(above.ID); a.Status != StatusActive || a.Hint == nil {
		t.Errorf("%+v", a)
	}
	b.judged(7 * 24 * time.Hour)
	if a := b.get(above.ID); a.Status != StatusError || a.Error.Code != ErrNoForecast || !strings.Contains(a.Error.Message, "2027-04-29") {
		t.Errorf("%+v", a)
	}
}

func TestReportsThatWereOut(t *testing.T) {
	b := newBench(t) // 16 December, 10:30 in New York
	b.firms.results["US:SPY"] = Results{Read: bothRead, Revenue: &Report{Date: "2026-09-15", Value: ptr(1e10)}}
	b.create(on("US:SPY", "", TriggerEvery, reported(ReportRevenue, OpGreater, number(1))))
	b.judged(0)
	b.firms.results["US:SPY"] = Results{Read: bothRead, Revenue: &Report{Date: "2026-12-15", Value: ptr(2e10)}}
	if got := b.judged(6 * time.Minute); len(got) != 0 {
		t.Errorf("read late, out the day before: %+v", got)
	}
	// One of today whose figure is still to come is waited for.
	b.firms.results["US:AAPL"] = Results{Read: bothRead, Revenue: &Report{Date: "2026-12-16"}}
	b.create(on("US:AAPL", "", TriggerEvery, reported(ReportRevenue, OpGreater, number(1e11))))
	b.judged(0)
	b.firms.results["US:AAPL"] = Results{Read: bothRead, Revenue: &Report{Date: "2026-12-16", Value: ptr(1.244e11), Period: "Dec 2026", Source: "SEC"}}
	if got := b.judged(6 * time.Minute); len(got) != 1 || got[0].Message != "AAPL reported revenue 124.4B for Dec 2026, above 100B (SEC)" {
		t.Errorf("%+v", got)
	}
}

func TestCompaniesThatCannotBe(t *testing.T) {
	b := newBench(t)
	for name, in := range map[string]UpsertInput{
		"no figure":        on("US:SPY", "", "", figure("", OpLess, 1)),
		"unknown":          on("US:SPY", "", "", figure("price", OpLess, 1)),
		"no company":       on("CRYPTO:BTC", "", "", figure("pe", OpLess, 1)),
		"no level":         on("US:SPY", "", "", Condition{Left: Operand{Type: SrcFigure, Figure: "pe"}, Op: OpLess}),
		"a price":          on("US:SPY", "", "", Condition{Left: Operand{Type: SrcFigure, Figure: "pe"}, Op: OpLess, Right: &Operand{Type: SrcPrice}}),
		"a forecast":       on("US:SPY", "", "", Condition{Left: Operand{Type: SrcFigure, Figure: "pe"}, Op: OpLess, Right: forecast()}),
		"channel":          on("US:SPY", "", "", figure("pe", OpInside, 1)),
		"a report crosses": on("US:SPY", "", "", reported(ReportEPS, OpCrossing, number(1))),
		"another report":   on("US:SPY", "", "", reported("ebitda", OpLess, number(1))),
		"revenue forecast": on("US:SPY", "", "", reported(ReportRevenue, OpLess, forecast())),
		"with a price":     on("US:SPY", "5m", "", figure("pe", OpLess, 1), cond(OpCrossing, 5)),
		"on the right":     on("US:SPY", "5m", "", Condition{Left: price(), Op: OpCrossing, Right: &Operand{Type: SrcFigure, Figure: "pe"}}),
		"price, forecast":  on("US:SPY", "5m", "", Condition{Left: price(), Op: OpCrossing, Right: forecast()}),
		"not a number":     on("US:SPY", "", "", figure("pe", OpLess, math.NaN())),
	} {
		if a, err := b.Create(in); err == nil {
			t.Errorf("%s: %+v", name, a)
		}
	}
}

func TestWhatIsKnownBefore(t *testing.T) {
	b := newBench(t)
	b.OnQuote("US:SPY", 200)
	b.firms.results["US:SPY"] = Results{Read: bothRead, Next: &Ahead{Date: "2027-01-28", Forecast: ptr(2.5)}}
	r, err := b.Company("US:SPY")
	if err != nil || !r.Covered || r.Price != 200 || *r.Figures["pe"].Value != 20 || r.Figures["ps"].Why != "blank" || !r.Forecasts[ReportEPS] || r.Forecasts[ReportRevenue] {
		t.Errorf("%+v %v", r, err)
	}
	if r, err := b.Company("CRYPTO:BTC"); err != nil || r.Covered || len(r.Figures) != 0 {
		t.Errorf("%+v %v", r, err)
	}
	if _, err := b.Company("<b>"); err == nil {
		t.Error("no symbol")
	}
}

// The three alerts of the owner stay as they are, byte for byte, and the
// version before finds nothing in its file that it does not know.
func TestAlertsOnCompaniesHaveTheirFile(t *testing.T) {
	dir := t.TempDir()
	raw, err := os.ReadFile(filepath.Join("testdata", "alerts_v2.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, alertsName), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	b := &bench{t: t, dir: dir, at: testStart, lists: map[string][]string{}}
	b.open()
	defer func() { b.Close() }()
	if err := b.Flush(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, figuresName)); err == nil {
		t.Error("a file for nothing")
	}
	a := b.create(on("US:SPY", "", "", figure("pe", OpCrossing, 30)))
	c := b.create(on("US:AAPL", "", TriggerEvery, reported(ReportEPS, OpLess, forecast())))
	b.judged(0)
	if err := b.Flush(); err != nil {
		t.Fatal(err)
	}
	if got := read(t, dir, alertsName); !bytes.Equal(got, raw) {
		t.Errorf("the owner's file changed:\n%s", got)
	}
	if _, err := os.Stat(filepath.Join(dir, eventsName)); err == nil {
		t.Error("they are no events")
	}
	var f figureFile
	if err := json.Unmarshal(read(t, dir, figuresName), &f); err != nil || f.Version != 1 || len(f.Alerts) != 2 || f.Alerts[0].ID != a.ID || len(f.States) != 2 {
		t.Errorf("%+v %v", f, err)
	}
	b.reopen()
	if list := b.List(); len(list) != 5 || b.get(a.ID).Conditions[0].Left.Figure != "pe" || b.get(c.ID).Conditions[0].Right.Type != SrcForecast {
		t.Errorf("%+v", list)
	}
	// One becomes one on a price, the other goes.
	if _, err := b.Update(a.ID, on("US:SPY", "", TriggerOnce, cond(OpCrossing, 5))); err != nil {
		t.Fatal(err)
	}
	if err := b.Delete(c.ID); err != nil {
		t.Fatal(err)
	}
	b.reopen()
	if list := b.List(); len(list) != 4 || b.get(a.ID).Type != TypePrice {
		t.Errorf("%+v", list)
	}
	if err := b.Delete(a.ID); err != nil {
		t.Fatal(err)
	}
	if err := b.Flush(); err != nil {
		t.Fatal(err)
	}
	if got := read(t, dir, alertsName); !bytes.Equal(got, raw) {
		t.Errorf("the owner's file changed:\n%s", got)
	}
}

func TestADamagedFiguresFileIsKept(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, figuresName), []byte(`{"version":1,"alerts":[{"id":"x","conditions":[{"left":{"type":"figure","figure":"of later"},"op":"less","right":{"type":"value","value":1}}]}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	b := &bench{t: t, dir: dir, at: testStart, lists: map[string][]string{}}
	b.open()
	defer func() { b.Close() }()
	if kept, _ := filepath.Glob(filepath.Join(dir, figuresName+".*.unread")); len(kept) != 1 {
		t.Errorf("%v", kept)
	}
	if len(b.List()) != 0 {
		t.Errorf("%+v", b.List())
	}
}

func TestWordsOfFigures(t *testing.T) {
	for _, x := range []struct {
		v    float64
		unit string
		want string
	}{{3.4149e12, unitMoney, "3.41T"}, {-2.5e9, unitMoney, "-2.5B"}, {999.9e6, unitMoney, "1B"}, {12345, unitMoney, "12345"}, {29.98234, unitTimes, "29.9823"}, {31.456, unitPart, "31.46%"}, {math.NaN(), unitPart, "NaN"}} {
		if got := unitText(x.v, x.unit); got != x.want {
			t.Errorf("%v%s: %s, not %s", x.v, x.unit, got, x.want)
		}
	}
	for id, n := range figureNames {
		if n.name == "" || strings.HasSuffix(n.name, " ") {
			t.Errorf("%s: %q", id, n.name)
		}
	}
}

package indicators

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
	"unsafe"

	"chartwick/internal/bars"
	"chartwick/internal/provider"
)

const testDay = 86_400_000

// scanStocks has days of made-up stocks, T0 the largest.
type scanStocks struct {
	mu    sync.Mutex
	days  map[string][]provider.Bar
	asked int
	names map[string]string
}

func newScanStocks(n, days int) *scanStocks {
	f := &scanStocks{days: map[string][]provider.Bar{}, names: map[string]string{"US:T0": "First Inc."}}
	first := time.Date(2024, 1, 1, 14, 30, 0, 0, time.UTC).UnixMilli() // a Monday
	for i := range n {
		var list []provider.Bar
		for _, b := range makeOscillatingBars(days*7/5+2, first, testDay) {
			if wd := time.UnixMilli(b.T).UTC().Weekday(); wd == 0 || wd == 6 {
				continue
			}
			by := 1 + float64(i)/10
			b.O, b.H, b.L, b.C = b.O*by, b.H*by, b.L*by, b.C*by
			list = append(list, b)
		}
		f.days[fmt.Sprintf("US:T%d", i)] = list[i%7:]
	}
	return f
}

func (f *scanStocks) Ready(context.Context) {}
func (f *scanStocks) Largest(n int) []string {
	var out []string
	for i := range min(n, len(f.days)) {
		out = append(out, fmt.Sprintf("US:T%d", i))
	}
	return out
}
func (f *scanStocks) NameOf(symbol string) string { return f.names[symbol] }
func (f *scanStocks) DayBars(symbol string) []provider.Bar {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.asked++
	return f.days[symbol]
}

func newTestScans(t *testing.T, src ScanSource) (*Scans, *Engine) {
	e := newTestEngine(t, makeOscillatingBars(700, 1_700_006_400_000, testDay), 5*time.Second)
	j := NewScans(e, src)
	j.limits.pause, j.limits.share = 0, 1
	t.Cleanup(j.Clear)
	return j, e
}

// scanned runs a scan to its end, reading the rows as a page does.
func scanned(t *testing.T, j *Scans, req ScanRequest) (Scan, []ScanRow) {
	t.Helper()
	s, serr, err := j.Start(req)
	if serr != nil || err != nil {
		t.Fatal(serr, err)
	}
	return followed(t, j, s)
}

func followed(t *testing.T, j *Scans, s Scan) (Scan, []ScanRow) {
	t.Helper()
	var rows []ScanRow
	for s.State == "queued" || s.State == "running" {
		var err error
		if s, err = j.Get(t.Context(), s.ID, s.Seq, len(rows), 10*time.Second); err != nil {
			t.Fatal(err)
		}
		if s.From != len(rows) {
			t.Fatalf("rows from %d, there are %d", s.From, len(rows))
		}
		rows = append(rows, s.Rows...)
	}
	return s, rows
}

const scanScript = `//@version=6
indicator("Test", precision = 3)
n = input.int(14, "Length")
r = ta.rsi(close, n)
plot(r, "RSI")
plot(close > open ? close : na, "Up close", format = format.volume, precision = 0)
plotcandle(open, high, low, close)
plotshape(ta.crossover(r, 50), "Over 50")
alertcondition(close < open, "Fell")
`

// A scan says of each stock what the chart's indicator says.
func TestScanIsTheChart(t *testing.T) {
	src := newScanStocks(12, 400)
	j, e := newTestScans(t, src)
	for _, tf := range []string{"1D", "1W"} {
		s, rows := scanned(t, j, ScanRequest{Source: scanScript, Inputs: map[string]any{"Length": 9.0}, TF: tf, First: 12})
		if s.State != "done" || s.Done != 12 || s.Total != 12 || len(rows) != 12 || s.Title != "Test" || s.Precision != 3 {
			t.Fatalf("%s: %+v, %d rows", tf, s, len(rows))
		}
		var keys []string
		for _, c := range s.Columns {
			keys = append(keys, c.Key+" "+c.Kind+" "+c.Title)
		}
		if want := []string{"p0 number RSI", "p1 number Up close", "s0 signal Over 50", "a0 signal Fell"}; !slices.Equal(keys, want) {
			t.Fatalf("columns %q", keys)
		}
		if c := s.Columns[1]; c.Format != "volume" || c.Precision == nil || *c.Precision != 0 {
			t.Errorf("format %+v", c)
		}
		if rows[0].Name != "First Inc." {
			t.Errorf("name %q", rows[0].Name)
		}
		for i, row := range rows {
			list := src.days[row.Symbol]
			if i == 0 && tf == "1W" { // Monday to Friday
				if row.Bars != 81 || row.T%(7*86_400) != list[0].T/1000%(7*86_400) {
					t.Errorf("%d weeks, the last from %s", row.Bars, time.Unix(row.T, 0).UTC())
				}
			}
			if tf == "1W" {
				continue
			}
			res, serr, err := e.RunOnBars(t.Context(), row.Symbol, "1D", "1d", list, RunRequest{Source: scanScript, Inputs: map[string]any{"Length": 9.0}})
			if serr != nil || err != nil {
				t.Fatal(serr, err)
			}
			n := len(list)
			for k := range 2 {
				if v := res.Plots[k].Values; !same(row.V[k], v[n-1]) || !same(row.W[k], v[n-2]) {
					t.Errorf("%s: %v %v, the chart has %v %v", row.Symbol, row.V[k], row.W[k], v[n-1], v[n-2])
				}
			}
			cross := math.NaN()
			if x := res.Shapes; len(x) > 0 {
				last := x[0].Points[len(x[0].Points)-1].T
				cross = float64(n - 1 - slices.Index(res.T, last))
			}
			if !same(row.V[2], cross) || !math.IsNaN(row.W[2]) {
				t.Errorf("%s: crossed %v bars ago, on the chart %v", row.Symbol, row.V[2], cross)
			}
			if last := list[n-1]; (row.V[3] == 0) != (last.C < last.O) || row.Price != last.C || math.Abs(*row.Pct-(last.C/list[n-2].C-1)*100) > 1e-4 {
				t.Errorf("%s: %+v", row.Symbol, row)
			}
		}
	}
}

func same(a, b float64) bool { return a == b || math.IsNaN(a) && math.IsNaN(b) }

// The weeks of a symbol that is not in the table are made of its days as well.
func TestWeeksOfAnyList(t *testing.T) {
	src := newScanStocks(1, 400)
	j, _ := newTestScans(t, src)
	s, rows := scanned(t, j, ScanRequest{Source: scanScript, TF: "1W", Symbols: []string{"US:NOTHERE"}})
	if s.State != "done" || len(rows) != 1 {
		t.Fatalf("%+v, %d rows", s, len(rows))
	}
	_, days := scanned(t, j, ScanRequest{Source: scanScript, TF: "1D", Symbols: []string{"US:NOTHERE"}})
	if r, d := rows[0], days[0]; r.Bars > d.Bars/4 || r.Price != d.Price || *r.Pct != *d.Pct {
		t.Errorf("weeks %+v, days %+v", r, d)
	}
}

// readsAnew is a table whose days come from the disk each time.
type readsAnew struct{ *scanStocks }

func (r readsAnew) DayBars(symbol string) []provider.Bar {
	return slices.Clone(r.scanStocks.DayBars(symbol))
}

// What is kept of a scan is its rows, not the bars they are of.
func TestScanKeepsNoBars(t *testing.T) {
	j, _ := newTestScans(t, readsAnew{newScanStocks(400, ScanBars)})
	heap := func() int64 {
		runtime.GC()
		runtime.GC()
		var m runtime.MemStats
		runtime.ReadMemStats(&m)
		return int64(m.HeapAlloc)
	}
	before := heap()
	s, rows := scanned(t, j, ScanRequest{Source: scanScript, TF: "1D", First: 400})
	if s.State != "done" || len(rows) != 400 {
		t.Fatalf("%+v", s)
	}
	bars := int64(400 * ScanBars * int(unsafe.Sizeof(provider.Bar{})))
	if more := heap() - before; more > bars/4 {
		t.Errorf("%d KB more than before, the bars are %d KB", more>>10, bars>>10)
	}
	runtime.KeepAlive(j)
	runtime.KeepAlive(rows)
}

// Every indicator that is offered for it runs over stocks.
func TestScansOfTheLibrary(t *testing.T) {
	src := newScanStocks(2, 700)
	j, e := newTestScans(t, src)
	n := 0
	for _, in := range e.ListIndicators("") {
		if !in.Scan {
			continue
		}
		n++
		if s, rows := scanned(t, j, ScanRequest{ID: in.ID, TF: "1D", First: 2}); s.State != "done" || len(rows) != 2 || len(rows[0].V) != len(s.Columns) {
			t.Errorf("%s: %+v", in.ID, s)
		}
	}
	if n < 150 {
		t.Errorf("only %d can be used", n)
	}
	us, err := e.scripts.Create("Mine", scanScript)
	if err != nil {
		t.Fatal(err)
	}
	st, err := e.scripts.Create("Strategy", "//@version=6\nstrategy(\"x\")\nplot(close)")
	if err != nil {
		t.Fatal(err)
	}
	for _, in := range e.ListIndicators("") {
		if in.ID == us.ID && !in.Scan || in.ID == st.ID && in.Scan {
			t.Errorf("%s: %v", in.ID, in.Scan)
		}
	}
	if s, rows := scanned(t, j, ScanRequest{ID: us.ID, TF: "1D", First: 2}); s.State != "done" || len(rows) != 2 {
		t.Errorf("a script of the user: %+v", s)
	}
}

// What a script asks for beside its bars must not become a request for each
// stock.
func TestScanAsksForLittle(t *testing.T) {
	src := newScanStocks(30, 400)
	j, _ := newTestScans(t, src)
	s, rows := scanned(t, j, ScanRequest{TF: "1D", First: 30, Source: `//@version=6
indicator("x")
plot(request.security(syminfo.tickerid, "W", close), "Week")
plot(request.security("BINANCE:BTCUSDT", "D", close), "Coin")
plot(request.security(syminfo.tickerid, "60", close, ignore_invalid_symbol = true), "Hour")
plot(request.dividends(syminfo.tickerid), "Paid")
`})
	if s.State != "done" || len(rows) != 30 {
		t.Fatalf("%+v", s)
	}
	if !slices.Equal(s.Notes, []string{"events", "intraday"}) {
		t.Errorf("notes %q", s.Notes)
	}
	// The newest day is complete, its week is not.
	friday := map[string]float64{}
	for sym, days := range src.days {
		for _, b := range days {
			if time.UnixMilli(b.T).UTC().Weekday() == time.Friday {
				friday[sym] = b.C
			}
		}
	}
	for _, r := range rows {
		if r.V[0] != friday[r.Symbol] || !(r.V[1] > 0) || !math.IsNaN(r.V[2]) || !math.IsNaN(r.V[3]) {
			t.Fatalf("%s: %v, on Friday %v", r.Symbol, r.V, friday[r.Symbol])
		}
	}
	if n := j.e.bars.EntryCount(); n != 1 {
		t.Errorf("%d symbols were read from a source", n)
	}
	s, _ = scanned(t, j, ScanRequest{TF: "1D", First: 30, Source: "//@version=6\nindicator(\"x\")\na = request.security_lower_tf(syminfo.tickerid, \"60\", close)\nplot(array.size(a))"})
	if s.State != "failed" || s.Error != "intraday" {
		t.Errorf("without its intraday bars: %+v", s)
	}
	j, _ = newTestScans(t, newScanStocks(60, 100))
	s, _ = scanned(t, j, ScanRequest{TF: "1D", First: 60, Source: "//@version=6\nindicator(\"x\")\nplot(request.security(\"BINANCE:\" + str.replace(syminfo.ticker, \"T\", \"BTC\") + \"USDT\", \"D\", close))"})
	if n := j.e.bars.EntryCount(); n != maxScanWants || s.State != "failed" || s.Error != "symbols" {
		t.Errorf("another symbol for each stock: %d were read, %+v", n, s)
	}
}

// A symbol of a watchlist that is no stock of the table has its bars from the
// store; one that is unknown is counted.
func TestScanOfAList(t *testing.T) {
	src := newScanStocks(3, 100)
	j, _ := newTestScans(t, src)
	s, rows := scanned(t, j, ScanRequest{TF: "1D", Symbols: []string{"US:T1", "BINANCE:BTCUSDT", "no such thing!"}, Source: scanScript})
	if s.State != "done" || len(rows) != 2 || s.NoBars != 1 || s.Done != 3 || rows[1].Symbol != "BTCUSDT" || rows[1].Bars != ScanBars {
		t.Fatalf("%+v %+v", s, rows)
	}
}

// The source of the charts is not asked for hundreds of stocks whose days are
// still to be read, and left alone when it refuses.
func TestScanSparesTheSource(t *testing.T) {
	e := newTestEngine(t, nil, 5*time.Second)
	prov := &refusing{}
	store, err := bars.NewStore(prov, bars.Config{})
	if err != nil {
		t.Fatal(err)
	}
	e.bars = store
	src := newScanStocks(50, 100)
	for i := 5; i < 50; i++ {
		src.days[fmt.Sprintf("US:T%d", i)] = nil
	}
	j := NewScans(e, src)
	j.limits.pause = 0
	t.Cleanup(j.Clear)
	s, rows := scanned(t, j, ScanRequest{TF: "1D", First: 50, Source: scanScript})
	if s.State != "done" || len(rows) != 5 || s.NoBars != 45 || prov.asked != 0 {
		t.Errorf("the largest: %d rows, %d without, %d asked for", len(rows), s.NoBars, prov.asked)
	}
	s, rows = scanned(t, j, ScanRequest{TF: "1D", Symbols: src.Largest(50), Source: scanScript})
	if s.State != "done" || len(rows) != 5 || s.NoBars != 45 || prov.asked == 0 || prov.asked > maxScanRefused {
		t.Errorf("a list: %d rows, %d without, %d asked for", len(rows), s.NoBars, prov.asked)
	}
}

// A script that goes on without what it asks for does not have it asked for
// with each stock anew.
func TestScanGivesUpOnWhatFails(t *testing.T) {
	for _, call := range []string{
		`request.security("NASDAQ:QQQ", "D", close, ignore_invalid_symbol = true)`,
		`request.security("BINANCE:" + str.replace(syminfo.ticker, "T", "BTC") + "USDT", "D", close, ignore_invalid_symbol = true)`,
		`request.currency_rate("EUR", "USD", ignore_invalid_currency = true)`,
	} {
		e, prov := refusingEngine(t)
		j := NewScans(e, newScanStocks(100, 100))
		j.limits.pause, j.limits.share = 0, 1
		t.Cleanup(j.Clear)
		s, rows := scanned(t, j, ScanRequest{TF: "1D", First: 100, Source: "//@version=6\nindicator(\"x\")\nplot(" + call + ")\nplot(close)"})
		if s.State != "done" || len(rows) != 100 || prov.asked == 0 || prov.asked > 2*maxRefused { // a rate is looked for both ways
			t.Errorf("%s: %s, %d rows, %d asked for", call, s.State, len(rows), prov.asked)
		}
	}
}

// JSON has no number for a change that is infinite.
func TestScanOfAPriceNearZero(t *testing.T) {
	src := newScanStocks(1, 100)
	list := src.days["US:T0"]
	list[len(list)-2].C, list[len(list)-1].C = 1e-300, 1e300
	j, _ := newTestScans(t, src)
	s, rows := scanned(t, j, ScanRequest{TF: "1D", First: 1, Source: scanScript})
	if s.State != "done" || len(rows) != 1 || rows[0].Pct != nil {
		t.Fatalf("%+v %+v", s, rows)
	}
	if _, err := json.Marshal(rows); err != nil {
		t.Error(err)
	}
}

func refusingEngine(t *testing.T) (*Engine, *refusing) {
	e := newTestEngine(t, nil, 5*time.Second)
	prov := &refusing{}
	store, err := bars.NewStore(prov, bars.Config{})
	if err != nil {
		t.Fatal(err)
	}
	e.bars = store
	return e, prov
}

type refusing struct {
	fakeProvider
	asked int
}

func (f *refusing) Klines(context.Context, string, string, int64, int) ([]provider.Bar, error) {
	f.asked++
	return nil, errors.New("403")
}

func TestScanThatFails(t *testing.T) {
	src := newScanStocks(60, 100)
	j, _ := newTestScans(t, src)
	for name, req := range map[string]ScanRequest{
		"timeframe": {Source: scanScript, TF: "60m", First: 3},
		"nobody":    {Source: scanScript, TF: "1D"},
		"too many":  {Source: scanScript, TF: "1D", First: MaxScanned + 1},
	} {
		if _, _, err := j.Start(req); !errors.Is(err, ErrScanRequest) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if _, _, err := j.Start(ScanRequest{TF: "1D", First: 3, Source: "//@version=6\nstrategy(\"x\")\nplot(close)"}); !errors.Is(err, ErrScanScript) {
		t.Errorf("a strategy: %v", err)
	}
	if _, _, err := j.Start(ScanRequest{TF: "1D", First: 3, Source: "//@version=6\nindicator(\"x\")\nx = close"}); !errors.Is(err, ErrScanNothing) {
		t.Errorf("without a plot: %v", err)
	}
	if _, serr, _ := j.Start(ScanRequest{TF: "1D", First: 3, Source: "//@version=6\nindicator(\"x\")\nplot(clos)"}); serr == nil {
		t.Error("with a mistake: no error")
	}

	// A script that fails on some goes on, one that fails on all ends early.
	some := "//@version=6\nindicator(\"x\")\nif close > 1000 and barstate.islast\n    runtime.error(\"too dear\")\nplot(close)"
	s, rows := scanned(t, j, ScanRequest{TF: "1D", First: 60, Source: strings.Replace(some, "1000", "400", 1)})
	if s.State != "done" || s.Failed == 0 || s.Failed == 60 || len(rows)+s.Failed != 60 || !strings.Contains(s.FailedAs, "too dear") {
		t.Errorf("fails on some: %+v, %d rows", s, len(rows))
	}
	s, _ = scanned(t, j, ScanRequest{TF: "1D", First: 60, Source: strings.Replace(some, "1000", "0", 1)})
	if s.State != "failed" || s.Error != "script" || !strings.Contains(s.Detail, "too dear") || s.Done >= 60 {
		t.Errorf("fails on all: %+v", s)
	}
}

const slowScript = `//@version=6
indicator("slow")
x = 0.0
for i = 0 to 2000
    x += math.sin(i)
plot(x)
`

func TestScanIsCancelled(t *testing.T) {
	j, e := newTestScans(t, newScanStocks(400, 100))
	s, _, err := j.Start(ScanRequest{TF: "1D", First: 400, Source: slowScript})
	if err != nil {
		t.Fatal(err)
	}
	for s.Done == 0 {
		if s, err = j.Get(t.Context(), s.ID, s.Seq, 0, time.Second); err != nil {
			t.Fatal(err)
		}
	}
	if err := j.Cancel(s.ID); err != nil {
		t.Fatal(err)
	}
	s, _ = followed(t, j, Scan{ID: s.ID, State: "running"})
	if s.State != "cancelled" || s.Done == 0 || s.Done >= 400 {
		t.Errorf("%+v", s)
	}
	if again, err := j.Get(t.Context(), s.ID, 0, 0, 0); err != nil || len(again.Rows) != s.Done {
		t.Errorf("what it found is gone: %d rows, %v", len(again.Rows), err)
	}

	// One nobody asks about ends by itself, and so does one out of time.
	j.limits.abandoned = 100 * time.Millisecond
	s, _, _ = j.Start(ScanRequest{TF: "1D", First: 400, Source: slowScript})
	time.Sleep(700 * time.Millisecond)
	if s, _ = j.Get(t.Context(), s.ID, 0, 0, 0); s.State != "cancelled" {
		t.Errorf("abandoned: %s after %d", s.State, s.Done)
	}
	j.limits.abandoned, j.limits.time = time.Minute, 50*time.Millisecond
	if s, _ = scanned(t, j, ScanRequest{TF: "1D", First: 400, Source: slowScript}); s.State != "failed" || s.Error != "time_up" || s.Done == 0 {
		t.Errorf("out of time: %+v", s)
	}
	if n := len(e.places.all); n != 0 {
		t.Errorf("%d places are still taken", n)
	}
}

// Scans run one after the other, and wait for a strategy test.
func TestScansTakeTurns(t *testing.T) {
	j, e := newTestScans(t, newScanStocks(40, 100))
	e.testing.Add(1)
	req := ScanRequest{TF: "1D", First: 40, Source: scanScript}
	var all []Scan
	for range maxScans {
		s, _, err := j.Start(req)
		if err != nil {
			t.Fatal(err)
		}
		all = append(all, s)
	}
	if _, _, err := j.Start(req); !errors.Is(err, ErrJobsFull) {
		t.Errorf("one more: %v", err)
	}
	time.Sleep(50 * time.Millisecond)
	waits := 0
	for _, s := range all {
		s, _ = j.Get(t.Context(), s.ID, 0, 0, 0)
		if s.State == "running" && s.Waits && s.Done == 0 {
			waits++
		} else if s.State != "queued" {
			t.Errorf("%+v", s)
		}
	}
	if waits != 1 {
		t.Errorf("%d wait for the test", waits)
	}
	e.testing.Add(-1)
	for _, s := range all[:2] {
		if s, rows := followed(t, j, s); s.State != "done" || s.Waits || len(rows) != 40 {
			t.Errorf("%+v", s)
		}
	}
}

// The rest between two runs keeps a scan to its share of a processor.
func TestScanLeavesTime(t *testing.T) {
	j, _ := newTestScans(t, newScanStocks(15, 100))
	start := time.Now()
	scanned(t, j, ScanRequest{TF: "1D", First: 15, Source: slowScript})
	whole := time.Since(start)
	j.limits.share = 0.25
	start = time.Now()
	scanned(t, j, ScanRequest{TF: "1D", First: 15, Source: slowScript})
	if quarter := time.Since(start); quarter < whole*5/2 {
		t.Errorf("a quarter of a processor took %v, a whole one %v", quarter, whole)
	}
}

func TestScanOfTooMuchMemory(t *testing.T) {
	j, _ := newTestScans(t, newScanStocks(60, 100))
	s, _ := scanned(t, j, ScanRequest{TF: "1D", First: 60, Source: `//@version=6
indicator("x")
var a = array.new<float>()
for i = 0 to 100000
    array.push(a, i)
plot(array.size(a))
`})
	if s.State != "failed" || s.Error != "script" || s.Done > scanAlike {
		t.Errorf("%+v", s)
	}
}

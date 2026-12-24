package markets

import (
	"context"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"chartwick/internal/stats"
)

func TestSmallCharts(t *testing.T) {
	s := openDaily(t, newDaySource(2), t.TempDir())
	s.lookAndWait()
	s.steps(t, 2)
	row := s.Stocks(context.Background(), Query{Limit: 1}).Rows[0]
	c, ok := s.ChartOf(row.Symbol, ChartAsk{Days: 63, Candles: true, Volume: true, Lines: []string{"sma.50", "ema.200", "sma.2"}})
	if !ok || len(c.Closes) != 63 || len(c.Opens) != 63 || len(c.Highs) != 63 || len(c.Lows) != 63 || c.Closes[62] != *row.Price || c.From >= c.To {
		t.Fatalf("%v %+v", ok, c)
	}
	for i := range c.Closes {
		if c.Highs[i] < max(c.Opens[i], c.Closes[i]) || c.Lows[i] > min(c.Opens[i], c.Closes[i]) {
			t.Fatalf("bar %d: %v %v %v %v", i, c.Opens[i], c.Highs[i], c.Lows[i], c.Closes[i])
		}
	}
	two := c.Lines["sma.2"]
	if len(c.Volumes) != 63 || len(c.Lines["sma.50"]) != 63 || len(two) != 63 || math.Abs(two[62]-(c.Closes[61]+c.Closes[62])/2) > 0.001 {
		t.Errorf("%d volumes, lines %v", len(c.Volumes), c.Lines)
	}
	if year, _ := s.ChartOf(row.Symbol, ChartAsk{ThisYear: true}); year.From >= year.To || year.From[:4] == year.To[:4] || len(year.Closes) < 2 {
		t.Errorf("this year from %s to %s", year.From, year.To)
	}
	line, _ := s.ChartOf(row.Symbol, ChartAsk{Days: 252, Weeks: true, Lines: []string{"sma.2"}})
	if n := len(line.Closes); n < 50 || n > 54 || line.Opens != nil || line.Closes[n-1] != *row.Price || len(line.Lines["sma.2"]) != n || line.Lines["sma.2"][n-1] != two[62] {
		t.Errorf("%d weeks, %+v", n, line)
	}
	// The same averages as in the table.
	bars := s.keptDays(row.Symbol)
	for _, id := range []string{"sma", "ema"} {
		of, want := averages(bars, id == "ema", 50), stats.Line(ofDay(bars), id, 50, 64)
		for i, v := range want {
			if math.Abs(of[len(of)-64+i]-v) > 1e-6 {
				t.Fatalf("%s %d: %v, want %v", id, i, of[len(of)-64+i], v)
			}
		}
	}
	if _, ok := s.ChartOf("US:NOSUCH", ChartAsk{Days: 63}); ok {
		t.Error("a chart of nothing")
	}
}

func TestDaysIntoWeeks(t *testing.T) {
	// 17 December 2026 is a Thursday.
	first := dayOfText("2026-12-17")
	day := func(n int32, o, h, l, c float32) DayBar {
		return DayBar{Day: first + n, O: o, H: h, L: l, C: c, V: 10}
	}
	got := weeksOf([]DayBar{day(0, 5, 9, 4, 6), day(1, 6, 7, 3, 7), day(4, 8, 8, 7, 8), day(5, 8, 12, 8, 11)})
	if len(got) != 2 || got[0] != (DayBar{first, 5, 9, 3, 7, 20}) || got[1] != (DayBar{first + 4, 8, 12, 7, 11, 20}) {
		t.Errorf("%+v", got)
	}
}

func TestSortByMore(t *testing.T) {
	n := func(v float64) *float64 { return &v }
	rows := []Row{{Symbol: "D", Sector: "tech", Cap: n(1)}, {Symbol: "A", Sector: "energy", Cap: n(1)}, {Symbol: "C", Sector: "tech", Cap: n(3)}, {Symbol: "B", Cap: n(9)}, {Symbol: "E", Sector: "tech"}}
	order := func(q Query) (out string) {
		got, _, _ := q.choose(slices.Clone(rows))
		for _, r := range got {
			out += r.Symbol
		}
		return out
	}
	if got := order(Query{Sort: "sector", Up: false, Then: []Order{{"cap", false}}}); got != "CDEAB" {
		t.Error(got)
	}
	if got := order(Query{Sort: "sector", Up: true, Then: []Order{{"cap", true}, {"symbol", false}}}); got != "ADCEB" {
		t.Error(got)
	}
	if got := order(Query{Sort: "cap", Then: []Order{{"symbol", false}}}); got != "BCDAE" {
		t.Error(got)
	}
}

// No number of a source, however large, makes one JSON has no word for: it
// would cost the answer of all small charts.
func TestVolumesBeyondReason(t *testing.T) {
	var days []DayBar
	for i := range int32(20) {
		days = append(days, DayBar{Day: 20_000 + i, O: 1, H: 1, L: 1, C: 1, V: 3e38})
	}
	if days[0].whole() {
		t.Error("such a day is kept")
	}
	c, _ := chartOf(days, ChartAsk{Days: 20, Weeks: true, Volume: true})
	if _, err := json.Marshal(c); err != nil || len(c.Volumes) < 3 {
		t.Error(len(c.Volumes), err)
	}
	text := `{"data":{"sh600000":{"qfqday":[["2026-12-21","1","1","1","1","1000"],["2026-12-22","1","1","1","1","2000"],["2026-12-23","1","1","1","1","9e14"]]}}}`
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { io.WriteString(w, text) }))
	defer s.Close()
	w := &Web{days: s.URL, http: s.Client()}
	if bars, err := w.AbroadDays(context.Background(), "SSE:600000"); err != nil || len(bars) != 2 || bars[1].V != 200_000 {
		t.Error(bars, err)
	}
}

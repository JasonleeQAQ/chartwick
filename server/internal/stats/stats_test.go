package stats

import (
	"math"
	"testing"
	"time"

	"chartwick/internal/provider"
)

func historyOf(t testing.TB, name, zone string) *history {
	t.Helper()
	loc, err := time.LoadLocation(zone)
	if err != nil {
		t.Skip(err)
	}
	h := &history{bars: readBars(t, name), over: true}
	for _, b := range h.bars {
		h.dates = append(h.dates, dateOf(time.UnixMilli(b.T), loc))
	}
	return h
}

func (h *history) cut(n int) *history {
	return &history{bars: h.bars[:n], dates: h.dates[:n], over: h.over, complete: h.complete}
}

func near(a, b float64) bool { return math.Abs(a-b) <= 1e-9*max(1, math.Abs(b)) }

// made is a history of closes on weekdays from a day on.
func made(from time.Time, closes []float64) *history {
	h := &history{over: true, complete: true}
	for _, c := range closes {
		for from.Weekday() == time.Saturday || from.Weekday() == time.Sunday {
			from = from.AddDate(0, 0, 1)
		}
		h.bars = append(h.bars, provider.Bar{T: from.UnixMilli(), O: c, H: c * 1.01, L: c * 0.99, C: c, V: 100})
		h.dates = append(h.dates, from)
		from = from.AddDate(0, 0, 1)
	}
	return h
}

// The same as the script on the chart, worked out in Python.
func TestSpansAgainstReference(t *testing.T) {
	h := historyOf(t, "stock_1d", "America/New_York")
	for _, id := range []string{"1W", "1M", "3M", "6M", "1Y", "YTD"} {
		want := reference(t, "performance default stock_1d", id)
		for i := range 60 {
			cut := h.cut(len(h.bars) - 59 + i)
			found := false
			for _, s := range cut.spans() {
				if s.ID != id {
					continue
				}
				found = true
				last := cut.bars[len(cut.bars)-1].C
				if got := percent(last, s.Base); !near(got, want[i]) {
					t.Fatalf("%s, bar %d of 60: %v, want %v (from %s)", id, i, got, want[i], s.Date)
				}
			}
			if !found {
				t.Fatalf("no %s", id)
			}
		}
	}
	for _, s := range h.spans() {
		if s.ID == "5Y" || s.ID == "All" {
			t.Errorf("%s of a history that begins later", s.ID)
		}
	}
}

func TestSpansOfAWholeHistory(t *testing.T) {
	h := made(time.Date(2026, 12, 14, 0, 0, 0, 0, time.UTC), []float64{10, 11, 12})
	got := h.spans()
	if len(got) != 1 || got[0].ID != "All" || got[0].Base != 10 || got[0].Date != "2026-12-14" {
		t.Errorf("%+v", got)
	}
	if got := (&history{}).spans(); got == nil || len(got) != 0 {
		t.Errorf("%+v", got)
	}
	// A 31st has no counterpart in June.
	if d := before(time.Date(2026, 7, 31, 0, 0, 0, 0, time.UTC), 1, 0); dayText(d) != "2026-06-30" {
		t.Error(d)
	}
}

func TestBeta(t *testing.T) {
	// The symbol moves 1.5 times as far as the market, and by a part of its
	// own that has nothing to do with it: +e, -e while the market goes +a, +a, -a, -a.
	market, own := []float64{100}, []float64{50}
	for i := range 1400 {
		m, e := 0.01, 0.004
		if i/2%2 == 1 {
			m = -m
		}
		if i%2 == 1 {
			e = -e
		}
		market = append(market, market[i]*(1+m))
		own = append(own, own[i]*(1+1.5*m+e))
	}
	from := time.Date(2021, 8, 2, 0, 0, 0, 0, time.UTC)
	h, m := made(from, own), made(from, market)
	got := betas(h, m, false)
	if len(got) != 3 {
		t.Fatalf("%+v", got)
	}
	for _, b := range got {
		if math.Abs(b.Value-1.5) > 0.01 || b.Every != "day" || b.Count < 255*b.Years {
			t.Errorf("%+v", b)
		}
	}
	// A year and a half long: one year only. Days the market was shut are passed over.
	short := h.cut(len(h.bars))
	short.bars, short.dates = short.bars[1000:], short.dates[1000:]
	if got := betas(short, m, false); len(got) != 1 || got[0].Years != 1 {
		t.Errorf("%+v", got)
	}
	if got := betas(h, m, true); len(got) != 3 || got[0].Every != "week" || got[0].Count < 50 || got[0].Count > 53 {
		t.Errorf("%+v", got)
	}
	if got := betas(m, m, false); !near(got[0].Value, 1) {
		t.Errorf("the market against itself: %+v", got)
	}
	if got := betas(&history{}, m, false); got == nil || len(got) != 0 {
		t.Errorf("%+v", got)
	}
}

func TestSwings(t *testing.T) {
	h := historyOf(t, "stock_1d", "America/New_York")
	s := h.swings()
	n := len(h.bars)
	prev, b := h.bars[n-2].C, h.bars[n-1]
	if want := (math.Max(b.H, prev) - math.Min(b.L, prev)) / prev; !near(*s.Day, want) {
		t.Errorf("day %v, want %v", *s.Day, want)
	}
	if s.Week == nil || s.Month == nil || s.Year == nil || *s.Year < 0.1 || *s.Year > 0.8 {
		t.Errorf("%+v", s)
	}
	if s := h.cut(3).swings(); s.Day == nil || s.Week != nil || s.Year != nil {
		t.Errorf("%+v", s)
	}
}

func TestSeasons(t *testing.T) {
	h := historyOf(t, "stock_1d", "America/New_York")
	last := h.dates[len(h.dates)-1]
	years, months, running := h.seasons(last)
	if running != last.Format("2006-01") {
		t.Errorf("running %q", running)
	}
	want := reference(t, "seasonality default stock_1d", "This month so far")
	if got := years[0].Months[last.Month()-1]; got == nil || !near(*got, want[59]) {
		t.Errorf("running month %v, want %v", got, want[59])
	}
	ytd := reference(t, "performance default stock_1d", "YTD")
	if !near(*years[0].Total, ytd[59]) {
		t.Errorf("year %v, want %v", *years[0].Total, ytd[59])
	}
	for i, y := range years {
		grown := 1.0
		whole := true
		for m, v := range y.Months {
			if v == nil {
				whole = whole && i == 0 && m >= int(last.Month())
				continue
			}
			grown *= 1 + *v/100
		}
		if whole && math.Abs(percent(grown, 1)-*y.Total) > 1e-9 {
			t.Errorf("%d: its months make %v, the year %v", y.Year, percent(grown, 1), *y.Total)
		}
	}
	oldest := years[len(years)-1]
	if oldest.Total != nil || len(oldest.Days) != 0 {
		t.Errorf("%d has no close before it: %+v", oldest.Year, oldest.Total)
	}
	m := int(last.Month()) - 1
	if months[m].Years != len(years)-1 && months[m].Years != len(years)-2 {
		t.Errorf("%d years of the running month, of %d", months[m].Years, len(years))
	}
	// 1 March has the same number in every year.
	if a, b := leapDay(time.Date(2027, 3, 1, 0, 0, 0, 0, time.UTC)), leapDay(time.Date(2028, 3, 1, 0, 0, 0, 0, time.UTC)); a != 61 || b != 61 {
		t.Error(a, b)
	}
	if y, _, r := (&history{}).seasons(last); y == nil || r != "" {
		t.Error(y, r)
	}
}

func TestRangeAndVolume(t *testing.T) {
	closes := make([]float64, 400)
	for i := range closes {
		closes[i] = 100
	}
	closes[20], closes[300], closes[350] = 1, 200, 50 // the first is more than a year ago
	h := made(time.Date(2025, 5, 1, 0, 0, 0, 0, time.UTC), closes)
	low, high := h.range52()
	if low.Price != 50*0.99 || high.Price != 200*1.01 || high.Date != dayText(h.dates[300]) {
		t.Errorf("%+v %+v", low, high)
	}
	h.bars[399].V, h.over = 7, false // the day is not over: it does not count
	if v := h.volume(10); v == nil || *v != 100 {
		t.Error(v)
	}
	if v := h.cut(5).volume(10); v != nil {
		t.Error(*v)
	}
}

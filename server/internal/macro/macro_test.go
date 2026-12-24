package macro

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type table struct {
	asked  [][2]int
	months map[string]map[string]float64
	err    error
}

func (s *table) Months(_ context.Context, ids []string, from, to int) (map[string]map[string]float64, error) {
	s.asked = append(s.asked, [2]int{from, to})
	if s.err != nil {
		return nil, s.err
	}
	out := map[string]map[string]float64{}
	for _, id := range ids {
		out[id] = map[string]float64{}
		for m, v := range s.months[id] {
			if y := m[:4]; y >= time.Date(from, 1, 1, 0, 0, 0, 0, time.UTC).Format("2006") && y <= time.Date(to, 1, 1, 0, 0, 0, 0, time.UTC).Format("2006") {
				out[id][m] = v
			}
		}
	}
	return out, nil
}

func day(s string) int64 {
	loc, _ := time.LoadLocation("America/New_York")
	t, err := time.ParseInLocation(time.DateOnly, s, loc)
	if err != nil {
		panic(err)
	}
	return t.UnixMilli()
}

// at is half past eight in New York, when the bureau gives out its papers.
func at(s string) int64 { return day(s) + (8*time.Hour + 30*time.Minute).Milliseconds() }

func TestFigures(t *testing.T) {
	src := &table{months: map[string]map[string]float64{
		"CUUR0000SA0":   {"2024-09": 315.301, "2025-08": 323.976, "2025-09": 324.8, "2025-11": 324.122, "2005-01": 1},
		"CES0000000001": {"2026-10": 158_900, "2026-11": 159_071, "2026-12": 159_065},
		"LNS13000000":   {"2026-12": 7109},
	}}
	now := time.Date(2027, 1, 8, 15, 0, 0, 0, time.UTC)
	dir := t.TempDir()
	s, err := New(src, dir, func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	check := func(name string, want ...Point) {
		t.Helper()
		got, err := s.Figure(ctx, "us", name)
		if err != nil || len(got) != len(want) {
			t.Fatalf("%s: %v (%v), want %v", name, got, err, want)
		}
		for i := range got {
			if got[i] != want[i] {
				t.Errorf("%s: %v, want %v", name, got[i], want[i])
			}
		}
	}
	// Out late, for the government had shut; a month of 2024 on its usual day.
	check("CPI", Point{at("2024-10-10"), 315.301}, Point{at("2025-09-11"), 323.976}, Point{at("2025-10-24"), 324.8}, Point{at("2025-12-18"), 324.122})
	check("IRYY", Point{at("2025-10-24"), 3}) // the one month with one a year before
	// There before the day it is out in any case: it counts from now on.
	check("nfp", Point{at("2026-12-04"), 171_000}, Point{now.UnixMilli(), -6000})
	check("UP", Point{now.UnixMilli(), 7_109_000})
	if len(src.asked) != 2 || src.asked[0] != [2]int{2008, 2017} || src.asked[1] != [2]int{2018, 2027} {
		t.Errorf("asked for %v", src.asked)
	}
	for _, c := range [][2]string{{"US", "GDP"}, {"CN", "CPI"}} {
		if _, err := s.Figure(ctx, c[0], c[1]); !errors.Is(err, ErrNone) {
			t.Errorf("%v: %v", c, err)
		}
	}

	// After a restart the moment stays; new months need one request, of the last ten years.
	seen := now.UnixMilli()
	now = now.Add(24 * time.Hour)
	if s, err = New(src, dir, func() time.Time { return now }); err != nil {
		t.Fatal(err)
	}
	src.months["LNS13000000"]["2026-12"] = 7100 // revised
	check("UP", Point{seen, 7_100_000})
	if len(src.asked) != 3 || src.asked[2] != [2]int{2018, 2027} {
		t.Errorf("asked for %v", src.asked)
	}

	// A source that refuses is left alone for hours, and what is known stays.
	now, src.err = now.Add(24*time.Hour), errors.New("no")
	check("UP", Point{seen, 7_100_000})
	check("UP", Point{seen, 7_100_000})
	if len(src.asked) != 4 {
		t.Errorf("asked %d times", len(src.asked))
	}
	if err := os.Remove(filepath.Join(dir, "us.json")); err != nil {
		t.Fatal(err)
	}
	s, _ = New(src, dir, func() time.Time { return now })
	if _, err := s.Figure(ctx, "US", "CPI"); err == nil || errors.Is(err, ErrNone) {
		t.Errorf("without anything: %v", err)
	}
	if _, err := s.Figure(ctx, "US", "CPI"); err == nil || errors.Is(err, ErrNone) {
		t.Errorf("resting: %v", err)
	}
}

func TestWeb(t *testing.T) {
	answer := `{"status":"REQUEST_SUCCEEDED","message":[],"Results":{"series":[{"seriesID":"CUUR0000SA0","data":[
		{"year":"2025","period":"M13","value":"322.1"},{"year":"2025","period":"M11","value":"324.122","footnotes":[{}]},
		{"year":"2025","period":"M10","value":"-"},{"year":"2025","period":"M09","value":"1,324.8"}]}]}}`
	status := 200
	var body string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b := make([]byte, 500)
		n, _ := r.Body.Read(b)
		body = string(b[:n])
		w.WriteHeader(status)
		_, _ = w.Write([]byte(answer))
	}))
	defer srv.Close()
	w := NewWeb()
	w.Address = srv.URL
	got, err := w.Months(context.Background(), []string{"CUUR0000SA0"}, 2017, 2026)
	if err != nil || len(got["CUUR0000SA0"]) != 2 || got["CUUR0000SA0"]["2025-11"] != 324.122 || got["CUUR0000SA0"]["2025-09"] != 1324.8 {
		t.Errorf("%v, %v", got, err)
	}
	if body != `{"endyear":"2026","seriesid":["CUUR0000SA0"],"startyear":"2017"}` {
		t.Errorf("asked %s", body)
	}
	answer = `{"status":"REQUEST_NOT_PROCESSED","message":["the daily threshold"],"Results":{}}`
	if _, err = w.Months(context.Background(), nil, 2017, 2026); err == nil || !strings.Contains(err.Error(), "threshold") {
		t.Errorf("used up: %v", err)
	}
	status = 403
	if _, err = w.Months(context.Background(), nil, 2017, 2026); err == nil {
		t.Error("refused, and no error")
	}
}

type slow struct {
	table
	begun, open chan struct{}
}

func (s *slow) Months(ctx context.Context, ids []string, from, to int) (map[string]map[string]float64, error) {
	s.begun <- struct{}{}
	select {
	case <-s.open:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	return s.table.Months(ctx, ids, from, to)
}

// The source answers 25 times a day: what a chart that is left has begun to
// ask for is there for the next one.
func TestWhoAsksMayLeave(t *testing.T) {
	src := &slow{table{months: map[string]map[string]float64{"LNS14000000": {"2026-05": 4.2}}}, make(chan struct{}, 9), make(chan struct{})}
	s, err := New(src, t.TempDir(), func() time.Time { return time.Date(2026, 6, 20, 0, 0, 0, 0, time.UTC) })
	if err != nil {
		t.Fatal(err)
	}
	ctx, leave := context.WithCancel(context.Background())
	go func() { <-src.begun; leave() }()
	if _, err := s.Figure(ctx, "US", "UR"); !errors.Is(err, context.Canceled) {
		t.Errorf("%v", err)
	}
	close(src.open)
	if got, err := s.Figure(context.Background(), "US", "UR"); err != nil || len(got) != 1 || len(src.asked) != 2 {
		t.Errorf("%v %v, asked for %v", got, err, src.asked)
	}
}

// Go takes these for numbers, and JSON does not: the file would not be written.
func TestNoNumbers(t *testing.T) {
	got, err := parse(strings.NewReader(`{"status":"REQUEST_SUCCEEDED","Results":{"series":[{"seriesID":"X","data":[
		{"year":"2025","period":"M01","value":"NaN"},{"year":"2025","period":"M02","value":"-Inf"},{"year":"2025","period":"M03","value":"3"}]}]}}`))
	if err != nil || len(got["X"]) != 1 || got["X"]["2025-03"] != 3 {
		t.Errorf("%v %v", got, err)
	}
}

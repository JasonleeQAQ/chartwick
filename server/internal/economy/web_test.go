package economy

import (
	"archive/zip"
	"bytes"
	"context"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"chartwick/internal/fetch"
)

var today = time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)

// at is a value of a table, NaN for none.
func at(t *testing.T, x Table, step Step, code, period string) float64 {
	t.Helper()
	n, ok := periodOf(step, period)
	if !ok {
		t.Fatalf("%q is no period", period)
	}
	a, ok := x.Areas[code]
	if i := n - x.First - a.At; ok && i >= 0 && i < len(a.V) {
		return a.V[i]
	}
	return math.NaN()
}

func none(v float64) bool { return math.IsNaN(v) }

func zipped(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var out bytes.Buffer
	z := zip.NewWriter(&out)
	for name, text := range files {
		w, err := z.Create(name)
		if err == nil {
			_, err = w.Write([]byte(text))
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

const bankText = "\ufeff\"Data Source\",\"World Development Indicators\",\n\n\"Last Updated Date\",\"2026-12-16\",\n\n" +
	`"Country Name","Country Code","Indicator Name","Indicator Code","2023","2024","2025","2026",` + "\n" +
	`"Germany","DEU","GDP","X","4562104912373.13","4685592577804.6","","",` + "\n" +
	`"Kosovo","XKX","GDP","X","","","11.5","",` + "\n" +
	`"World","WLD","GDP","X","1","2","3","",` + "\n" +
	`"Channel Islands","CHI","GDP","X","1","2","3","",` + "\n" +
	`"Arab World","ARB","GDP","X","1","2","3","",` + "\n"

func TestTheTableOfTheWorldBank(t *testing.T) {
	got, err := parseBank(zipped(t, map[string]string{"Metadata_Indicator_API_X.csv": "x", "API_X_DS2.csv": bankText}), today)
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Areas) != 3 || got.Updated != "2026-12-16" || !got.sound(Year) {
		t.Errorf("%+v", got)
	}
	if v := at(t, got, Year, "DE", "2024"); v != 4685593000000 {
		t.Errorf("Germany 2024: %v", v)
	}
	if !none(at(t, got, Year, "DE", "2025")) || at(t, got, Year, "XK", "2025") != 11.5 || at(t, got, Year, "1W", "2023") != 1 {
		t.Errorf("%+v", got)
	}
	for name, body := range map[string][]byte{
		"no zip": []byte("<html>"), "no table": zipped(t, map[string]string{"x.csv": "a"}), "no rows": zipped(t, map[string]string{"API_X.csv": "a,b\n"}),
	} {
		if _, err := parseBank(body, today); err == nil {
			t.Errorf("%s was taken", name)
		}
	}
}

func TestTablesWithAValueInARow(t *testing.T) {
	b := build(Quarter, today)
	err := parseSDMX(b, []byte("DATAFLOW,REF_AREA,FREQ,TIME_PERIOD,OBS_VALUE,OBS_STATUS\nx,USA,Q,2026-Q3,2.31,A\nx,USA,Q,2026-Q1,2,A\nx,EA20,Q,2026-Q3,1.1,A\nx,DEU,Q,2026-Q2,NaN,M\nx,DEU,Q,2027-Q2,3,A\nx,DEU,Q,2026-07,3,A\nx,OECDE,Q,2026-Q2,1,A\nx\n"))
	got := b.table()
	if err != nil || len(got.Areas) != 2 || at(t, got, Quarter, "US", "2026-Q3") != 2.31 || !none(at(t, got, Quarter, "US", "2026-Q2")) || at(t, got, Quarter, "EA", "2026-Q3") != 1.1 {
		t.Errorf("%v %+v", err, got)
	}
	b = build(Month, today)
	if err := parseSDMX(b, []byte("FREQ:Frequency,REF_AREA:Reference area,TIME_PERIOD:Period,OBS_VALUE:Value\nM: Monthly,XM: Euro area,2026-11,2\nM: Monthly,DE: Germany,1998-12,3\nM: Monthly,DE: Germany,2020-12,9\nM: Monthly,GB: United Kingdom,2026-11,3.75\n")); err != nil {
		t.Fatal(err)
	}
	shareEuro(b)
	got = b.table()
	if at(t, got, Month, "DE", "1998-12") != 3 || !none(at(t, got, Month, "DE", "2020-12")) || at(t, got, Month, "DE", "2026-11") != 2 || at(t, got, Month, "BG", "2026-11") != 2 || at(t, got, Month, "GB", "2026-11") != 3.75 {
		t.Errorf("%+v", got)
	}
	for _, bad := range []string{"", "<html>\n", "REF_AREA,TIME_PERIOD\nUS,2026-01\n", "REF_AREA,TIME_PERIOD,OBS_VALUE\n", "REF_AREA,TIME_PERIOD,OBS_VALUE\n\"US,2026-01,1\n"} {
		if err := parseSDMX(build(Month, today), []byte(bad)); err == nil {
			t.Errorf("%q was taken", bad)
		}
	}
}

const stat = `{"value":{"0":2.1,"1":2.2,"2":3.4,"5":9,"7":1.5},"id":["freq","geo","time"],"size":[1,4,2],"dimension":{"freq":{"category":{"index":{"M":0}}},
 "geo":{"category":{"index":{"EA20":0,"EL":1,"EA21":2,"NO":3}}},"time":{"category":{"index":{"2026-10":0,"2026-11":1}}}}}`

func TestTheTableOfEurostat(t *testing.T) {
	b := build(Month, today)
	if err := parseStat(t.Context(), b, []byte(stat)); err != nil {
		t.Fatal(err)
	}
	got := b.table()
	if at(t, got, Month, "EA", "2026-10") != 2.1 || at(t, got, Month, "EA", "2026-11") != 9 || at(t, got, Month, "GR", "2026-10") != 3.4 || !none(at(t, got, Month, "GR", "2026-11")) || at(t, got, Month, "NO", "2026-11") != 1.5 {
		t.Errorf("%+v", got)
	}
	for _, bad := range []string{"", "{}", strings.Replace(stat, "[1,4,2]", "[2,4,2]", 1), strings.Replace(stat, "[1,4,2]", "[1,4]", 1), strings.Replace(stat, `"geo","time"`, `"x","time"`, 1)} {
		if err := parseStat(t.Context(), build(Month, today), []byte(bad)); err == nil {
			t.Errorf("%.60q was taken", bad)
		}
	}
}

// All addresses begin at a host of ours and the two offices are put together.
func TestWhatIsAsked(t *testing.T) {
	var asked []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.URL.String())
		switch {
		case strings.HasPrefix(r.URL.Path, "/v2/en/"):
			_, _ = w.Write(zipped(t, map[string]string{"API_X.csv": bankText}))
		case strings.HasPrefix(r.URL.Path, "/eurostat/"):
			_, _ = w.Write([]byte(stat))
		case strings.HasPrefix(r.URL.Path, "/public/rest/"):
			_, _ = w.Write([]byte("REF_AREA,TIME_PERIOD,OBS_VALUE\nUSA,2026-11,3.7\nGRC,2025-12,2.6\nGRC,2026-10,2\n"))
		default:
			w.WriteHeader(http.StatusServiceUnavailable)
		}
	}))
	defer srv.Close()
	h := fetch.New(srv.URL, 0, time.Hour)
	w := &Web{bank: h, oecd: h, eurostat: h, bis: h, now: func() time.Time { return today }}
	ctx := context.Background()
	if got, err := w.Read(ctx, *byID["gdp"]); err != nil || len(got.Areas) != 3 {
		t.Errorf("%v %+v", err, got)
	}
	got, err := w.Read(ctx, *byID["inflation-m"])
	if err != nil || got.Areas["GR"].From != Eurostat || !none(at(t, got, Month, "GR", "2025-12")) || at(t, got, Month, "GR", "2026-10") != 3.4 || got.Areas["US"].From != "" {
		t.Errorf("%v %+v", err, got)
	}
	if _, err := w.Read(ctx, *byID["policy"]); err == nil {
		t.Error("an answer with status 503 was taken")
	}
	want := []string{
		"/v2/en/indicator/NY.GDP.MKTP.CD?downloadformat=csv",
		"/public/rest/data/OECD.SDD.STES,DSD_KEI@DF_KEI,4.0/.M.CP.GR._Z._Z.GY?startPeriod=1990-01&format=csvfile&dimensionAtObservation=AllDimensions",
		"/eurostat/api/dissemination/statistics/1.0/data/prc_hicp_minr?format=JSON&lang=EN&unit=RCH_A&coicop18=TOTAL&sinceTimePeriod=1990-01",
		"/api/v2/data/dataflow/BIS/WS_CBPOL/1.0/M.?format=csv&startPeriod=1990-01",
	}
	if strings.Join(asked, "\n") != strings.Join(want, "\n") {
		t.Errorf("asked\n%s", strings.Join(asked, "\n"))
	}
}

func TestPeriods(t *testing.T) {
	for _, x := range []struct {
		step Step
		text string
		ok   bool
	}{{Year, "2025", true}, {Year, "2025-01", false}, {Year, "1066", false}, {Quarter, "2026-Q4", true}, {Quarter, "2026-Q5", false}, {Quarter, "2026-04", false}, {Month, "2026-12", true}, {Month, "2026-13", false}, {Month, "2026-1", false}, {Month, "x", false}} {
		n, ok := periodOf(x.step, x.text)
		if ok != x.ok || (ok && nameOf(x.step, n) != x.text) {
			t.Errorf("%s %s: %v %s", x.step, x.text, ok, nameOf(x.step, n))
		}
	}
	for step, want := range map[Step]string{Year: "2026", Quarter: "2026-Q4", Month: "2026-12"} {
		if got := nameOf(step, periodAt(step, today)); got != want {
			t.Errorf("%s: %s", step, got)
		}
	}
}

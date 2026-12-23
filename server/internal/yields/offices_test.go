package yields

import (
	"archive/zip"
	"bytes"
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"chartwick/internal/fetch"
)

// value is a yield of a day, -1 for none.
func value(days []Day, terms []string, date, term string) float64 {
	for _, d := range days {
		if v := d.Values[slices.Index(terms, term)]; d.Date == date && v != nil {
			return *v
		}
	}
	return -1
}

func TestTablesOfTheOffices(t *testing.T) {
	for _, x := range []struct {
		country string
		parse   func([]byte) ([]Day, error)
		body    string
		days    int
		date    string
		want    map[string]float64
	}{
		{"EA", parseECB, "KEY,FREQ,DATA_TYPE_FM,TIME_PERIOD,OBS_VALUE\nx,B,SR_10Y,2026-12-14,3.1562197315\nx,B,SR_2Y,2026-12-14,2.5\nx,B,SR_10Y,2026-12-15,3.2\nx,B,SR_9Y,2026-12-15,3.2\nx,B,SR_2Y,2026-12,1\n", 2, "2026-12-14", map[string]float64{"10Y": 3.156, "2Y": 2.5, "5Y": -1}},
		{"DE", parseBundesbank, "\ufeff\"\",BBSIS.D.I.ZST.ZI.EUR.S1311.B.A604.R02XX.R.A.A._Z._Z.A,BBSIS.D.I.ZST.ZI.EUR.S1311.B.A604.R02XX.R.A.A._Z._Z.A_FLAGS,BBSIS.D.I.ZST.ZI.EUR.S1311.B.A604.R10XX.R.A.A._Z._Z.A,x_FLAGS\n\"\",Term structure,,Term structure,\nunit,Prozent,,Prozent,\n2026-12-18,3.03,,3.25,\n2026-12-19,.,No value available,.,No value available\n", 1, "2026-12-18", map[string]float64{"2Y": 3.03, "10Y": 3.25, "30Y": -1}},
		{"JP", parseJapan, "Interest Rate,,,(Unit : %)\nDate,1Y,2Y,10Y,40Y\n1974/9/24,10.327,9.362,-,-\n2026/11/30,1.685,1.804,2.71,4.053\nnote,,,,\n", 2, "2026-11-30", map[string]float64{"1Y": 1.685, "10Y": 2.71, "40Y": 4.053}},
		{"CA", parseCanada, "\ufeff\"TERMS AND CONDITIONS\"\n\"https://x/\"\n\n\"SERIES\"\n\"id\",\"label\"\n\"BD.CDN.2YR.DQ.YLD\",\"a, b\"\n\n\"OBSERVATIONS\"\n\"date\",\"BD.CDN.10YR.DQ.YLD\",\"BD.CDN.2YR.DQ.YLD\",\"BD.CDN.LONG.DQ.YLD\",\"BD.CDN.RRB.DQ.YLD\"\n\"2026-12-21\",\"3.74\",\"3.29\",\"4.17\",\"2.04\"\n", 1, "2026-12-21", map[string]float64{"2Y": 3.29, "10Y": 3.74, "30Y": 4.17}},
	} {
		days, err := x.parse([]byte(x.body))
		if err != nil || len(days) != x.days {
			t.Errorf("%s: %v %+v", x.country, err, days)
			continue
		}
		for term, want := range x.want {
			if got := value(days, termsOf(x.country), x.date, term); got != want {
				t.Errorf("%s %s: %v, want %v", x.country, term, got, want)
			}
		}
		for _, bad := range []string{"", "<html><body>x</body></html>", "Date\n"} {
			if _, err := x.parse([]byte(bad)); err == nil {
				t.Errorf("%s: %q was taken", x.country, bad)
			}
		}
	}
}

func zipOf(t *testing.T, files map[string][]byte) []byte {
	t.Helper()
	var out bytes.Buffer
	z := zip.NewWriter(&out)
	for name, body := range files {
		w, err := z.Create(name)
		if err == nil {
			_, err = w.Write(body)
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

// workbook has the curve of one day; the numbers of days count from 1899-12-30.
// The older ones have another name for the sheet.
func workbook(t *testing.T, day int, two float64) []byte {
	sheet := "4. spot curve"
	if day < 45_000 {
		sheet = "4. nominal spot curve"
	}
	return zipOf(t, map[string][]byte{
		"xl/workbook.xml":            []byte(`<workbook xmlns="m" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="info" r:id="rId1"/><sheet name="` + sheet + `" r:id="rId5"/></sheets></workbook>`),
		"xl/_rels/workbook.xml.rels": []byte(`<Relationships><Relationship Id="rId5" Target="worksheets/sheet5.xml"/><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`),
		"xl/worksheets/sheet5.xml": []byte(fmt.Sprintf(`<worksheet><sheetData><row r="1"><c r="B1" t="s"><v>22</v></c></row>
<row r="4"><c r="A4" t="s"><v>16</v></c><c r="B4"><v>0.5</v></c><c r="C4"><v>1</v></c><c r="D4"><v>1.5</v></c><c r="E4"><v>2</v></c><c r="U4"><v>10</v></c></row>
<row r="5"><c r="A5" t="e"><v>#VALUE!</v></c><c r="B5"/></row>
<row r="6"><c r="A6" s="18"><v>%d</v></c><c r="B6"><v>4.3</v></c><c r="C6"><v>4.4847426</v></c><c r="E6"><v>%g</v></c><c r="U6" t="e"><v>#N/A</v></c></row>
<row r="7"><c r="A7"/><c r="B7"/></row></sheetData></worksheet>`, day, two)),
	})
}

func TestTheWorkbooksOfTheBankOfEngland(t *testing.T) {
	now := time.Now().UTC()
	serial := func(day time.Time) int {
		return int(day.Sub(time.Date(1899, 12, 30, 0, 0, 0, 0, time.UTC)).Hours() / 24)
	}
	month := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
	old := time.Date(2020, 3, 4, 0, 0, 0, 0, time.UTC)
	latest := zipOf(t, map[string][]byte{"OIS daily data current month.xlsx": []byte("x"), "GLC Nominal daily data current month.xlsx": workbook(t, serial(month), 4.61)})
	archive := zipOf(t, map[string][]byte{
		"GLC Nominal daily data_1979 to 1984.xlsx": bytes.Repeat([]byte("no workbook "), 100_000), "GLC Nominal daily data_2016 to 2024.xlsx": workbook(t, serial(old), 0.21),
		"GLC Nominal daily data_2025 to present.xlsx": workbook(t, serial(month)-40, 4.5),
	})
	var asked []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, name := latest, "latest"
		if strings.HasSuffix(r.URL.Path, "/glcnominalddata.zip") {
			body, name = archive, "archive "+r.Header.Get("Range")
		}
		asked = append(asked, name)
		http.ServeContent(w, r, "x.zip", now, bytes.NewReader(body))
	}))
	defer srv.Close()
	src := &england{fetch.New(srv.URL, 0, time.Hour)}
	ctx := context.Background()
	days, err := src.Year(ctx, 2020, "")
	if err != nil || len(days) != 1 || value(days, termsOf("GB"), "2020-03-04", "2Y") != 0.21 || value(days, termsOf("GB"), "2020-03-04", "1Y") != 4.485 || value(days, termsOf("GB"), "2020-03-04", "10Y") != -1 {
		t.Fatalf("%v %+v", err, days)
	}
	if !strings.HasPrefix(asked[0], "archive bytes=0-0") || slices.Contains(asked, "latest") {
		t.Errorf("asked %v", asked)
	}
	asked = nil
	if days, err = src.Year(ctx, now.Year(), ""); err != nil || len(days) != 2 {
		t.Errorf("%v %+v", err, days)
	}
	asked = nil
	if days, err = src.Year(ctx, now.Year(), month.AddDate(0, 0, -3).Format(time.DateOnly)); err != nil || len(days) != 1 || !slices.Equal(asked, []string{"latest"}) {
		t.Errorf("%v %+v %v", err, days, asked)
	}
	if _, err = src.Year(ctx, 1970, ""); err == nil {
		t.Error("a year without a workbook was found")
	}
	for _, bad := range [][]byte{nil, []byte("PK"), zipOf(t, map[string][]byte{"xl/workbook.xml": []byte("<x>")})} {
		if _, err := parseBook(bad); err == nil {
			t.Errorf("%.20q was taken", bad)
		}
	}
}

func TestWhenTheNewestAreOut(t *testing.T) {
	of := func(code, now string) string {
		at, err := time.Parse(time.RFC3339, now)
		if err != nil {
			t.Fatal(err)
		}
		m := Markets[slices.IndexFunc(Markets, func(m Market) bool { return m.Code == code })]
		day, _ := m.newest(at)
		return day
	}
	for _, x := range [][3]string{
		{"US", "2026-12-22T20:29:00Z", "2026-12-21"}, {"US", "2026-12-22T20:31:00Z", "2026-12-22"}, {"US", "2026-12-20T12:00:00Z", "2026-12-18"},
		{"EA", "2026-12-22T12:00:00Z", "2026-12-21"}, {"EA", "2026-12-21T12:00:00Z", "2026-12-18"}, {"JP", "2026-12-22T00:30:00Z", "2026-12-18"}, {"JP", "2026-12-22T01:30:00Z", "2026-12-21"},
	} {
		if got := of(x[0], x[1]); got != x[2] {
			t.Errorf("%s at %s: %s, want %s", x[0], x[1], got, x[2])
		}
	}
}

func TestSeveralYearsAtOnce(t *testing.T) {
	for _, x := range [][4]int{{2026, 2026, 2026, 2026}, {2025, 2026, 2025, 2025}, {2022, 2026, 2020, 2024}, {2019, 2026, 2015, 2019}} {
		if from, to := span(x[0], x[1]); from != x[2] || to != x[3] {
			t.Errorf("%v: %d to %d", x, from, to)
		}
	}
}

// bulk gives all its years, whatever is asked for.
type bulk struct{ asked int }

func (b *bulk) Year(context.Context, int, string) ([]Day, error) {
	b.asked++
	var out []Day
	for y := 1985; y <= 2026; y++ {
		v := make([]*float64, len(termsOf("JP")))
		v[1], v[9] = new(1.0), new(float64(y-1980))
		out = append(out, Day{Date: fmt.Sprintf("%d-06-01", y), Values: v}, Day{Date: fmt.Sprintf("%d-06-02", y), Values: v})
	}
	return out, nil
}

func TestYearsThatCameWithAnotherAreKept(t *testing.T) {
	now := time.Date(2026, 6, 3, 3, 0, 0, 0, time.UTC)
	src := &bulk{}
	book, err := OpenAll(func(m Market) Source {
		if m.Code == "JP" {
			return src
		}
		return silent{}
	}, t.TempDir(), func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(book.Close)
	s := book.Of("JP")
	for range 4 {
		s.Spread("10Y", "2Y")
		s.wg.Wait()
	}
	got, ok := s.Spread("10Y", "2Y")
	if !ok || got.Country != "JP" || got.Missing != 0 || len(got.Dates) != 2*37 || got.Dates[0] != "1990-06-01" || src.asked > 2 {
		t.Errorf("%d days, %d missing, asked %d times", len(got.Dates), got.Missing, src.asked)
	}
	if c := s.Curves(t.Context(), []string{"2010-06-05"}); c.Country != "JP" || len(c.Terms) != 15 || c.Latest != "2026-06-02" || c.Curves[1].Date != "2010-06-02" {
		t.Errorf("%+v", c)
	}
	if _, ok := s.Spread("10Y", "3M"); ok {
		t.Error("a term Japan does not have was taken")
	}
	if book.Of("XX") != nil || book.Of("") != nil {
		t.Error("a store for no country")
	}
}

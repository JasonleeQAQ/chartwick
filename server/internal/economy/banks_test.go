package economy

import (
	"context"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"chartwick/internal/fetch"
)

// The answers as they were on 24 December 2026, shortened.
var bankAnswers = map[string]string{
	"/api/rates": `{ "refRates": [ { "effectiveDate": "2026-12-22", "type": "EFFR" ,"percentRate": 4.14 ,"targetRateFrom": 4.00 ,"targetRateTo": 4.25 ,"revisionIndicator": "" },
		{ "effectiveDate": "2008-12-16", "targetRateFrom": 0.00 ,"targetRateTo": 0.25 }, { "effectiveDate": "2008-11-28", "targetRateFrom": 1.00 }, { "effectiveDate": "2001-09-17" } ] }`,
	"/service/data": "KEY,FREQ,REF_AREA,CURRENCY,PROVIDER_FM,INSTRUMENT_FM,PROVIDER_FM_ID,DATA_TYPE_FM,TIME_PERIOD,OBS_VALUE\n" +
		"FM.B,B,U2,EUR,4F,KR,DFR,LEV,2025-06-11,2\nFM.B,B,U2,EUR,4F,KR,DFR,LEV,2026-09-16,2.5\nFM.B,B,U2,EUR,4F,KR,DFR,LEV,2026-12-23,2.75\nFM.B,B,U2,EUR,4F,KR,DFR,LEV,2027-02-10,9\n",
	"/boeapps":  "DATE,IUDBEDR\r\n02 Jan 1990,14.875\r\n22 Dec 2026,4\r\n",
	"/api/v1":   `{"STATUS":200,"RESULTSET":[{"SERIES_CODE":"STRECLUCON","VALUES":{"SURVEY_DATES":[202609,202610,202611],"VALUES":[0.977,null,1.227]}}]}`,
	"/api/cube": "\ufeff\"CubeId\";\"snbgwdzid\"\n\"PublishingDate\";\"2026-12-21 10:00\"\n\n\"Date\";\"D0\";\"Value\"\n\"2019-06-03\";\"LZ\";\n\"2026-12-18\";\"LZ\";\"0\"\n",
	"/valet":    "\ufeff\"TERMS AND CONDITIONS\"\n\"https://www.bankofcanada.ca/terms/\"\n\n\"OBSERVATIONS\"\n\"date\",\"V39079\"\n\"2026-12-09\",\"2.50\"\n\"2026-12-10\",\"2.75\"\n",
	"/swea":     `[{"date":"1994-06-01","value":6.95},{"date":"2026-12-23","value":2}]`,
	"/api/data": "FREQ;Frequency;TIME_PERIOD;OBS_VALUE;CALC_METHOD\nB;Business;2026-12-22;4.5;\n",
	"/cs/":      "\ufeffPLATNA_OD|CNB_REPO_SAZBA_V_%\n20260619|3,75\n20261106|4,00",
	"/dane":     `<?xml version="1.0" encoding="utf-8"?><stopy_procentowe_archiwum><pozycje obowiazuje_od="2026-03-05"><pozycja id="lom" oprocentowanie="4,25" /><pozycja id="ref" oprocentowanie="3,75" /></pozycje></stopy_procentowe_archiwum>`,
	"/public":   `{"header":{"success":true},"result":{"datasize":1,"records":[{"end_of_date":"2026-12-23","disc_win_base_rate":4.5},{"end_of_date":"2026-12-22","disc_win_base_rate":null}]}}`,
	"/dados":    `[{"data":"01/11/2026","valor":"13.75"},{"data":"24/12/2026","valor":"13.50"}]`,
}

func banksAt(t *testing.T, refuse func(path string) bool) *Web {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if refuse != nil && refuse(r.URL.Path) {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		best := ""
		for prefix := range bankAnswers {
			if strings.HasPrefix(r.URL.Path, prefix) && len(prefix) > len(best) {
				best = prefix
			}
		}
		_, _ = w.Write([]byte(bankAnswers[best]))
	}))
	t.Cleanup(srv.Close)
	at := func(string) *fetch.Host { return fetch.New(srv.URL, 0, time.Hour) }
	return &Web{banks: banks(at), now: func() time.Time { return time.Date(2026, 12, 24, 9, 0, 0, 0, time.UTC) }}
}

func TestTheRatesOfTheCentralBanks(t *testing.T) {
	w := banksAt(t, nil)
	got, err := w.Read(t.Context(), *byID["policy"])
	if err != nil || len(got.Missing) != 0 || !got.sound(Month) {
		t.Fatalf("%v missing %v", err, got.Missing)
	}
	for _, x := range []struct {
		area, month string
		want        float64
	}{
		{"US", "2026-12", 4.25}, {"US", "2008-11", 1}, {"US", "2008-12", 0.25}, {"EA", "2026-12", 2.75}, {"EA", "2026-11", 2.5}, {"EA", "2026-05", 2}, {"DE", "2026-12", 2.75},
		{"GB", "2026-12", 4}, {"JP", "2026-11", 1.227}, {"CH", "2026-12", 0}, {"CA", "2026-12", 2.75}, {"SE", "2026-12", 2}, {"NO", "2026-12", 4.5},
		{"CZ", "2026-12", 4}, {"CZ", "2026-10", 3.75}, {"PL", "2026-12", 3.75}, {"HK", "2026-12", 4.5}, {"BR", "2026-12", 13.5},
	} {
		if v := at(t, got, Month, x.area, x.month); v != x.want {
			t.Errorf("%s %s: %v, want %v", x.area, x.month, v, x.want)
		}
	}
	if _, ok := got.Areas["IL"]; ok {
		t.Error("the Bank of Israel does not allow its figures to be copied")
	}
	if !none(at(t, got, Month, "JP", "2026-10")) || !none(at(t, got, Month, "US", "2001-09")) {
		t.Error("a month without a value has one")
	}
	if got.Areas["DE"].From != "European Central Bank" || got.Areas["BG"].From != "European Central Bank" || got.Areas["JP"].From != "Bank of Japan" {
		t.Errorf("%+v", got.Areas["DE"])
	}
	if !none(at(t, got, Month, "BG", "2025-12")) || at(t, got, Month, "BG", "2026-01") != 2 {
		t.Error("Bulgaria has the euro from 2026 on")
	}
}

func TestABankThatRefusesIsMissingAlone(t *testing.T) {
	w := banksAt(t, func(path string) bool { return strings.HasPrefix(path, "/service") || strings.HasPrefix(path, "/swea") })
	got, err := w.Read(t.Context(), *byID["policy"])
	if err != nil || !slices.Equal(got.Missing, []string{"EA", "SE"}) || got.Areas["US"].V == nil || got.Areas["DE"].V != nil {
		t.Fatalf("%v %v", err, got.Missing)
	}
	old := Table{First: 2020 * 12, Areas: map[string]Series{"SE": {At: 3, V: Values{1, 2}}, "DE": {V: Values{5}}, "US": {V: Values{99}}, "NZ": {V: Values{7}}}}
	us := at(t, got, Month, "US", "2026-12")
	got.keep(old)
	if at(t, got, Month, "SE", "2020-05") != 2 || at(t, got, Month, "DE", "2020-01") != 5 || at(t, got, Month, "US", "2026-12") != us || got.Areas["NZ"].V != nil || !got.sound(Month) {
		t.Errorf("%+v", got.Areas["SE"])
	}
	late := Table{First: 2026 * 12, Areas: map[string]Series{"US": {V: Values{3}}}, Missing: []string{"SE"}}
	late.keep(old)
	if at(t, late, Month, "SE", "2020-04") != 1 || at(t, late, Month, "US", "2026-01") != 3 {
		t.Errorf("what is older than all that was read: %+v", late)
	}
	if _, err := banksAt(t, func(string) bool { return true }).Read(t.Context(), *byID["policy"]); err == nil {
		t.Error("no bank answered, and that is no error")
	}
}

// A table may have lines about itself before its head, and days without a rate.
func TestColumns(t *testing.T) {
	got := map[string]float64{}
	err := columns(",", "Series ID", "FIRMMCRTD", "02-Jan-2006")([]byte("\ufeffF1 INTEREST RATES\nTitle,Cash Rate Target,Change\nSeries ID,FIRMMCRTD,FIRMMCCRT\n22-Dec-2026,4.85,\n23-Dec-2026,,\n"),
		func(day string, v float64) { got[day] = v })
	if err != nil || len(got) != 1 || got["2026-12-22"] != 4.85 {
		t.Errorf("%v %v", got, err)
	}
}

func TestDamagedRates(t *testing.T) {
	for _, k := range banks(func(string) *fetch.Host { return nil }) {
		for _, body := range []string{"", "<html><body>Access denied</body></html>", "{}", "[", "[1]"} {
			n := 0
			if err := k.read([]byte(body), func(_ string, v float64) {
				if !math.IsNaN(v) {
					n++
				}
			}); n > 0 {
				t.Errorf("%s took %q: %v", k.name, body, err)
			}
		}
	}
}

// One that hangs costs its own time only.
func TestABankThatHangsIsMissingAlone(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) { <-r.Context().Done() }))
	t.Cleanup(srv.Close)
	w := banksAt(t, nil)
	w.bankTime = 2 * time.Second
	for i := range w.banks {
		if w.banks[i].area == "HK" {
			w.banks[i].host = fetch.New(srv.URL, 0, time.Hour)
		}
	}
	ctx, cancel := context.WithTimeout(t.Context(), 6*time.Second)
	defer cancel()
	got, err := w.Read(ctx, *byID["policy"])
	if err != nil || !slices.Equal(got.Missing, []string{"HK"}) || got.Areas["US"].V == nil {
		t.Errorf("%v missing %v", err, got.Missing)
	}
}

func TestTheBanksRestLonger(t *testing.T) {
	for _, k := range NewWeb().banks {
		if k.host.Most != 12*time.Hour {
			t.Errorf("%s: an hour after every refusal", k.name)
		}
	}
}

// What is refused in the end must not fill the memory first.
func TestLongAnswersOfBanksTakeLittle(t *testing.T) {
	fill := func(head, one, end string) []byte {
		return []byte(head + strings.Repeat(one+",", (mostRates-len(head)-len(end))/(len(one)+1)-1) + one + end)
	}
	for _, x := range []struct {
		area string
		body []byte
	}{
		{"US", fill(`{"refRates":[`, `{}`, `]}`)}, {"SE", fill(`[`, `{}`, `]`)}, {"BR", fill(`[`, `{}`, `]`)}, {"HK", fill(`{"result":{"records":[`, `{}`, `]}}`)},
		{"JP", fill(`{"RESULTSET":[`, `{}`, `]}`)},
		{"JP", fill(`{"RESULTSET":[{"VALUES":{"SURVEY_DATES":[`, `1`, `],"VALUES":[1]}}]}`)},
		{"JP", fill(`{"RESULTSET":[{"VALUES":{"SURVEY_DATES":[1],"VALUES":[`, `1`, `]}}]}`)},
	} {
		for _, k := range banks(func(string) *fetch.Host { return nil }) {
			if k.area != x.area {
				continue
			}
			var before, after runtime.MemStats
			runtime.ReadMemStats(&before)
			err := k.read(x.body, func(string, float64) {})
			runtime.ReadMemStats(&after)
			if mb := (after.TotalAlloc - before.TotalAlloc) >> 20; err == nil || mb > 60 {
				t.Errorf("%s %.50s: %d MB, err=%v", k.area, x.body, mb, err)
			}
		}
	}
}

// The page finds the words a bank asks for by the area or by the name given here.
func TestBanksHaveTheirWords(t *testing.T) {
	page, err := os.ReadFile("../../../web/src/features/economy/bank-words.ts")
	if err != nil {
		t.Fatal(err)
	}
	names := BankNames()
	if n := strings.Count(string(page), "bank: '"); n != len(names) {
		t.Errorf("words of %d banks, there are %d", n, len(names))
	}
	for area, name := range names {
		if !regexp.MustCompile(`(?m)^  ` + area + `: \{\s+bank: '` + regexp.QuoteMeta(name) + `',`).Match(page) {
			t.Errorf("no words of %s, %s", area, name)
		}
	}
}

func TestBankOfAFigure(t *testing.T) {
	for _, c := range [][3]string{{"us", "INTR", "US"}, {"DE", "policy", "EA"}, {"EU", "INTR", "EA"}, {"HK", " policy", "HK"}, {"US", "UR", ""}, {"US", "rate-3m", ""}, {"US", "nothing", ""}} {
		if got := BankOf(c[0], c[1]); got != c[2] {
			t.Errorf("%s of %s: %q, want %q", c[1], c[0], got, c[2])
		}
	}
}

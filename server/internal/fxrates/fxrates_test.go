package fxrates

import (
	"archive/zip"
	"bytes"
	"context"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"chartwick/internal/fetch"
)

const some = `Date,USD,JPY,CYP,HKD,
2024-03-18,1.0892,162.51,N/A,8.5195,
2024-03-15,1.089,162.03,N/A,8.5188,
nonsense
2024-03-14,1.0925,161.7,N/A,N/A,
1999-01-04,1.1789,133.73,0.58231,9.1332,
`

func packed(t *testing.T, text string) []byte {
	var out bytes.Buffer
	z := zip.NewWriter(&out)
	f, err := z.Create("eurofxref-hist.csv")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = f.Write([]byte(text))
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func TestTable(t *testing.T) {
	got, err := parse(packed(t, some), []string{"USD", "EUR", "JPY", "HKD", "CHF"})
	if err != nil {
		t.Fatal(err)
	}
	friday := int(time.Date(2024, 3, 15, 0, 0, 0, 0, time.UTC).Unix() / secondsADay)
	hkd := got["HKD"]
	if len(got) != 3 || len(hkd.Days) != 3 || !slices.IsSorted(hkd.Days) || hkd.Days[1] != friday || math.Abs(hkd.Price[1]-1.089/8.5188) > 1e-12 {
		t.Errorf("%+v", got)
	}
	if eur := got["EUR"]; len(eur.Days) != 4 || eur.Price[3] != 1.0892 {
		t.Errorf("%+v", eur)
	}
	for name, bad := range map[string][]byte{
		"none": nil, "no archive": []byte("<html>"), "another": packed(t, "a,b\n1,2\n"), "empty": packed(t, "Date,USD,\n"), "wide": packed(t, "Date,USD,"+strings.Repeat(",", mostLine)),
	} {
		if _, err := parse(bad, []string{"EUR"}); err == nil {
			t.Errorf("%s was read", name)
		}
	}
}

func TestAskedOnce(t *testing.T) {
	asked, status := 0, http.StatusOK
	web := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked++
		if r.URL.RequestURI() != path || status != http.StatusOK {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		_, _ = w.Write(packed(t, some))
	}))
	defer web.Close()
	s := Open(t.TempDir() + "/fx")
	s.host = fetch.New(web.URL, 0, time.Hour)
	load := func() {
		t.Helper()
		if got, err := s.Load(context.Background(), []string{"HKD"}); err != nil || len(got["HKD"].Days) != 3 {
			t.Fatalf("%v, %+v", err, got)
		}
	}
	load()
	load()
	if asked != 1 {
		t.Errorf("asked %d times", asked)
	}
	// After a year it is asked again; a refusal leaves what there is.
	old := time.Now().Add(-oldAfter - time.Hour)
	if err := os.Chtimes(s.file, old, old); err != nil {
		t.Fatal(err)
	}
	status = http.StatusForbidden
	load()
	load()
	if asked != 2 {
		t.Errorf("asked %d times after a refusal", asked)
	}
	empty := Open(t.TempDir())
	empty.host = fetch.New(web.URL, 0, 0)
	for range 3 {
		if got, err := empty.Load(context.Background(), []string{"HKD"}); err == nil {
			t.Fatalf("refused, and yet %v", got)
		}
	}
	if asked != 3 || empty.wait != 2*time.Hour {
		t.Errorf("asked %d times, next wait %v", asked, empty.wait)
	}
}

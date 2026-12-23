package market

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"runtime"
	"strings"
	"testing"
)

type answering func(*http.Request) string

func (f answering) RoundTrip(r *http.Request) (*http.Response, error) {
	return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(f(r))), Request: r}, nil
}

func allocated(fn func()) uint64 {
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	fn()
	runtime.ReadMemStats(&after)
	return (after.TotalAlloc - before.TotalAlloc) >> 20
}

func TestAListWithoutEndTakesLittleMemory(t *testing.T) {
	const many = 1_500_000
	empty := "[" + strings.Repeat("{},", many-1) + "{}]"
	try := func(name string, c Crypto) {
		var err error
		if used := allocated(func() { _, err = c.Tickers(context.Background()) }); err == nil || !strings.Contains(err.Error(), "more than") || used > 64 {
			t.Errorf("%s: %d MB, %v", name, used, err)
		}
	}
	client := &http.Client{Transport: answering(func(r *http.Request) string {
		switch h := r.URL.Host; {
		case h == bybitHost:
			return `{"retCode":0,"result":{"list":` + empty + `}}`
		case strings.HasSuffix(h, "bitget.com"):
			return `{"code":"00000","data":` + empty + `}`
		case h == "contract.mexc.com":
			return `{"success":true,"data":` + empty + `}`
		}
		return empty
	})}
	for _, ex := range Exchanges {
		if ex.Spot != nil {
			try(ex.Name, ex.Spot(client))
		}
		if ex.Perp != nil && ex.Name != "Hyperliquid" {
			try(ex.Name+" perpetuals", ex.Perp(client))
		}
	}
	// Hyperliquid's answers are lists of lists: each of them can be the long one.
	for name, meta := range map[string]string{"parts": empty, "universe": `[{"universe":` + empty + `},[]]`, "contexts": `[{"universe":[]},` + empty + `]`} {
		try("Hyperliquid "+name, Hyperliquid{HTTP: &http.Client{Transport: answering(func(r *http.Request) string {
			if body, _ := io.ReadAll(r.Body); strings.Contains(string(body), "perpDexs") {
				return "[null]"
			}
			return meta
		})}})
	}
	try("Hyperliquid dexes", Hyperliquid{HTTP: &http.Client{Transport: answering(func(*http.Request) string { return empty })}})
}

func TestRowsOf(t *testing.T) {
	for in, want := range map[string]int{"null": 0, "[]": 0, "[1,2]": 2} {
		var l rowsOf[int]
		if err := json.Unmarshal([]byte(in), &l); err != nil || len(l) != want {
			t.Errorf("%s: %v %v", in, l, err)
		}
	}
	for _, in := range []string{`{}`, `7`, `["a"]`} {
		var l rowsOf[int]
		if err := json.Unmarshal([]byte(in), &l); err == nil {
			t.Errorf("%s is read: %v", in, l)
		}
	}
	// Only the first of the changes by time zone is of use.
	var x mexcTicker
	if err := json.Unmarshal([]byte(`{"riseFallRatesOfTimezone":[0.5`+strings.Repeat(",0", 100_000)+`]}`), &x); err != nil || len(x.ByZone) != 1 || x.ByZone[0] != 0.5 {
		t.Errorf("%d zones, %v", len(x.ByZone), err)
	}
}

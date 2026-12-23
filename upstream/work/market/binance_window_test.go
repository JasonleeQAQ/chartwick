package market

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestChanges(t *testing.T) {
	body, status, asked, n := `[{"symbol":"BTCUSDT","openPrice":"47178.21000000","lastPrice":"47246.88000000","count":446150},{"symbol":"OLDUSDT","openPrice":"1.0","lastPrice":"1.0","count":0},
{"symbol":"ODDUSDT","openPrice":"1e-300","lastPrice":"1e300","count":3}]`, 200, "", 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n++
		asked = r.URL.Query().Get("symbols") + r.URL.Query().Get("windowSize")
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	defer srv.Close()
	b := Binance{HTTP: &http.Client{}, Base: srv.URL}
	got, err := b.Changes(context.Background(), "4h", []string{"BTCUSDT", "OLDUSDT"})
	if err != nil || len(got) != 1 || got["BTCUSDT"] != 0.15 || asked != `["BTCUSDT","OLDUSDT"]4h` {
		t.Errorf("%v, %v; asked %s", got, err, asked)
	}
	if _, err := b.Changes(context.Background(), "4h", make([]string, WindowBatch+1)); err == nil || n != 1 {
		t.Error("too many")
	}
	body = "<html>"
	if _, err := b.Changes(context.Background(), "4h", []string{"X"}); err == nil {
		t.Error("a page is no answer")
	}
	// One address, one rest: a refusal here is one of the charts, and the other way round.
	status, n = 418, 0
	if _, err := b.Changes(context.Background(), "4h", []string{"X"}); !errors.Is(err, ErrThrottled) {
		t.Errorf("%v", err)
	}
	if _, err := b.Tickers(context.Background()); !errors.Is(err, ErrThrottled) || n != 1 {
		t.Errorf("%v after %d requests", err, n)
	}
	b.HTTP = &http.Client{}
	_, _ = b.Tickers(context.Background())
	if _, err := b.Changes(context.Background(), "4h", []string{"X"}); !errors.Is(err, ErrThrottled) || n != 2 {
		t.Errorf("%v after %d requests", err, n)
	}
}

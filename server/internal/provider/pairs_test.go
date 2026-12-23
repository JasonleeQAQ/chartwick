package provider

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
)

type answer map[string]string

func (a answer) RoundTrip(r *http.Request) (*http.Response, error) {
	return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(a[r.URL.Host])), Request: r}, nil
}

func TestPairsSayOnlyWhatIsOfTheDay(t *testing.T) {
	p := NewUpstreamWithClient("", &http.Client{Transport: answer{
		"contract.mexc.com": `{"success":true,"code":0,"data":[{"symbol":"BTC_USDT","lastPrice":47052.3,"amount24":4366400672.68565,"lower24Price":44614.8,"high24Price":49579,"riseFallRate":0.033}]}`,
	}})
	got, err := p.Pairs(context.Background(), "MEXC", true)
	if err != nil || len(got) != 1 || got[0].Open != 0 || got[0].Last != 47052.3 || got[0].High != 49579 {
		t.Errorf("%+v %v", got, err)
	}
	if _, err := p.Pairs(context.Background(), "Hyperliquid", false); err == nil {
		t.Error("it has no pairs of coins here")
	}
}

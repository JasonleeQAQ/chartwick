package provider

import (
	"testing"
)

func TestParseYahooFulldaySpark(t *testing.T) {
	// Exact shape Yahoo returns for CME futures (NQ=F) off-session: close is null
	// while fulldayPrice and chartPreviousClose are populated.
	body := []byte(`{
		"NQ=F": {
			"timestamp": [],
			"close": null,
			"chartPreviousClose": 27668.0,
			"fulldayPrice": 28118.25
		},
		"SPY": {
			"timestamp": [1797604200],
			"close": [727.39],
			"chartPreviousClose": 716.803,
			"fulldayPrice": 727.39
		}
	}`)
	got, err := parseYahooFulldaySpark(body, map[string]string{
		"NQ=F": "CME:NQ",
		"SPY":  "US:SPY",
	})
	if err != nil {
		t.Fatalf("parseYahooFulldaySpark: %v", err)
	}
	byID := map[string]Ticker{}
	for _, tk := range got {
		byID[tk.Symbol] = tk
	}
	nq, ok := byID["CME:NQ"]
	if !ok {
		t.Fatalf("expected CME:NQ quote from fulldayPrice, got %+v", got)
	}
	if nq.Last != 28118.25 || nq.Open != 27668.0 {
		t.Fatalf("CME:NQ = %+v, want Last=28118.25 Open=27668.0", nq)
	}
	spy, ok := byID["US:SPY"]
	if !ok || spy.Last != 727.39 {
		t.Fatalf("US:SPY = %+v", spy)
	}
}

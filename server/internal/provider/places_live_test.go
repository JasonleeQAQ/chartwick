//go:build network

package provider

import (
	"context"
	"testing"

	"candle/market"
)

// Each exchange of coins gives its pairs when only it is searched.
// go test -tags network -run PlacesLive -v ./internal/provider
func TestPlacesLive(t *testing.T) {
	p := NewUpstream(t.TempDir())
	for _, ex := range market.Exchanges {
		got, err := p.Search(context.Background(), SearchQuery{Text: "sol", Exchange: ex.Name})
		if err != nil || len(got) == 0 {
			t.Errorf("%s: %d results, %v", ex.Name, len(got), err)
			continue
		}
		for _, r := range got {
			if r.Exchange != ex.Name {
				t.Errorf("%s: %+v", ex.Name, r)
			}
		}
		t.Log(ex.Name, len(got), got[0].Symbol, got[len(got)-1].Symbol)
	}
	got, _ := p.Search(context.Background(), SearchQuery{Text: "apple", Exchange: "Nasdaq"})
	t.Log("Nasdaq", got)
}

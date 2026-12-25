package hub

import (
	"slices"
	"testing"
)

// Prices are followed though no page asks for them, beside those the paper
// account needs, and no longer than they are to be.
func TestFollowedWithoutAPage(t *testing.T) {
	h := New(&repeating{}, nil, nil, Config{})
	defer h.Close()
	for _, x := range []struct {
		follow, pin, want []string
	}{
		{[]string{"CBOE:VIX", "TVC:SPX"}, nil, []string{"CBOE:VIX", "TVC:SPX"}},
		{[]string{"CBOE:VIX", "TVC:SPX"}, []string{"TVC:SPX", "US:AAPL"}, []string{"CBOE:VIX", "TVC:SPX", "US:AAPL"}},
		{nil, []string{"TVC:SPX", "US:AAPL"}, []string{"TVC:SPX", "US:AAPL"}},
		{nil, nil, nil},
	} {
		h.FollowQuotes(x.follow)
		h.PinQuotes(x.pin)
		h.mu.Lock()
		var got []string
		if f := h.quoteFeeds["yahoo"]; f != nil {
			got = f.symbols
		}
		h.mu.Unlock()
		if !slices.Equal(got, x.want) {
			t.Errorf("follow %v, pin %v: %v, want %v", x.follow, x.pin, got, x.want)
		}
	}
}

package market

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/url"
)

// WindowBatch is how many pairs one request of Changes may ask for, what
// Binance allows; it counts as 200 of the 6,000 a minute.
const WindowBatch = 100

// Changes are what the prices of up to WindowBatch pairs did in the window
// that ends now ("4h"), in percent. A pair Binance does not know fails them
// all; one that was not traded in the window is not in the answer.
func (b Binance) Changes(ctx context.Context, window string, pairs []string) (map[string]float64, error) {
	if len(pairs) > WindowBatch {
		return nil, fmt.Errorf("binance: %d pairs in one request", len(pairs))
	}
	list, _ := json.Marshal(pairs)
	q := url.Values{"windowSize": {window}, "type": {"MINI"}, "symbols": {string(list)}}
	body, err := get(ctx, b.HTTP, b.rest()+"/api/v3/ticker?"+q.Encode())
	if err != nil {
		return nil, fmt.Errorf("binance changes: %w", err)
	}
	var rows rowsOf[struct {
		Symbol string `json:"symbol"`
		Open   string `json:"openPrice"`
		Last   string `json:"lastPrice"`
		Count  int    `json:"count"`
	}]
	if err := json.Unmarshal(body, &rows); err != nil {
		return nil, fmt.Errorf("binance changes: %w", err)
	}
	out := map[string]float64{}
	for _, p := range rows {
		open, last := backupNum(p.Open), backupNum(p.Last)
		if pct := math.Round((last/open-1)*1e4) / 100; open > 0 && last > 0 && p.Count > 0 && !math.IsInf(pct, 0) {
			out[p.Symbol] = pct
		}
	}
	return out, nil
}

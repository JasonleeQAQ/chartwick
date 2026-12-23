package market

import (
	"context"
	"fmt"
	"strconv"
	"strings"
)

// ShareBatch is how many stocks one request of USShares may ask for.
const ShareBatch = 120

// USShares are how many shares each of up to ShareBatch US stocks has by
// Tencent's quotes: its market value over its price. A stock Tencent does not
// know is not in the answer. Of companies with several classes it at times
// counts only the listed one.
func (b Backup) USShares(ctx context.Context, ids []string) (map[string]float64, error) {
	if len(ids) > ShareBatch {
		return nil, fmt.Errorf("tencent: %d stocks in one request", len(ids))
	}
	by := map[string]string{}
	var codes []string
	for _, id := range ids {
		if code, ok := strings.CutPrefix(id, "US:"); ok && IsUSStock(id) {
			code = "us" + strings.ReplaceAll(code, "-", ".")
			by[code] = id
			codes = append(codes, code)
		}
	}
	if len(codes) == 0 {
		return nil, nil
	}
	body, err := b.getAs(ctx, tencentPrices+"/q="+strings.Join(codes, ","), "", "chartwick/1.0")
	if err != nil {
		return nil, fmt.Errorf("tencent shares: %w", err)
	}
	out := map[string]float64{}
	lines := 0
	for ln := range strings.Lines(gbkText(body)) {
		name, rest, ok := strings.Cut(strings.TrimSpace(ln), `="`)
		if !ok || !strings.HasPrefix(name, "v_") {
			continue
		}
		lines++
		id, f := by[strings.TrimPrefix(name, "v_")], strings.SplitN(rest, "~", 47)
		if id == "" || len(f) < 46 || f[35] != "USD" {
			continue
		}
		price, err1 := strconv.ParseFloat(f[3], 64)
		worth, err2 := strconv.ParseFloat(f[45], 64) // in 100 million dollars
		if n := worth * 1e8 / price; err1 == nil && err2 == nil && n > 0 && n < 1e13 {
			out[id] = n
		}
	}
	if lines == 0 {
		return nil, ErrNoStocks
	}
	return out, nil
}

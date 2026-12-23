//go:build network

package company

import (
	"context"
	"testing"
	"time"
)

// go test -tags network -run Live -v ./internal/company
func TestLive(t *testing.T) {
	w := NewWeb()
	ctx := context.Background()
	show := func(v *float64) float64 {
		if v == nil {
			return -1
		}
		return *v
	}
	for _, code := range []string{"AAPL", "TSM", "JPM", "GOOG", "BRK-B", "NVDA", "COST", "UNH", "CAR", "BABA", "SPY"} {
		p, err := w.Profile(ctx, code)
		t.Logf("%s: %q %q %q %q staff %d since %s web %s receipt %v %v err %v\n   %s | %.90s", code, p.Name, p.ShortZh, p.Industry, p.IndustryZh, p.Employees, p.Founded, p.Website, p.Receipt, p.Sources, err, p.AboutURL, p.About)
		at := time.Now()
		f, err := w.Financials(ctx, code)
		t.Logf("  %s %s filed %s in %v err %v eps12 %+v", f.Name, f.Currency, f.Filed, time.Since(at).Round(time.Millisecond), err, f.EPS12)
		for _, x := range f.Years[max(0, len(f.Years)-3):] {
			t.Logf("   year %s rev %.0f op %.0f inc %.0f eps %.2f cash %.0f assets %.0f debts %.0f equity %.0f", x.End, show(x.Revenue), show(x.Operating), show(x.Income), show(x.EPS), show(x.Cash), show(x.Assets), show(x.Debts), show(x.Equity))
		}
		for _, x := range f.Quarters[max(0, len(f.Quarters)-5):] {
			t.Logf("   quarter %s rev %.0f op %.0f inc %.0f eps %.2f cash %.0f derived %v", x.End, show(x.Revenue), show(x.Operating), show(x.Income), show(x.EPS), show(x.Cash), x.Derived)
		}
	}
	coins, err := w.Coins(ctx)
	t.Logf("%d coins %+v err %v", len(coins), coins[0], err)
	for _, q := range []Query{{Words: `"Avis Budget Group" stock`, Code: "CAR"}, {Words: "苹果 股票", Zh: true, Code: "AAPL"}, {Words: "S&P 500"}} {
		list, err := w.News(ctx, q)
		t.Logf("%+v: %d err %v", q, len(list), err)
		for _, h := range list[:min(5, len(list))] {
			t.Logf("   %s %s [%s]", time.Unix(h.Time, 0).UTC().Format("01-02 15:04"), h.Title, h.Paper)
		}
	}
	w.host(w.Google).until = time.Now().Add(time.Hour)
	list, err := w.News(ctx, Query{Words: "x", Code: "AAPL"})
	t.Logf("yahoo: %d %+v err %v", len(list), list[:min(1, len(list))], err)
}

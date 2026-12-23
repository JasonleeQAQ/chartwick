//go:build network

package company

import (
	"context"
	"testing"
)

// go test -tags network -run ArticlesLive -v ./internal/company
func TestArticlesLive(t *testing.T) {
	w := NewWeb()
	for _, code := range []string{"JPM", "AAPL", "TSM", "BRK-B", "BABA", "KO", "XOM", "NFLX", "PFE", "CSCO"} {
		p, err := w.Profile(context.Background(), code)
		t.Logf("%s: %q %v err %v\n   %s | %.110s\n   %s %s | %.90s", code, p.Name, p.Sources, err, p.AboutURL, p.About, p.AboutZhBy, p.AboutZhURL, p.AboutZh)
	}
	// Chinese, whose text Eastmoney writes for all of the above
	for _, cik := range []int{19617, 1046179} {
		a := articleOf()[cik]
		text, address, err := w.article(context.Background(), w.WikipediaZh, a.zh, a.item, "&variant=zh-cn")
		t.Logf("%s %s %v | %.90s", a.zh, address, err, text)
	}
}

//go:build network

package markets

import (
	"context"
	"os"
	"testing"
	"time"
)

// TestLiveTable reads the whole table once, in about five minutes and sixty
// requests; CHARTWICK_MARKETS is where to keep it.
//
//	go test -tags network -run TestLiveTable -timeout 20m -v ./internal/markets
func TestLiveTable(t *testing.T) {
	dir := os.Getenv("CHARTWICK_MARKETS")
	if dir == "" {
		dir = t.TempDir()
	}
	s, err := Open(Config{Source: NewWeb(dir), Dir: dir, Watchlist: func() []string { return []string{"US:DIA", "US:MAIN"} }})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	began := time.Now()
	s.look()
	s.wg.Wait()
	if len(s.kept.Down) > 0 {
		t.Fatalf("a source failed: %v", s.kept.Down)
	}
	sector, pe, quoted, froms := 0, 0, 0, map[string]int{}
	for _, sym := range s.kept.Ranked {
		q, c := s.kept.Quotes[sym], classOf(sym)
		if c.Sector != "" {
			sector++
		}
		v, from := s.worth(q)
		froms[from]++
		if r := s.pe(q, c, v); r.PE > 0 && r.From != peQuoted {
			pe++
		} else if r.PE > 0 {
			quoted++
		}
	}
	last := s.kept.Quotes[s.kept.Ranked[len(s.kept.Ranked)-1]]
	t.Logf("%d listed, %d ranked in %s, the smallest %s %.2g; sector %d, P/E of filings %d, of the quote %d; %d companies filed",
		len(s.order), len(s.kept.Ranked), time.Since(began).Round(time.Second), last.Symbol, last.Cap, sector, pe, quoted, len(s.kept.Earned))
	for _, sym := range []string{"US:AAPL", "US:BRK-B", "US:XOM", "US:TSM", "US:JPM", "US:SPY", "US:DIA"} {
		f, ok := s.Facts(context.Background(), sym)
		t.Logf("%v %+v", ok, f)
	}
}

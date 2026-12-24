package news

import (
	"testing"

	"chartwick/internal/company"
)

func TestNoPapers(t *testing.T) {
	w := NewWeb(company.NewWeb())
	w.NoPapers = true
	for _, zh := range []bool{false, true} {
		for market := range searches {
			for _, o := range w.For(market, zh) {
				if o.Name != "Federal Reserve" && o.Name != "European Central Bank" {
					t.Errorf("%s: %s is asked", market, o.Name)
				}
			}
		}
	}
	if got := len(w.For("economy", false)); got != 2 {
		t.Errorf("%d offices, want 2", got)
	}
}

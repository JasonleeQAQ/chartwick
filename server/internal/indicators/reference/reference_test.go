package reference

import (
	"strings"
	"testing"
)

// Everything the engine knows is explained, in both languages.
func TestEverythingIsExplained(t *testing.T) {
	seen := map[string]bool{}
	for _, it := range Table().Items {
		seen[it.Name] = true
		if it.EN == "" || it.ZH == "" || it.Type == "" {
			t.Errorf("%s %s has no words", it.Kind, it.Name)
		}
	}
	for _, r := range rows(functionText + variableText) {
		if len(r) != 4 {
			t.Errorf("row %q has %d parts", r[0], len(r))
		}
		if !seen[r[0]] {
			t.Logf("%s is explained but not in the engine", r[0])
		}
	}
	for _, text := range []string{paramText, partText} {
		for _, r := range rows(text) {
			if len(r) != 3 {
				t.Errorf("row %q has %d parts", r[0], len(r))
			}
		}
	}
	if strings.Contains(functionText+variableText+familyText, "TradingView") {
		t.Error("another product is named")
	}
}

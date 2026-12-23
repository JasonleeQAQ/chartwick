package indicators

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// The page puts its texts' names together from the codes sent to it; one
// without a text would be shown as it is.
func TestEveryCodeHasAText(t *testing.T) {
	texts := ""
	pages, _ := filepath.Glob("../../../web/src/features/strategy/*messages.ts")
	for _, f := range pages {
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		texts += string(b)
	}
	code := ""
	files, _ := filepath.Glob("strategy*.go")
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		code += string(b)
	}
	for kind, c := range map[string]struct {
		in  string
		min int
	}{
		"note": {`(?:\bnote\(|\bCode: |\bcode :?= |\.Code = |\.Code, cfg\.Currency = )"([a-z_]+)"`, 13},
		"why":  {`(?:\bnone :?= |\bshort :?= |\bw\.put\([^\n]*, )"([a-z_]+)"`, 9},
		"job":  {`(?:\bcode: |job\.Error = )"([a-z_]+)"`, 4},
	} {
		seen := map[string]bool{}
		for _, m := range regexp.MustCompile(c.in).FindAllStringSubmatch(code, -1) {
			seen[m[1]] = true
			if strings.Count(texts, "'strategy."+kind+"."+m[1]+"':") != 2 {
				t.Errorf("strategy.%s.%s is not in both languages", kind, m[1])
			}
		}
		if len(seen) < c.min {
			t.Errorf("only %d codes of %s found: %v", len(seen), kind, seen)
		}
	}
}

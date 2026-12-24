package library

import (
	"encoding/json"
	"maps"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"

	"candle/pine"
)

// Numbers and intervals are the same in every language.
var plainRE = regexp.MustCompile(`^[\d.,]*[smhDWM]?$`)

// The settings of the library's indicators are read in Chinese too: what the page calls their inputs, groups, tips and
// choices is in a file of its own, by the English text, or by "id/text" where one script means something else by it.
// A new text needs its line there, one that is gone loses it.
func TestInputsHaveChineseNames(t *testing.T) {
	used := map[string]string{}
	for _, e := range All() {
		for _, in := range compile(t, e).Inputs {
			texts := append([]string{in.Title, in.Group, in.Tooltip}, in.Options...)
			if in.Kind == "source" {
				texts = append(texts, pine.Sources...)
			}
			if e.ID == "financials" || e.ID == "coin_figures" {
				texts = []string{in.Tooltip} // the rest is named with their figures: web/src/indicators/offers.ts
			}
			use(used, e.ID, slices.DeleteFunc(texts, plainRE.MatchString)...)
		}
	}
	inChinese(t, "library-zh.json", used)
}

// The same for what they draw and for the conditions they offer to alerts: page Style, data window, labels of the axis, alerts.
func TestPlotsHaveChineseNames(t *testing.T) {
	used := map[string]string{}
	for _, e := range All() {
		s := compile(t, e)
		for _, x := range s.Plots {
			use(used, e.ID, x.Title)
		}
		for _, x := range s.Shapes {
			use(used, e.ID, x.Title)
		}
		for _, x := range s.Hlines {
			use(used, e.ID, x.Title)
		}
		for _, x := range s.Fills {
			use(used, e.ID, x.Title)
		}
		for _, x := range s.Bgs {
			use(used, e.ID, x.Title)
		}
		for _, x := range s.Barcolors {
			use(used, e.ID, x.Title)
		}
		for _, x := range s.Alerts {
			use(used, e.ID, x.Title)
		}
	}
	inChinese(t, "plots-zh.json", used)
}

// use notes the script a text is of, by the text and once more by "id/text",
// for those with a name of their own.
func use(used map[string]string, id string, texts ...string) {
	for _, s := range texts {
		if s == "" {
			continue
		}
		if used[s] == "" {
			used[s] = id
		}
		used[id+"/"+s] = id
	}
}

// inChinese holds the texts against the names the page has.
func inChinese(t *testing.T, name string, used map[string]string) {
	t.Helper()
	file := "../../../../web/src/indicators/" + name
	raw, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	var page struct {
		Names map[string]string `json:"names"`
		Same  []string          `json:"same"` // written alike in Chinese: SMA, RSI …
	}
	if err := json.Unmarshal(raw, &page); err != nil {
		t.Fatal(err)
	}
	var missing []string
	for _, s := range slices.Sorted(maps.Keys(used)) {
		if strings.HasPrefix(s, used[s]+"/") {
			continue
		}
		if page.Names[s] == "" && !slices.Contains(page.Same, s) {
			missing = append(missing, used[s]+"\t"+s)
		}
	}
	if len(missing) > 0 {
		t.Errorf("%s: %d texts have no Chinese:\n%s", file, len(missing), strings.Join(missing, "\n"))
	}
	for _, s := range slices.Concat(slices.Sorted(maps.Keys(page.Names)), page.Same) {
		if used[s] == "" {
			t.Errorf("%s: no script of the library says %q any more", file, s)
		}
	}
	for s, zh := range page.Names {
		if slices.Contains(page.Same, s) || strings.Contains(strings.ToLower(zh), "tradingview") {
			t.Errorf("%s: %q is there twice or names a product", file, s)
		}
	}
}

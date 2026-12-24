package alerts

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
)

// What somebody has written at the levels of a Fibonacci drawing can be put into
// the message. The alert keeps the words, as it keeps the levels: a message is
// made without the document at hand.

// maxLevelText is the longest text of a level, as MAX_TEXT in web/src/drawing/tools/fib.ts.
const maxLevelText = 200

// A Words is a text at a level.
type Words struct {
	Level float64 `json:"v"`
	Text  string  `json:"text"`
}

// tidyWords is list as it is kept: one line each, none empty, so many at most.
func tidyWords(list []Words) (out []Words) {
	for _, w := range list {
		w.Text = strings.TrimSpace(cutRunes(oneLine(w.Text), maxLevelText))
		if w.Text != "" && finite(w.Level) && len(out) < maxLevels {
			out = append(out, w)
		}
	}
	return out
}

func cutRunes(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n])
	}
	return s
}

// wordsIn are the texts of the levels a Fibonacci drawing shows, by the levels in
// the style and the data of its document.
func wordsIn(style, data json.RawMessage) []Words {
	var of struct {
		Texts json.RawMessage `json:"texts"`
	}
	var texts map[string]any
	if json.Unmarshal(data, &of) != nil || json.Unmarshal(of.Texts, &texts) != nil || len(texts) == 0 {
		return nil
	}
	var out []Words
	eachLevel(style, func(i int, v float64) {
		if s, ok := texts[fmt.Sprint("l", i)].(string); ok {
			out = append(out, Words{v, s})
		}
	})
	return tidyWords(out)
}

// levelWords is what is written at the levels r has fired at, one after the other,
// and whether it is on levels at all.
func (r *runner) levelWords(parts []int) (words string, on bool) {
	var out []string
	add := func(d *Drawing, v float64) {
		for _, w := range d.Texts {
			if w.Level == v && !slices.Contains(out, w.Text) {
				out = append(out, w.Text)
			}
		}
	}
	for _, c := range r.conds {
		for _, s := range []*source{c.right, c.right2} {
			if s == nil || s.Drawing == nil || s.Drawing.Shape != ShapeLevels {
				continue
			}
			on = true
			if c.ratios == nil {
				add(s.Drawing, *s.Drawing.Level)
				continue
			}
			for _, k := range parts {
				add(s.Drawing, c.ratios[k])
			}
		}
	}
	return strings.Join(out, ", "), on
}

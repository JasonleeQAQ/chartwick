// Package news makes one list of what papers, central banks and companies'
// filings say: the title, whose it is, when, and where to read it. The text of
// an article is neither kept nor shown.
package news

import (
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Markets of the stories, in the order of the page.
var Markets = []string{"stocks", "crypto", "currencies", "commodities", "economy"}

// What a flow has in it.
const (
	OnlyNews    = "news"
	OnlyFilings = "filings"
	Both        = "both"
)

// Story is one of the list.
type Story struct {
	ID    string `json:"id"`
	Kind  string `json:"kind"` // news, filing
	Title string `json:"title"`
	URL   string `json:"url"`
	Paper string `json:"paper,omitempty"`
	Time  int64  `json:"time"` // Unix seconds
	// Source is where the title was got from: Google News, SEC …
	Source  string   `json:"source"`
	Lang    string   `json:"lang,omitempty"`
	Symbols []string `json:"symbols,omitempty"`
	Markets []string `json:"markets,omitempty"`
	// More are the other papers that have the same story, the first one first.
	More []Copy `json:"more,omitempty"`

	// Of a filing: its form, the numbers of what an 8-K tells, and the day it
	// is about. DayOnly is set when the time of day is not known.
	Form    string   `json:"form,omitempty"`
	Items   []string `json:"items,omitempty"`
	Of      string   `json:"of,omitempty"`
	DayOnly bool     `json:"dayOnly,omitempty"`
}

// Copy is the story in another paper.
type Copy struct {
	Title string `json:"title"`
	Paper string `json:"paper"`
	URL   string `json:"url"`
	Time  int64  `json:"time"`
}

// Flow is what a list of stories is of. A saved one is a document of the kind
// "newsflow", which the page writes: it has the same names.
type Flow struct {
	// Symbol and Watchlist exclude each other; without either it is of the
	// markets.
	Symbol    string   `json:"symbol,omitempty"`
	Watchlist string   `json:"watchlist,omitempty"`
	Markets   []string `json:"markets,omitempty"` // empty for all
	What      string   `json:"what,omitempty"`    // "" is news
	Langs     []string `json:"langs,omitempty"`   // empty for English
	Papers    []string `json:"papers,omitempty"`  // only these
	Without   []string `json:"without,omitempty"` // none of these
	Words     string   `json:"words,omitempty"`   // one of them must be in the title
	Not       string   `json:"not,omitempty"`     // none of them may be
}

// Limits of a flow.
const (
	MostPapers = 60
	mostPaper  = 80
	MostWords  = 300 // bytes
)

// ErrFlow is what Check gives.
var ErrFlow = errors.New("bad news flow")

// ChartSymbol stands for the symbol of the chart in a flow; only a page knows
// which that is.
const ChartSymbol = "chart"

var listID = regexp.MustCompile(`^[\w.:-]{1,80}$`)

// Check puts f in order; the symbol is the caller's to look at.
func (f *Flow) Check() error {
	if f.Symbol != "" && f.Watchlist != "" || len(f.Symbol) > 200 || f.Watchlist != "" && !listID.MatchString(f.Watchlist) {
		return ErrFlow
	}
	switch f.What {
	case "":
		f.What = OnlyNews
	case OnlyNews, OnlyFilings, Both:
	default:
		return ErrFlow
	}
	for _, m := range f.Markets {
		if !slices.Contains(Markets, m) {
			return ErrFlow
		}
	}
	if len(f.Langs) == 0 {
		f.Langs = []string{"en"}
	}
	for _, l := range f.Langs {
		if l != "en" && l != "zh" {
			return ErrFlow
		}
	}
	slices.Sort(f.Langs)
	f.Langs = slices.Compact(f.Langs)
	for _, list := range [][]string{f.Papers, f.Without} {
		if len(list) > MostPapers || slices.ContainsFunc(list, func(p string) bool { return p == "" || len(p) > 4*mostPaper }) {
			return ErrFlow
		}
	}
	if len(f.Words) > MostWords || len(f.Not) > MostWords {
		return ErrFlow
	}
	return nil
}

// ReadFlow takes the flow and its name out of a document.
func ReadFlow(data []byte) (name string, f Flow, err error) {
	var d struct {
		Name string `json:"name"`
		Flow *Flow  `json:"flow"`
	}
	if err := json.Unmarshal(data, &d); err != nil || d.Flow == nil {
		return "", Flow{}, ErrFlow
	}
	return d.Name, *d.Flow, d.Flow.Check()
}

// phrases are the parts of a list with commas.
func phrases(s string) []string {
	var out []string
	for _, p := range strings.FieldsFunc(strings.ToLower(s), func(r rune) bool { return r == ',' || r == '，' || r == '、' || r == ';' || r == '；' || r == '\n' }) {
		if p = strings.Join(strings.Fields(p), " "); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// latin is a letter or digit of a writing that has spaces between words.
func latin(r rune) bool {
	return (unicode.IsLetter(r) || unicode.IsDigit(r)) && !unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana, unicode.Hangul)
}

// has is whether phrase is in title, both in small letters, and not as a part
// of a word: "ai" is not in "said".
func has(title, phrase string) bool {
	for from := 0; ; {
		i := strings.Index(title[from:], phrase)
		if i < 0 {
			return false
		}
		i += from
		end := i + len(phrase)
		before, _ := utf8.DecodeLastRuneInString(title[:i])
		first, n := utf8.DecodeRuneInString(phrase)
		last, _ := utf8.DecodeLastRuneInString(phrase)
		after, _ := utf8.DecodeRuneInString(title[end:])
		if !(i > 0 && latin(before) && latin(first)) && !(end < len(title) && latin(after) && latin(last)) {
			return true
		}
		from = i + n
	}
}

// matcher is two lists of words, taken apart once for many titles.
type matcher struct{ want, not []string }

func titles(words, not string) matcher { return matcher{phrases(words), phrases(not)} }

// has is whether a title has one of the words, if there are any, and none of
// the others.
func (m matcher) has(title string) bool {
	if len(m.want)+len(m.not) == 0 {
		return true
	}
	title = strings.Join(strings.Fields(strings.ToLower(title)), " ")
	in := func(p string) bool { return has(title, p) }
	return (len(m.want) == 0 || slices.ContainsFunc(m.want, in)) && !slices.ContainsFunc(m.not, in)
}

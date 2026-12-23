package news

import (
	"cmp"
	"hash/fnv"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"chartwick/internal/happening"
)

const (
	apart        = 48 * 3600 // seconds between two that can be the same story
	fewest       = 5         // words a title must have to be compared by them
	alike        = 0.75      // part of the words two titles share, of all they have
	mostOne      = 30        // papers named for one story
	mostCompared = 40        // words of a title
)

// plain is a title without what papers write in different ways.
func plain(title string) string {
	return strings.Join(strings.FieldsFunc(strings.ToLower(title), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }), " ")
}

// words are the hashes of a title's words, sorted, each once; where a writing
// has no spaces, of every two signs beside each other.
func words(title string) []uint32 {
	var out []uint32
	add := func(s string) { out = append(out, hashOf(s)) }
	for _, w := range strings.Fields(plain(title)) {
		if len(out) >= mostCompared {
			break
		}
		r := []rune(w)
		if !slices.ContainsFunc(r, func(x rune) bool { return !latin(x) }) || len(r) < 3 {
			add(w)
			continue
		}
		for i := range min(len(r)-1, mostCompared) {
			add(string(r[i : i+2]))
		}
	}
	slices.Sort(out)
	return slices.Compact(out)
}

// first is the hash of what a title begins with, most often the one it is
// about: "Apple shares fall after…" is not "Nvidia shares fall after…".
func first(title string) uint32 {
	for _, w := range strings.Fields(plain(title)) {
		if w == "the" || w == "a" || w == "an" {
			continue
		}
		if r := []rune(w); len(r) >= 3 && slices.ContainsFunc(r, func(x rune) bool { return !latin(x) }) {
			w = string(r[:2])
		}
		return hashOf(w)
	}
	return 0
}

func hashOf(s string) uint32 {
	h := fnv.New32a()
	h.Write([]byte(s))
	return h.Sum32()
}

var digits = regexp.MustCompile(`\d+`)

// numbersIn are the numbers of a title: two that differ in them only, as in
// "falls 2%" and "falls 3%", are two stories.
func numbersIn(title string) string {
	list := digits.FindAllString(title, -1)
	slices.Sort(list)
	return strings.Join(list, " ")
}

// shared is how much of all the words of a and b both have, 0 to 1.
func shared(a, b []uint32) float64 {
	n := 0
	for i, j := 0, 0; i < len(a) && j < len(b); {
		switch {
		case a[i] == b[j]:
			n++
			i++
			j++
		case a[i] < b[j]:
			i++
		default:
			j++
		}
	}
	return float64(n) / float64(max(len(a)+len(b)-n, 1))
}

func idOf(parts ...string) string {
	h := fnv.New64a()
	for _, p := range parts {
		h.Write([]byte(p))
		h.Write([]byte{0})
	}
	return strconv.FormatUint(h.Sum64(), 36)
}

// union adds to a what it does not have of b, without writing to a.
func union(a, b []string) []string {
	out := a[:len(a):len(a)]
	for _, x := range b {
		if !slices.Contains(out, x) {
			out = append(out, x)
		}
	}
	return out
}

// repeats is whether s is a later one with a title its paper uses again and
// again.
func repeats(x *Story, s Story) bool {
	again := func(paper string, at int64) bool { return paper == s.Paper && s.Time-at >= happening.Again }
	return again(x.Paper, x.Time) || slices.ContainsFunc(x.More, func(c Copy) bool { return again(c.Paper, c.Time) })
}

// merge makes one of the stories that are the same: the paper that had it
// first keeps it and names the others. The newest come first.
func merge(list []Story) []Story {
	slices.SortStableFunc(list, func(a, b Story) int {
		return cmp.Or(cmp.Compare(a.Time, b.Time), cmp.Compare(a.Paper, b.Paper), cmp.Compare(a.ID, b.ID))
	})
	type group struct {
		at      int // in out
		numbers string
		words   []uint32
	}
	has := func(words []uint32, w uint32) bool { _, ok := slices.BinarySearch(words, w); return ok }
	out := make([]Story, 0, len(list))
	groups := map[uint32][]group{} // by the word they begin with
	byURL, byText := map[string]int{}, map[string]int{}
	for _, s := range list {
		if s.Kind == "filing" {
			if i, ok := byURL[s.URL]; ok {
				out[i].Symbols = union(out[i].Symbols, s.Symbols)
				continue
			}
			byURL[s.URL] = len(out)
			out = append(out, s)
			continue
		}
		text, found := plain(s.Title), -1
		w, numbers, start := words(s.Title), numbersIn(s.Title), first(s.Title)
		if i, ok := byURL[s.URL]; ok {
			found = i
		} else if i, ok := byText[s.Lang+text]; ok && s.Time-out[i].Time <= apart && len(w) >= fewest && !repeats(&out[i], s) {
			found = i
		} else if len(w) >= fewest {
			for _, begin := range w { // one that begins with none of them is about something else
				for _, g := range slices.Backward(groups[begin]) { // the latest first
					if g.at < found || s.Time-out[g.at].Time > apart {
						break
					}
					a, b := len(g.words), len(w)
					if out[g.at].Lang == s.Lang && a >= fewest && g.numbers == numbers && float64(min(a, b)) >= alike*float64(max(a, b)) && has(g.words, start) && shared(g.words, w) >= alike && !repeats(&out[g.at], s) {
						found = g.at
						break
					}
				}
			}
		}
		if found < 0 {
			byURL[s.URL], byText[s.Lang+text] = len(out), len(out)
			groups[start] = append(groups[start], group{len(out), numbers, w})
			out = append(out, s)
			continue
		}
		byURL[s.URL] = found
		x := &out[found]
		x.Symbols, x.Markets = union(x.Symbols, s.Symbols), union(x.Markets, s.Markets)
		if s.URL != x.URL && s.Paper != x.Paper && len(x.More) < mostOne && !slices.ContainsFunc(x.More, func(c Copy) bool { return c.Paper == s.Paper }) {
			x.More = append(x.More, Copy{Title: s.Title, Paper: s.Paper, URL: s.URL, Time: s.Time})
		}
	}
	slices.SortStableFunc(out, func(a, b Story) int { return cmp.Compare(b.Time, a.Time) })
	return out
}

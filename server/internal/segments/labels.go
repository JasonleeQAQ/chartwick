package segments

import (
	"encoding/xml"
	"io"
	"regexp"
	"strings"
	"unicode"
)

// Members are those the facts are of.
func (s Sheet) Members() map[string]bool {
	out := map[string]bool{}
	for _, f := range s.Facts {
		for _, m := range f.On {
			out[m] = true
		}
	}
	return out
}

// Of the roles a label can have, the lower the better: a table is written with
// the short ones.
var roles = map[string]int{"terseLabel": 1, "label": 2, "verboseLabel": 3}

const mostLabels = 200_000 // with the arcs and locators, 9,421 at most

type label struct {
	text string
	rank int
}

// or is the better one of two.
func (l label) or(m label) label {
	if l.rank == 0 || m.rank != 0 && (m.rank < l.rank || m.rank == l.rank && m.text < l.text) {
		return m
	}
	return l
}

// ReadLabels finds the company's own words for the members in a label linkbase,
// or in a schema that has one within. There a locator stands for a member, and
// an arc leads from it to a label, all by names that may be there many times.
func ReadLabels(r io.Reader, members map[string]bool) (map[string]string, error) {
	in := newReader(r)
	type pair struct{ name, of string }
	var locators, arcs []pair
	labels := map[string]label{}
	for {
		tok, err := in.token()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		el, ok := tok.(xml.StartElement)
		if !ok {
			continue
		}
		if len(labels)+len(arcs)+len(locators) > mostLabels {
			return nil, errMany
		}
		if el.Name.Space != "http://www.xbrl.org/2003/linkbase" {
			continue
		}
		name := linked(el, "label")
		switch el.Name.Local {
		case "loc":
			if m := memberOf(linked(el, "href")); members[m] {
				locators = append(locators, pair{name, m})
			}
		case "labelArc":
			arcs = append(arcs, pair{linked(el, "from"), linked(el, "to")})
		case "label":
			role := linked(el, "role")
			rank := roles[role[strings.LastIndexByte(role, '/')+1:]]
			lang := attr(el, "lang")
			if rank == 0 || lang != "" && !strings.HasPrefix(lang, "en") {
				continue
			}
			text, err := labelText(in)
			if err != nil {
				return nil, err
			}
			if old, ok := labels[name]; text != "" && (!ok || rank < old.rank) {
				labels[name] = label{text, rank}
			}
		}
	}
	// First the best label of each locator's name, then that of each member: each
	// arc and each locator is looked at once, however many have the same name.
	at, best := map[string]label{}, map[string]label{}
	for _, a := range arcs {
		at[a.name] = at[a.name].or(labels[a.of])
	}
	for _, l := range locators {
		best[l.of] = best[l.of].or(at[l.name])
	}
	out := map[string]string{}
	for m, l := range best {
		if l.rank > 0 {
			out[m] = l.text
		}
	}
	return out, nil
}

func linked(el xml.StartElement, name string) string {
	for _, a := range el.Attr {
		if a.Name.Local == name && a.Name.Space == "http://www.w3.org/1999/xlink" {
			return a.Value
		}
	}
	return ""
}

// memberOf is the member that a locator points to: "x.xsd#us-gaap_NonUsMember".
func memberOf(href string) string {
	_, id, _ := strings.Cut(href, "#")
	_, member, _ := strings.Cut(id, "_")
	return member
}

func labelText(in *reader) (string, error) {
	var b strings.Builder
	for depth := 1; depth > 0; {
		tok, err := in.within()
		if err != nil {
			return "", err
		}
		switch el := tok.(type) {
		case xml.StartElement:
			depth++
		case xml.EndElement:
			depth--
		case xml.CharData:
			if b.Len() < 400 {
				b.Write(el[:min(len(el), 400)])
			}
		}
	}
	return plain(b.String()), nil
}

var (
	brackets = regexp.MustCompile(`\s*\[[A-Za-z ]+\]\s*$`)
	words    = regexp.MustCompile(`([a-z0-9])([A-Z])|([A-Z])([A-Z][a-z])`)
	ending   = regexp.MustCompile(`(Segments?)?(Member|Domain)?$`)
)

// plain is one line of at most 80 characters, without "[Member]".
func plain(s string) string {
	s = strings.Map(func(r rune) rune {
		switch {
		case unicode.Is(unicode.Cf, r) || r == unicode.ReplacementChar:
			return -1
		case unicode.IsControl(r):
			return ' '
		}
		return r
	}, s)
	s = brackets.ReplaceAllString(strings.Join(strings.Fields(s), " "), "")
	if r := []rune(s); len(r) > 80 {
		s = strings.TrimSpace(string(r[:79])) + "…"
	}
	return s
}

// spelled makes words of a member's name, for one without a label.
func spelled(member string) string {
	s := member
	if t := ending.ReplaceAllString(s, ""); t != "" {
		s = t
	}
	return plain(words.ReplaceAllString(words.ReplaceAllString(s, "$1$3 $2$4"), "$1$3 $2$4"))
}

// Package pine runs indicators written in a subset of TradingView's Pine
// Script (versions 4 to 6): the declarations, inputs, operators, if, for,
// while and switch, functions, types and methods of the script's own
// (udt.go), history references and most of the ta, math and color
// functions, and their plots, levels, fills, backgrounds, shapes and
// drawing objects. Tables are skipped with a warning.
//
// A script runs once on every bar, from the oldest on, as on TradingView:
// each variable, and each call of a ta function, keeps its values by bar,
// so that running the newest bar again, as it changes, gives what running
// every bar would.
package pine

import (
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"

	"candle/lang"
)

type tokKind uint8

const (
	tkIdent tokKind = iota // names, keywords and qualified names as ta.sma
	tkNum
	tkStr
	tkColor // #RRGGBB or #RRGGBBAA
	tkOp
)

type token struct {
	kind       tokKind
	text       string // an identifier's or operator's text, a string's value
	num        float64
	start, end int // byte offsets in the source
}

// A line is a logical line: its indentation level and its tokens, physical
// lines continued onto it joined.
type line struct {
	level int
	toks  []token
	bad   bool // did not read: its error is given apart
}

// Error is a problem with a script, at bytes Start to End of its source.
type Error struct {
	Start, End int
	Msg        string
	Zh         string // Msg in Chinese, whichever language is shown
	// File is the library the error is in, as "user/name/1"; "" for the
	// script itself. Start and End are in its source.
	File string
	// Line and Col are where it starts, from 1, Col counted in characters;
	// EndLine and EndCol where it ends.
	Line, Col, EndLine, EndCol int
	// Others are the further errors found in the same pass, by position.
	Others []*Error
}

func (e *Error) Error() string { return e.Msg }

// errAt is the problem format says, written in Chinese, in the language
// OpenBar shows.
func errAt(t token, format string, args ...any) *Error {
	return saidAt(t.start, t.end, lang.W(format, args...))
}

func saidAt(start, end int, w lang.Words) *Error {
	return &Error{Start: start, End: end, Msg: w.Shown, Zh: w.Zh}
}

// Line is the line, from 1, that byte offset off of src is on.
func Line(src string, off int) int {
	off = min(max(off, 0), len(src))
	return strings.Count(src[:off], "\n") + 1
}

var ops3 = []string{"..."}
var ops2 = []string{":=", "+=", "-=", "*=", "/=", "%=", "==", "!=", "<=", ">=", "=>"}

const ops1 = "+-*/%<>=?:,()[].!"

// lines splits src into logical lines. A physical line goes on the one
// before it while brackets are open, when that ends with a comma, or with an
// operator and this one is indented further, or when it is indented by a number of spaces that is not a whole
// number of levels (four spaces, or a tab). Lines that do not read are left
// out, marked bad, and what is wrong with them given back. base is added to
// every position, telling the sources of several modules apart.
func lines(src string, base int) ([]line, []*Error) {
	alone := map[int]bool{} // physical lines whose bracket is never closed, taken as not open
	for {
		out, errs, openAt := splitLines(src, base, alone)
		if openAt < 0 || len(alone) > maxErrors {
			return out, errs
		}
		alone[openAt] = true
	}
}

// splitLines does lines' work; openAt is the start of the physical line that
// opens a bracket the source never closes, -1 without one. The lines in
// alone, by their start, open none.
func splitLines(src string, base int, alone map[int]bool) (out []line, errs []*Error, openAt int) {
	depth := 0
	openAt = -1
	joined := false // the last line in out takes what follows
	for off := 0; off < len(src); {
		start := off
		indent, i := 0, off
		for ; i < len(src); i++ {
			if src[i] == ' ' {
				indent++
			} else if src[i] == '\t' {
				indent += 4
			} else {
				break
			}
		}
		toks, next, err := tokenize(src, i, base)
		off = next
		if err != nil {
			errs = append(errs, err)
			if depth == 0 {
				out = append(out, line{level: indent / 4, bad: true})
				joined = false
			}
			continue
		}
		if len(toks) == 0 {
			continue
		}
		n := len(out)
		if n > 0 && !joined && indent%4 != 0 { // goes on a line that did not read
			continue
		}
		if n > 0 && joined && (depth > 0 || indent%4 != 0 || continues(out[n-1].toks, indent/4 > out[n-1].level)) {
			out[n-1].toks = append(out[n-1].toks, toks...)
		} else {
			out = append(out, line{level: indent / 4, toks: toks})
			joined = true
		}
		before := depth
		for _, t := range toks {
			if t.kind == tkOp {
				switch t.text {
				case "(", "[":
					depth++
				case ")", "]":
					depth = max(depth-1, 0)
				}
			}
		}
		if before == 0 && depth > 0 {
			openAt = start
			if alone[start] {
				depth = 0
			}
		}
		if depth == 0 {
			openAt = -1
		}
	}
	return out, errs, openAt
}

// maxErrors is how many problems of a script one pass gives.
const maxErrors = 20

// continues reports whether a line ending with toks goes on on the next, which
// is indented further or not.
func continues(toks []token, further bool) bool {
	t := toks[len(toks)-1]
	if t.kind == tkOp && t.text == "," {
		return true
	}
	if t.kind == tkIdent {
		return further && (t.text == "and" || t.text == "or" || t.text == "not")
	}
	if t.kind != tkOp || !further {
		return false
	}
	switch t.text {
	case "+", "-", "*", "/", "%", "?", ":", "==", "!=", "<", ">", "<=", ">=", "(", "[", "=", ":=", "+=", "-=", "*=", "/=", "%=":
		return true
	}
	return false
}

// tokenize splits the physical line of s starting at i into tokens, up to
// a comment, and gives where the next line starts: a string in three quotes
// may take several.
func tokenize(s string, i, base int) ([]token, int, *Error) {
	var toks []token
	for i < len(s) {
		c := s[i]
		switch {
		case c == '\n':
			return toks, i + 1, nil
		case c == ' ' || c == '\t' || c == '\r':
			i++
		case c == 0xc2 && i+1 < len(s) && s[i+1] == 0xa0: // a no-break space, pasted from a page
			i += 2
		case strings.HasPrefix(s[i:], "\ufeff"):
			i += len("\ufeff")
		case strings.HasPrefix(s[i:], "//"):
			return toks, nextLine(s, i), nil
		case c == '"' || c == '\'':
			text, end, ok := scanString(s, i)
			if !ok {
				stop := lineEnd(s, i)
				return nil, nextLine(s, i), saidAt(base+i, base+stop, lang.W("字符串没有结束的引号"))
			}
			toks = append(toks, token{kind: tkStr, text: text, start: base + i, end: base + end})
			i = end
		case c == '#':
			j := i + 1
			for j < len(s) && isHex(s[j]) {
				j++
			}
			if n := j - i - 1; n != 6 && n != 8 {
				return nil, nextLine(s, j), saidAt(base+i, base+j, lang.W("颜色要写成 #RRGGBB 或 #RRGGBBAA"))
			}
			toks = append(toks, token{kind: tkColor, text: s[i:j], start: base + i, end: base + j})
			i = j
		case c >= '0' && c <= '9' || c == '.' && i+1 < len(s) && s[i+1] >= '0' && s[i+1] <= '9':
			j := i
			for j < len(s) && (s[j] >= '0' && s[j] <= '9' || s[j] == '.') {
				j++
			}
			if j < len(s) && (s[j] == 'e' || s[j] == 'E') {
				k := j + 1
				if k < len(s) && (s[k] == '+' || s[k] == '-') {
					k++
				}
				if k < len(s) && s[k] >= '0' && s[k] <= '9' {
					j = k
					for j < len(s) && s[j] >= '0' && s[j] <= '9' {
						j++
					}
				}
			}
			var v float64
			if _, err := fmt.Sscan(s[i:j], &v); err != nil {
				return nil, nextLine(s, j), saidAt(base+i, base+j, lang.W("看不懂的数字 %s", s[i:j]))
			}
			toks = append(toks, token{kind: tkNum, num: v, text: s[i:j], start: base + i, end: base + j})
			i = j
		case isIdentStart(s[i:]):
			j := i
			for j < len(s) {
				r, n := utf8.DecodeRuneInString(s[j:])
				if r == '_' || unicode.IsLetter(r) || unicode.IsDigit(r) {
					j += n
					continue
				}
				// A dot followed by a name goes on the name: ta.sma, color.red.
				if r == '.' && j+1 < len(s) && isIdentStart(s[j+1:]) {
					j++
					continue
				}
				break
			}
			toks = append(toks, token{kind: tkIdent, text: s[i:j], start: base + i, end: base + j})
			i = j
		default:
			op := ""
			for _, o := range ops3 {
				if strings.HasPrefix(s[i:], o) {
					op = o
				}
			}
			if op == "" {
				for _, o := range ops2 {
					if strings.HasPrefix(s[i:], o) {
						op = o
						break
					}
				}
			}
			if op == "" && strings.IndexByte(ops1, c) >= 0 {
				op = s[i : i+1]
			}
			if op == "" {
				r, n := utf8.DecodeRuneInString(s[i:])
				return nil, nextLine(s, i), saidAt(base+i, base+i+n, strange(r))
			}
			toks = append(toks, token{kind: tkOp, text: op, start: base + i, end: base + i + len(op)})
			i += len(op)
		}
	}
	return toks, i, nil
}

// strange is what is wrong with r, a character of no token.
func strange(r rune) lang.Words {
	switch r {
	case '{', '}':
		return lang.W("Pine 不用 { }：代码块靠每行开头的四个空格")
	case '&':
		return lang.W("“并且”要写成 and，不是 &&")
	case '|':
		return lang.W("“或者”要写成 or，不是 ||")
	case ';':
		return lang.W("行末不用分号；一行写几句时用逗号隔开")
	case '“', '”', '‘', '’':
		return lang.W("%s 是排版用的引号，代码里要用 \" 或 '", string(r))
	}
	if r >= 0xff01 && r <= 0xff5e || r == '。' || r == '、' {
		return lang.W("%s 是全角符号，要换成半角的", string(r))
	}
	return lang.W("看不懂的符号 %q", r)
}

// lineEnd is where the physical line that i is on ends, before its newline.
func lineEnd(s string, i int) int {
	if n := strings.IndexByte(s[i:], '\n'); n >= 0 {
		return i + n
	}
	return len(s)
}

func nextLine(s string, i int) int { return min(lineEnd(s, i)+1, len(s)) }

// scanString reads the string starting at i of s, in one quote or, over any
// number of lines, in three, and gives its value and where it ends.
func scanString(s string, i int) (text string, end int, ok bool) {
	q := s[i]
	triple := i+2 < len(s) && s[i+1] == q && s[i+2] == q
	j := i + 1
	if triple {
		j = i + 3
	}
	var b strings.Builder
	for ; j < len(s); j++ {
		c := s[j]
		switch {
		case c == q && !triple:
			return b.String(), j + 1, true
		case c == q && j+2 < len(s) && s[j+1] == q && s[j+2] == q:
			for j+3 < len(s) && s[j+3] == q { // """a"""" ends with the last three
				b.WriteByte(q)
				j++
			}
			return b.String(), j + 3, true
		case c == '\n' && !triple:
			// A string wrapped as code is, its next line indented by no whole
			// number of levels, goes on after one space.
			k := j + 1
			for k < len(s) && s[k] == ' ' {
				k++
			}
			if (k-j-1)%4 == 0 || strings.IndexByte(s[k:], q) < 0 {
				return "", 0, false
			}
			b.WriteByte(' ')
			j = k - 1
		case c == '\r':
		case c == '\\' && j+1 < len(s) && s[j+1] != '\n':
			j++
			switch s[j] {
			case 'n':
				b.WriteByte('\n')
			case 't':
				b.WriteByte('\t')
			default:
				b.WriteByte(s[j])
			}
		default:
			b.WriteByte(c)
		}
	}
	return "", 0, false
}

func isHex(c byte) bool { return c >= '0' && c <= '9' || c >= 'a' && c <= 'f' || c >= 'A' && c <= 'F' }

func isIdentStart(s string) bool {
	r, _ := utf8.DecodeRuneInString(s)
	return r == '_' || unicode.IsLetter(r)
}

package pine

import (
	"fmt"
	"math"
	"regexp"
	"regexp/syntax"
	"strconv"
	"strings"
	"unicode/utf8"

	"candle/lang"
)

// Text. A variable of text holds it as it is, in a slot of its own; where
// only numbers go, in arrays, maps, matrices, tuples and the history of a
// variable, the text stands as the number box gives it, the same number for
// the same text.

// naStr is text that is na.
const naStr = "\x00na"

// maxText is Pine's limit on a string's length.
const maxText = 40_960

// texts are the texts a machine has given numbers, from 1.
type texts struct {
	ids  map[string]float64
	list []string
	said int64 // the bytes of them all
}

// box is the number standing for s.
func (m *Machine) box(s string) float64 {
	if s == naStr {
		return nan
	}
	if id, ok := m.texts.ids[s]; ok {
		return id
	}
	if m.texts.ids == nil {
		m.texts.ids = map[string]float64{}
	}
	m.chargeArray(1 + len(s)/8)
	m.texts.list = append(m.texts.list, s)
	m.texts.said += int64(len(s))
	id := float64(len(m.texts.list))
	m.texts.ids[s] = id
	return id
}

// unbox is the text v stands for.
func (m *Machine) unbox(v float64) string {
	if i := int(v) - 1; !math.IsNaN(v) && i >= 0 && i < len(m.texts.list) {
		return m.texts.list[i]
	}
	return naStr
}

// keep forgets the texts past the first n.
func (t *texts) keep(n int) {
	for _, s := range t.list[n:] {
		t.said -= int64(len(s))
		delete(t.ids, s)
	}
	clear(t.list[n:])
	t.list = t.list[:n]
}

// boxed is v, text, as the number standing for it; other values as they are.
func boxed(v cx) cx {
	if v.k != kStr {
		return v
	}
	s := v.s
	out := numX(func(m *Machine) float64 { return m.box(s(m)) })
	out.num, out.tok, out.simple = "string", v.tok, v.simple
	return out
}

// unboxed is a number standing for text as that text; other values as they
// are.
func unboxed(v cx) cx {
	if v.k != kFloat || v.num != "string" {
		return v
	}
	f := v.f
	return cx{k: kStr, tok: v.tok, simple: v.simple, s: func(m *Machine) string { return m.unbox(f(m)) }}
}

var naStrX = strX(naStr)

// shown is s as it is drawn or written: na is nothing.
func shown(s string) string {
	if s == naStr {
		return ""
	}
	return s
}

// text is what v, text, shows.
func (v cx) text() func(m *Machine) string {
	s := v.s
	if v.konst {
		k := shown(v.ks)
		return func(*Machine) string { return k }
	}
	return func(m *Machine) string { return shown(s(m)) }
}

// checked is s, unless it is longer than text can be.
func (m *Machine) checked(s string) string {
	if len(s) > maxText && utf8.RuneCountInString(s) > maxText {
		m.runErr("文字最长 %d 个字符", maxText)
	}
	return s
}

// concat is a and b joined, na counting as nothing.
func (m *Machine) concat(a, b string) string {
	a, b = shown(a), shown(b)
	if m == nil || len(a)+len(b) <= maxText {
		return a + b
	}
	return m.checked(a + b)
}

// joined is the texts given one after the other, na counting as nothing.
func joined(texts []func(m *Machine) string) func(m *Machine) string {
	return func(m *Machine) string {
		var room [8]string
		all, n := room[:0], 0
		for _, text := range texts {
			s := shown(text(m))
			if s == "" {
				continue
			}
			if all, n = append(all, s), n+len(s); n > maxText && m != nil {
				all = append(all[:0], m.checked(strings.Join(all, "")))
			}
		}
		return strings.Join(all, "")
	}
}

// writer is how v is written by str.tostring, str.format and log: format is
// for its numbers.
func (c *compiler) writer(v cx) func(m *Machine, format func(float64) string) string {
	return c.writerOf(v, nil)
}

// writerOf is writer with element, when given, for the numbers in an array.
func (c *compiler) writerOf(v cx, element func(float64) string) func(m *Machine, format func(float64) string) string {
	switch {
	case v.k == kStr:
		return func(m *Machine, _ func(float64) string) string {
			if s := v.s(m); s != naStr {
				return s
			}
			return "NaN"
		}
	case v.k != kFloat:
		return func(*Machine, func(float64) string) string { return "" }
	case v.held() && (v.arr || v.mat):
		one := c.elemWriter(v.elem)
		return func(m *Machine, format func(float64) string) string {
			h := v.f(m)
			if math.IsNaN(h) {
				return "NaN"
			}
			vals, cols := []float64(nil), 0
			if v.arr {
				vals = m.array(h)
				cols = len(vals)
			} else {
				x := m.matrix(h)
				vals, cols = x.v, x.cols
			}
			m.steps += int64(len(vals))
			if element != nil {
				format = element
			}
			var b strings.Builder
			if len(vals) == 0 {
				return "[]"
			}
			for i, e := range vals {
				switch {
				case i == 0:
					b.WriteByte('[')
				case i%cols == 0:
					b.WriteString("]\n[")
				default:
					b.WriteString(", ")
				}
				b.WriteString(one(m, e, format))
				if b.Len() > 4*maxText {
					break
				}
			}
			b.WriteByte(']')
			return m.checked(b.String())
		}
	}
	one := c.elemWriter(typeOf(v))
	return func(m *Machine, format func(float64) string) string { return one(m, v.f(m), format) }
}

func (c *compiler) elemWriter(typ string) func(m *Machine, v float64, format func(float64) string) string {
	switch {
	case typ == "string":
		return func(m *Machine, v float64, _ func(float64) string) string {
			if s := m.unbox(v); s != naStr {
				return s
			}
			return "NaN"
		}
	case typ == "bool":
		return func(_ *Machine, v float64, _ func(float64) string) string {
			if math.IsNaN(v) {
				return "NaN"
			}
			return strconv.FormatBool(v != 0)
		}
	case strings.HasPrefix(typ, enumTag):
		e := c.enums[typ]
		return func(_ *Machine, v float64, _ func(float64) string) string {
			if s := e.title(v); s != naStr {
				return s
			}
			return "NaN"
		}
	}
	return func(_ *Machine, v float64, format func(float64) string) string { return format(v) }
}

// textFn is a function of text alone: the parameters in params, "?" after
// the names of those that can be left out. A short piece of a long text is
// copied: else the whole of it stays with the piece, and nothing counts it.
func textFn(params []string, typ string, f func(m *Machine, s []string, v []float64) (string, float64)) *bfn {
	names, optional, isNum := make([]string, len(params)), make([]bool, len(params)), make([]bool, len(params))
	for i, p := range params {
		p, optional[i] = strings.CutSuffix(p, "?")
		names[i], isNum[i] = strings.CutPrefix(p, "#")
	}
	return &bfn{params: names, pure: true, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
		for i, v := range a {
			switch {
			case !given(v) && !optional[i]:
				return cx{}, errAt(x.t, "%s 少了参数 %s", x.fn, names[i])
			case !given(v):
			case isNum[i] && v.k != kFloat:
				return cx{}, errAt(v.tok, "%s 的参数 %s 要是数值", x.fn, names[i])
			case !isNum[i] && isNaX(v):
				a[i] = naStrX
			case !isNum[i] && v.k != kStr:
				return cx{}, errAt(v.tok, "%s 的参数 %s 要是文字", x.fn, names[i])
			}
		}
		read := func(m *Machine) (string, float64) {
			var sb [4]string
			var vb [4]float64
			s, v := sb[:0], vb[:0]
			for i, e := range a {
				if isNum[i] {
					if given(e) {
						v = append(v, e.f(m))
					} else {
						v = append(v, nan)
					}
				} else if given(e) {
					s = append(s, e.s(m))
				} else {
					s = append(s, "")
				}
			}
			m.readText(s...)
			text, n := f(m, s, v)
			for _, of := range s {
				if len(of) > 2*len(text) {
					return strings.Clone(text), n
				}
			}
			return text, n
		}
		if typ == "string" {
			return cx{k: kStr, s: func(m *Machine) string { s, _ := read(m); return s }}, nil
		}
		out := numX(func(m *Machine) float64 { _, v := read(m); return v })
		if out.num = typ; strings.HasPrefix(typ, "array") {
			out.ref = ref{arr: true, elem: "string"}
			c.s.arrays = true
		}
		return out, nil
	}}
}

// pattern is expr, a regular expression in Java's syntax, compiled. Look
// around and references back have no counterpart here.
func (m *Machine) pattern(expr string) pattern {
	if re, ok := m.regexps[expr]; ok {
		return re
	}
	src := possessiveRE.ReplaceAllString(strings.ReplaceAll(strings.ReplaceAll(expr, `\Z`, `\z`), "(?U)", ""), "$1")
	p := pattern{size: maxPattern + 1}
	if len(src) <= maxPattern {
		tree, err := syntax.Parse(src, syntax.Perl)
		if err != nil {
			m.runErr("看不懂正则表达式 %s", expr)
		}
		p.size = patternSize(tree)
	}
	if p.size > maxPattern {
		m.runErr("正则表达式太长或重复太多次")
	}
	var err error
	if p.re, err = regexp.Compile(src); err != nil {
		m.runErr("看不懂正则表达式 %s", expr)
	}
	if m.regexps == nil || len(m.regexps) > 100 {
		m.regexps = map[string]pattern{}
	}
	m.regexps[expr] = p
	return p
}

// maxPattern bounds a regular expression with its repeats written out: both
// the memory it takes and the time for each character grow with that.
const maxPattern = 4000

type pattern struct {
	re   *regexp.Regexp
	size int
}

// patternSize is about how many instructions re compiles to, no more than
// just past maxPattern.
func patternSize(re *syntax.Regexp) int {
	n := 1
	switch re.Op {
	case syntax.OpLiteral, syntax.OpCharClass:
		n = max(len(re.Rune), 1)
	}
	for _, sub := range re.Sub {
		n = min(n+patternSize(sub), maxPattern+1)
	}
	if re.Op == syntax.OpRepeat {
		n *= max(re.Min, re.Max, 1)
	}
	return min(n, maxPattern+1)
}

// find is what of s matches first.
func (m *Machine) find(s, expr string) string {
	p := m.pattern(expr)
	work := len(s) * p.size
	if work > 50_000_000 { // more than a second, in which nothing can stop it
		m.runErr("正则表达式太长或重复太多次")
	}
	m.work(work / 4)
	return p.re.FindString(s)
}

// readText counts the reading of texts that are long.
func (m *Machine) readText(list ...string) {
	n := 0
	for _, s := range list {
		n += len(s)
	}
	if m != nil && n > 256 {
		m.work(n / 4)
	}
}

// possessiveRE is a quantifier that gives nothing back, as a++.
var possessiveRE = regexp.MustCompile(`([^\\+*?{(|][*+?}])\+`)

// runeAt is the byte in s where its rune k starts.
func runeAt(s string, k int) int {
	for i := range s {
		if k == 0 {
			return i
		}
		k--
	}
	return len(s)
}

func asciiCase(from, to byte) func(string) string {
	return func(s string) string {
		return strings.Map(func(r rune) rune {
			if r >= rune(from) && r < rune(from)+26 {
				return r - rune(from) + rune(to)
			}
			return r
		}, s)
	}
}

func onText(f func(string) string) *bfn {
	return textFn([]string{"source"}, "string", func(_ *Machine, s []string, _ []float64) (string, float64) {
		if s[0] == naStr {
			return naStr, 0
		}
		return f(s[0]), 0
	})
}

func testText(second string, f func(s, t string) bool) *bfn {
	return textFn([]string{"source", second}, "bool", func(_ *Machine, s []string, _ []float64) (string, float64) {
		if s[0] == naStr {
			return "", 0
		}
		return "", boolF(f(s[0], shown(s[1])))
	})
}

func init() {
	builtinFuncs["str.length"] = textFn([]string{"string"}, "int", func(_ *Machine, s []string, _ []float64) (string, float64) {
		return "", float64(utf8.RuneCountInString(shown(s[0])))
	})
	builtinFuncs["str.contains"] = testText("str", strings.Contains)
	builtinFuncs["str.startswith"] = testText("str", strings.HasPrefix)
	builtinFuncs["str.endswith"] = testText("str", strings.HasSuffix)
	builtinFuncs["str.upper"] = onText(asciiCase('a', 'A'))
	builtinFuncs["str.lower"] = onText(asciiCase('A', 'a'))
	builtinFuncs["str.trim"] = onText(func(s string) string { return strings.Trim(s, " \n\t") })
	builtinFuncs["str.repeat"] = textFn([]string{"source", "#repeat", "separator?"}, "string", func(m *Machine, s []string, v []float64) (string, float64) {
		n := 0
		if !math.IsNaN(v[0]) {
			n = int(v[0])
		}
		if s[0] == naStr {
			return naStr, 0
		}
		sep := shown(s[1])
		if n <= 0 {
			return "", 0
		}
		if (len(s[0])+len(sep))*n > 4*maxText+len(sep) || n > maxText && len(s[0])+len(sep) > 0 {
			if m == nil {
				return naStr, 0
			}
			m.runErr("文字最长 %d 个字符", maxText)
		}
		return strings.Repeat(s[0]+sep, n-1) + s[0], 0
	})
	builtinFuncs["str.replace"] = textFn([]string{"source", "target", "replacement", "#occurrence?"}, "string", func(m *Machine, s []string, v []float64) (string, float64) {
		if s[0] == naStr {
			return naStr, 0
		}
		src, target, with := s[0], shown(s[1]), shown(s[2])
		k := int(nzOr(v[0], 0))
		if target == "" {
			if k < 0 {
				return src, 0
			}
			i := runeAt(src, k) // the end where there are fewer
			return src[:i] + with + src[i:], 0
		}
		for at := 0; ; k-- { // they may overlap: "aa" is twice in "aaa"
			i := strings.Index(src[at:], target)
			if i < 0 || k < 0 {
				return src, 0
			}
			if at += i; k == 0 {
				return src[:at] + with + src[at+len(target):], 0
			}
			at += runeAt(src[at:], 1)
		}
	})
	builtinFuncs["str.replace_all"] = textFn([]string{"source", "target", "replacement"}, "string", func(m *Machine, s []string, _ []float64) (string, float64) {
		if s[0] == naStr {
			return naStr, 0
		}
		src, target, with := s[0], shown(s[1]), shown(s[2])
		n := strings.Count(src, target)
		if grown := len(src) + n*(len(with)-len(target)); grown > 4*maxText && m != nil {
			m.runErr("文字最长 %d 个字符", maxText)
		} else if grown > 4*maxText {
			return naStr, 0
		}
		return strings.ReplaceAll(src, target, with), 0
	})
	builtinFuncs["str.pos"] = textFn([]string{"source", "str"}, "int", func(_ *Machine, s []string, _ []float64) (string, float64) {
		if s[0] == naStr {
			return "", nan
		}
		i := strings.Index(s[0], shown(s[1]))
		if i < 0 {
			return "", nan
		}
		return "", float64(utf8.RuneCountInString(s[0][:i]))
	})
	sub := textFn([]string{"source", "#begin_pos", "#end_pos?"}, "string", func(m *Machine, s []string, v []float64) (string, float64) {
		if s[0] == naStr {
			return naStr, 0
		}
		n := utf8.RuneCountInString(s[0])
		from, to := int(nzOr(v[0], 0)), n
		if !math.IsNaN(v[1]) {
			to = min(int(v[1]), n)
		}
		if from < 0 || from > n || to < from {
			m.runErr("str.substring 的位置 %d 到 %d 超出范围（文字有 %d 个字符）", from, to, n)
		}
		return s[0][runeAt(s[0], from):runeAt(s[0], to)], 0
	})
	sub.pure = false // out of range, it stops the script on a bar
	builtinFuncs["str.substring"] = sub
	match := textFn([]string{"source", "regex"}, "string", func(m *Machine, s []string, _ []float64) (string, float64) {
		return m.find(shown(s[0]), shown(s[1])), 0
	})
	match.pure = false
	builtinFuncs["str.match"] = match
	builtinFuncs["str.tonumber"] = textFn([]string{"string"}, "float", func(_ *Machine, s []string, _ []float64) (string, float64) {
		return "", numberOf(s[0])
	})
	split := textFn([]string{"string", "separator"}, "array", func(m *Machine, s []string, _ []float64) (string, float64) {
		if s[0] == naStr {
			return "", m.newArray(nil, false)
		}
		parts := strings.Split(s[0], shown(s[1]))
		if len(parts) == 0 {
			parts = []string{""}
		}
		v := make([]float64, len(parts))
		for i, p := range parts {
			if len(s[0]) > 2*len(p) {
				p = strings.Clone(p)
			}
			v[i] = m.box(p)
		}
		return "", m.newArray(v, false)
	})
	split.pure = false
	builtinFuncs["str.split"] = split

	builtinFuncs["str.tostring"] = &bfn{params: []string{"value", "format"}, pure: true, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
		v := a[0]
		if !given(v) {
			return cx{}, errAt(x.t, "%s 少了参数 %s", x.fn, "value")
		}
		if v.dict || v.obj != "" && !v.isEnum() || v.k != kStr && v.k != kFloat {
			return cx{}, errAt(v.tok, "%s 不能把 %s 转成文字", x.fn, refText(v.ref))
		}
		write := c.writer(v)
		if !given(a[1]) || a[1].k != kStr {
			return cx{k: kStr, s: func(m *Machine) string { return write(m, numText) }}, nil
		}
		format := a[1].text()
		return cx{k: kStr, s: func(m *Machine) string {
			f, tick := format(m), 0.01
			if m != nil {
				tick = m.tick()
			}
			return write(m, func(v float64) string { m.readText(f); return formatNumber(v, f, tick) })
		}}, nil
	}}
	builtinFuncs["str.format"] = &bfn{params: []string{"formatString", "arg…"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
		if !given(a[0]) || a[0].k != kStr {
			return cx{}, errAt(x.t, "str.format 的第一个参数要是文字")
		}
		return cx{k: kStr, s: c.formatter(a[0], a[1:])}, nil
	}}
	builtinFuncs["str.format_time"] = &bfn{params: []string{"time", "format", "timezone"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
		if err := need(x, a, []string{"time"}, "time"); err != nil {
			return cx{}, err
		}
		for i, v := range a[1:] {
			if given(v) && v.k != kStr {
				return cx{}, errAt(v.tok, "%s 的参数 %s 要是文字", x.fn, []string{"format", "timezone"}[i])
			}
		}
		zone := zoneArg(a[2])
		pattern := strX("yyyy-MM-dd'T'HH:mm:ssZ")
		if given(a[1]) {
			pattern = a[1]
		}
		p := pattern.text()
		return cx{k: kStr, s: func(m *Machine) string {
			return m.checked(m.timeText(nzOr(a[0].f(m), 0), p(m), zone(m)))
		}}, nil
	}}
}

// numberOf reads a number as str.tonumber does: digits, a sign and a point.
func numberOf(s string) float64 {
	t := strings.TrimLeft(s, "+-")
	if len(s)-len(t) > 1 || t == "" || strings.Trim(t, "0123456789.") != "" || strings.Count(t, ".") > 1 || t == "." {
		return nan
	}
	v, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return nan
	}
	return v
}

// formatter is what str.format and the log functions write: format with
// args put in for {0}, {1}…
func (c *compiler) formatter(format cx, args []cx) func(m *Machine) string {
	write := make([]func(m *Machine, format func(float64) string) string, 0, len(args))
	for _, a := range args {
		if given(a) {
			element := javaText
			if a.elem == "int" {
				element = numText
			}
			write = append(write, c.writerOf(a, element))
		}
	}
	text := format.text()
	return func(m *Machine) string {
		s, err := formatText(text(m), len(write), func(i int, kind, style string) string {
			return write[i](m, func(v float64) string { m.readText(style); return m.placeholderText(v, kind, style) })
		})
		if err != "" {
			panic(m.fault(lang.W(err)))
		}
		return m.checked(s)
	}
}

// formatText is format with {0}, {1}… put in for n arguments, as Java's
// MessageFormat has it: text between ' is as it is, two ' are one, and
// a placeholder of no argument stays. problem is what is wrong with format.
func formatText(format string, n int, arg func(i int, kind, style string) string) (out, problem string) {
	var b strings.Builder
	quoted := false
	for i := 0; i < len(format) && b.Len() <= 4*maxText; i++ { // past that it is too long in any case
		switch c := format[i]; {
		case c == '\'':
			if i+1 < len(format) && format[i+1] == '\'' {
				b.WriteByte('\'')
				i++
			} else {
				quoted = !quoted
			}
		case c == '{' && !quoted:
			end, depth, inner := -1, 0, false
			for j := i; j < len(format) && end < 0; j++ {
				switch {
				case format[j] == '\'':
					inner = !inner
				case inner:
				case format[j] == '{':
					depth++
				case format[j] == '}':
					if depth--; depth == 0 {
						end = j
					}
				}
			}
			if end < 0 {
				return "", "str.format 的 { 没有对应的 }"
			}
			parts := strings.SplitN(format[i+1:end], ",", 3)
			k, err := strconv.Atoi(strings.TrimSpace(parts[0]))
			if err != nil || k < 0 {
				b.WriteString(format[i : end+1])
			} else if k >= n {
				fmt.Fprintf(&b, "{%d}", k)
			} else {
				kind, style := "", ""
				if len(parts) > 1 {
					kind = strings.TrimSpace(parts[1])
				}
				if len(parts) > 2 {
					style = parts[2]
				}
				b.WriteString(arg(k, kind, style))
			}
			i = end
		default:
			b.WriteByte(c)
		}
	}
	return b.String(), ""
}

// placeholderText is the number v as {0,kind,style} has it.
func (m *Machine) placeholderText(v float64, kind, style string) string {
	switch kind {
	case "date", "time":
		if math.IsNaN(v) {
			return "NaN"
		}
		if style == "" {
			style = map[string]string{"date": "yyyy-MM-dd", "time": "HH:mm:ss"}[kind]
		}
		return m.timeText(v, style, utcZone)
	}
	if named, ok := numberStyles[strings.ToLower(strings.TrimSpace(style))]; ok {
		style = named
	}
	return patternText(v, style, true)
}

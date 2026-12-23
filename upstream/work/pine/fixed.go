package pine

import (
	"math"
	"slices"
	"strings"
	"unicode/utf8"
)

// fixedArgs reads the arguments that say what a script is and how it is
// drawn. Those are the same on every bar and with every setting, but for the
// few an input may choose (chosen); err is the first that is not, or that
// says nothing there is.
type fixedArgs struct {
	x   *callX
	err error
	// atStart are what a run looks up in its inputs on its first bar.
	atStart []func(m *Machine)
}

func (f *fixedArgs) wrong(e error) {
	if f.err == nil {
		f.err = e
	}
}

// absent is whether a says nothing: na is as good as not given.
func absent(a cx) bool { return !given(a) || isNaX(a) }

func (f *fixedArgs) text(param string, a cx, def string) string {
	switch {
	case absent(a):
		return def
	case a.k != kStr:
		f.wrong(errAt(a.tok, "%s 的参数 %s 要是文字", f.x.fn, param))
	case !a.konst:
		f.wrong(errAt(a.tok, "%s 的参数 %s 要是固定的文字，不能随 K 线或设置变", f.x.fn, param))
	default:
		return shown(a.ks)
	}
	return def
}

// word is text that is one of words.
func (f *fixedArgs) word(param string, a cx, def string, words ...string) string {
	w := f.text(param, a, def)
	if w != def && !slices.Contains(words, w) {
		f.wrong(errAt(a.tok, "%s 的参数 %s 不能是 \"%s\"，可以是 %s", f.x.fn, param, w, strings.Join(words, ", ")))
		return def
	}
	return w
}

func (f *fixedArgs) num(param string, a cx, def float64) float64 {
	switch {
	case absent(a):
		return def
	case a.k != kFloat || a.held():
		f.wrong(errAt(a.tok, "%s 的参数 %s 要是数值", f.x.fn, param))
	case !a.konst:
		f.wrong(errAt(a.tok, "%s 的参数 %s 要是固定的数，不能随 K 线或设置变", f.x.fn, param))
	case math.IsInf(a.kv, 0): // it could not be sent with the result
		f.wrong(errAt(a.tok, "%s 的参数 %s 要是有限的数", f.x.fn, param))
	default:
		return a.kv
	}
	return def
}

// atLeast is num, no less than least.
func (f *fixedArgs) atLeast(least float64, param string, a cx, def float64) float64 {
	if absent(a) {
		return def
	}
	v := f.num(param, a, def)
	if v < least {
		f.wrong(errAt(a.tok, "%s 的参数 %s 不能小于 %v", f.x.fn, param, least))
		return def
	}
	return v
}

func (f *fixedArgs) flag(param string, a cx, def bool) bool {
	return truth(f.num(param, a, boolF(def)))
}

// chosen is a number an input may choose too: the fixed one, or def with a
// run putting what its inputs make of it under key in m.Chosen.
func (f *fixedArgs) chosen(key, param string, a cx, def float64) float64 {
	if absent(a) || a.konst || a.k != kFloat || a.held() {
		return f.num(param, a, def)
	}
	if !a.simple {
		f.wrong(errAt(a.tok, "%s 的参数 %s 要是固定的，或由设置决定，不能随 K 线变", f.x.fn, param))
		return def
	}
	f.atStart = append(f.atStart, func(m *Machine) {
		v := a.f(m)
		setKey(&m.Chosen, key+"."+param, v, v == v)
	})
	return def
}

// begin does on a run's first bar what atStart says.
func (f *fixedArgs) begin() func(m *Machine) {
	do := f.atStart
	return func(m *Machine) {
		for _, set := range do {
			set(m)
		}
	}
}

// Look is what this run's inputs chose for the parameter param of the item
// key ("plot:0"), or fixed when the script itself says it.
func (m *Machine) Look(key, param string, fixed float64) float64 {
	if v, ok := m.Chosen[key+"."+param]; ok {
		return v
	}
	return fixed
}

// Chose is Look for what is on or off.
func (m *Machine) Chose(key, param string, fixed bool) bool {
	return truth(m.Look(key, param, boolF(fixed)))
}

// firstChar is the first character of s as it is seen: with the marks, the
// joiners and the second letter of a flag that belong to it.
func firstChar(s string) string {
	flag := func(r rune) bool { return r >= 0x1f1e6 && r <= 0x1f1ff }
	first, end := utf8.DecodeRuneInString(s)
	joined := false
	for i, r := range s {
		switch {
		case i == 0:
		case joined, r == 0x200d, r >= 0xfe00 && r <= 0xfe0f, r >= 0x1f3fb && r <= 0x1f3ff, r == 0x20e3, r >= 0x300 && r <= 0x36f,
			flag(first) && flag(r) && i == end:
			end = i + utf8.RuneLen(r)
		default:
			return s[:end]
		}
		joined = r == 0x200d
	}
	return s[:end]
}

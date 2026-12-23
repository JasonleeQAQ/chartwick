// Package lang says OpenBar's words in the language it shows. The code
// writes them in Chinese, as OpenBar first spoke; en has them in English.
package lang

import (
	"fmt"
	"strings"
	"sync/atomic"
)

var english atomic.Bool

// Set shows the language of tag, as mygo.App.Locale names it: Chinese for
// any of Chinese ("zh-Hans", "zh-Hant"), English for the rest.
func Set(tag string) { english.Store(tag != "" && !strings.HasPrefix(tag, "zh")) }

// English is whether OpenBar shows English.
func English() bool { return english.Load() }

// T is s, written in Chinese, in the language shown: s itself where en has
// no English for it, as for a stock's own Chinese name. A word that says
// two things in English carries which after a bar, "坐标|画线": the bar and
// what follows it never show.
func T(s string) string {
	if english.Load() {
		if e, ok := en[s]; ok {
			return e
		}
	}
	return bare(s)
}

func bare(s string) string {
	if i := strings.IndexByte(s, '|'); i >= 0 {
		return s[:i]
	}
	return s
}

// F is fmt.Sprintf of format, written in Chinese, in the language shown.
func F(format string, args ...any) string { return fmt.Sprintf(T(format), args...) }

// Words is a text in the language shown, and in Chinese for a page that has
// readers of both; Zh is empty where the text is nobody's to translate.
type Words struct{ Shown, Zh string }

// W is F in both. An argument that is Words itself is said in each.
func W(format string, args ...any) Words {
	shown, zh := make([]any, len(args)), make([]any, len(args))
	for i, a := range args {
		shown[i], zh[i] = a, a
		if w, ok := a.(Words); ok {
			shown[i], zh[i] = w.Shown, w.Zh
			if w.Zh == "" {
				zh[i] = w.Shown
			}
		}
	}
	return Words{fmt.Sprintf(T(format), shown...), fmt.Sprintf(bare(format), zh...)}
}

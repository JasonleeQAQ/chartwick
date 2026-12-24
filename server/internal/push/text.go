package push

import (
	"encoding/json"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"
)

// Alert is one that fired.
type Alert struct {
	ID         string // of its entry in the log
	Name       string // "" when the user gave none
	Symbol, TF string
	Message    string
	At         int64 // Unix seconds
	Silent     bool  // it is to be seen, not heard
	// All are the ones that fired with it, itself the first, for one message in
	// place of that about it alone.
	All     []Alert
	unheard bool // of several: the first has made no sound on this device
}

// loud is whether a, or one of those with it, is to be heard.
func (a Alert) loud() bool {
	return !a.Silent || slices.ContainsFunc(a.All, func(b Alert) bool { return !b.Silent })
}

// note is what the service worker of a page shows. Its words are chosen here,
// so that no old worker is left without a text for something new.
type note struct {
	Title string `json:"title"`
	Body  string `json:"body,omitempty"`
	// Tag makes one of two notifications for the same thing: the open page
	// may show it as well.
	Tag    string `json:"tag"`
	At     int64  `json:"at,omitempty"`
	Lang   string `json:"lang"`
	Silent bool   `json:"silent,omitempty"`
	// Open is what a click shows: "alert" with the id in Tag, "log", or
	// nothing but the page.
	Open string `json:"open,omitempty"`

	urgent bool
}

const (
	maxTitle = 120 // characters
	maxBody  = 900
	maxLine  = 90
	maxLines = 6
)

// words are the texts that do not come from an alert.
var words = map[string]map[string]string{
	"en": {
		"alert": "Alert: ", "news": "News", "many": " alerts", "more": "… and more",
		"test": "Chartwick: a test", "test.body": "Alerts reach this device.",
		"ending": "Alerts here stop within a day", "ending.body": "This device has not been used for a while. Open Chartwick once to go on getting alerts.",
		"ended": "No more alerts on this device", "ended.body": "It has been signed out after a time without use. Open Chartwick and sign in to get them again.",
	},
	"zh": {
		"alert": "提醒：", "news": "新闻", "many": " 条提醒", "more": "…还有更多",
		"test": "Chartwick 测试", "test.body": "这台设备收得到提醒。",
		"ending": "一天内这台设备会停止接收提醒", "ending.body": "这台设备有一阵没用了。打开一次 Chartwick 就能继续收到提醒。",
		"ended": "这台设备不再接收提醒", "ended.body": "长时间没用，已自动退出登录。打开 Chartwick 重新登录后会继续接收。",
	},
}

func langOf(s string) string {
	if strings.HasPrefix(strings.ToLower(s), "zh") {
		return "zh"
	}
	return "en"
}

func (a Alert) title(lang string) string {
	if a.Name != "" {
		return a.Name
	}
	if a.Symbol == "" { // a story about a market
		return words[lang]["news"]
	}
	return words[lang]["alert"] + shortSymbol(a.Symbol)
}

func shortSymbol(symbol string) string {
	if _, code, ok := strings.Cut(symbol, ":"); ok {
		return code
	}
	return symbol
}

func alertNote(a Alert, lang string) note {
	if len(a.All) > 0 {
		return allNote(a, lang)
	}
	where := strings.TrimSpace(shortSymbol(a.Symbol) + " " + a.TF)
	return note{
		Title: cut(a.title(lang), maxTitle), Body: strings.TrimSpace(cut(a.Message, maxBody) + "\n" + where),
		Tag: a.ID, At: a.At, Lang: lang, Open: "alert", Silent: a.Silent, urgent: !a.Silent,
	}
}

// allNote is one message for the symbols an alert fired for at once. The one
// about the first has been heard already.
func allNote(a Alert, lang string) note {
	var lines []string
	for _, b := range a.All[:min(len(a.All), maxLines)] {
		line, _, _ := strings.Cut(b.Message, "\n")
		if code := shortSymbol(b.Symbol); !strings.HasPrefix(line, code) {
			line = code + " · " + line
		}
		lines = append(lines, cut(line, maxLine))
	}
	if len(a.All) > maxLines {
		lines = append(lines, words[lang]["more"])
	}
	title := strconv.Itoa(len(a.All)) + words[lang]["many"]
	if a.Name != "" {
		title = cut(a.Name, maxTitle-len(title)-3) + " · " + title
	}
	return note{
		Title: title, Body: strings.Join(lines, "\n"), Tag: a.ID, At: a.All[len(a.All)-1].At,
		Lang: lang, Open: "log", Silent: !a.unheard || !a.loud(), urgent: a.loud(),
	}
}

// manyNote is one message for alerts that came too fast for one each.
func manyNote(waiting []Alert, lang string) note {
	var list []Alert
	for _, a := range waiting {
		if len(a.All) == 0 {
			list = append(list, a)
		}
		list = append(list, a.All...)
	}
	var lines []string
	for i := len(list) - 1; i >= 0 && len(lines) < maxLines; i-- {
		line, _, _ := strings.Cut(list[i].Message, "\n")
		lines = append(lines, cut(list[i].title(lang)+" · "+line, maxLine))
	}
	if len(list) > maxLines {
		lines = append(lines, words[lang]["more"])
	}
	last := list[len(list)-1]
	silent := !slices.ContainsFunc(list, func(a Alert) bool { return !a.Silent })
	return note{
		Title: strconv.Itoa(len(list)) + words[lang]["many"], Body: strings.Join(lines, "\n"),
		Tag: "many-" + last.ID, At: last.At, Lang: lang, Open: "log", Silent: silent, urgent: !silent,
	}
}

func plainNote(kind, lang string, silent bool) note {
	return note{Title: words[lang][kind], Body: words[lang][kind+".body"], Tag: kind, Lang: lang, Silent: silent}
}

// encode is n as JSON that fits into a message.
func (n note) encode() ([]byte, error) {
	for {
		b, err := json.Marshal(n)
		if err != nil || len(b) <= maxText {
			return b, err
		}
		// Letters outside ASCII take more room than one byte each, and some
		// characters six.
		n.Title, n.Body = cut(n.Title, maxTitle/2), cut(n.Body, utf8.RuneCountInString(n.Body)/2)
	}
}

// cut is s with n characters at most.
func cut(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return string(r[:max(0, n-1)]) + "…"
}

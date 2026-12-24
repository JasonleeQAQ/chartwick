package alerts

import (
	"cmp"
	"encoding/json"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"candle/market"

	"chartwick/internal/indicators"
	"chartwick/internal/provider"
)

// maxRendered is the longest message sent.
const maxRendered = 8000

var placeholderRe = regexp.MustCompile(`\{\{\s*([^{}]{1,200}?)\s*\}\}`)

var plotNameRe = regexp.MustCompile(`^plot\(\s*(?:"([^"]*)"|'([^']*)')\s*\)$`)

// facts are what placeholders stand for.
type facts struct {
	symbol   string
	ticker   string // the symbol as other programs have it, "NASDAQ:AAPL"; "" is not known
	currency string
	base     string
	interval string // as OpenBar has it; "" for an alert on prices alone
	bar      provider.Bar
	now      time.Time
	name     string
	plots    []indicators.PlotResult
	at       int // the bar's place in the plots
	order    *indicators.OrderFill
	parts    []string // the prices of a position that were crossed
	event    *Happening
	figure   *toldFigure
	words    string // written at the level of a Fibonacci drawing that was reached
	onLevel  bool   // it is on such a level
}

// value is what key stands for, and whether it is text that somebody wrote.
func (f *facts) value(key string) (v string, text, ok bool) {
	num := func(v float64) (string, bool, bool) { return formatNumber(v), false, true }
	switch key {
	case "ticker":
		_, code := f.names()
		return code, false, true
	case "exchange":
		exchange, _ := f.names()
		return exchange, false, true
	case "open":
		return num(f.bar.O)
	case "high":
		return num(f.bar.H)
	case "low":
		return num(f.bar.L)
	case "close":
		return num(f.bar.C)
	case "volume":
		return num(f.bar.V)
	case "time":
		return isoTime(time.UnixMilli(f.bar.T)), false, true
	case "timenow":
		return isoTime(f.now), false, true
	case "interval":
		return intervalName(f.interval), false, true
	case "syminfo.currency":
		return f.currency, false, true
	case "syminfo.basecurrency":
		return f.base, false, true
	case "alert.name":
		return f.name, true, true
	}
	if h := f.event; h != nil {
		switch key {
		case "event.title":
			return h.Title, true, true
		case "event.paper":
			return h.Paper, true, true
		case "event.url":
			return h.URL, true, true
		case "event.date":
			return h.Date, true, true
		case "event.text":
			return h.Text, true, true
		}
	}
	if h := f.figure; h != nil && strings.HasPrefix(key, "figure.") {
		return h.placeholder(key)
	}
	if n, found := strings.CutPrefix(key, "plot_"); found {
		i, err := strconv.Atoi(n)
		if err != nil || i < 0 || i > 19 || len(f.plots) == 0 {
			return "", false, false
		}
		return num(f.plotAt(func(p indicators.PlotResult) bool { return p.Index == i }))
	}
	if m := plotNameRe.FindStringSubmatch(key); m != nil && len(f.plots) > 0 {
		name := m[1] + m[2]
		if !slices.ContainsFunc(f.plots, func(p indicators.PlotResult) bool { return p.Title == name }) {
			return "", false, false
		}
		return num(f.plotAt(func(p indicators.PlotResult) bool { return p.Title == name }))
	}
	if key == "position.level" && len(f.parts) > 0 {
		return strings.Join(f.parts, ", "), false, true
	}
	if key == "level.text" && f.onLevel {
		return f.words, true, true
	}
	if strings.HasPrefix(key, "strategy.") && f.order != nil {
		return orderValue(key, f.order)
	}
	return "", false, false
}

// names are the exchange and the code on it, as other programs have them:
// NASDAQ and AAPL. A sum of symbols is on no exchange.
func (f *facts) names() (exchange, code string) {
	ticker := f.ticker
	if ticker == "" {
		ticker = provider.TickerOf(f.symbol, "")
	}
	if provider.IsExpr(f.symbol) {
		return "", ticker
	}
	exchange, code, ok := strings.Cut(ticker, ":")
	if !ok {
		return "", ticker
	}
	return exchange, code
}

func (f *facts) plotAt(is func(indicators.PlotResult) bool) float64 {
	i := slices.IndexFunc(f.plots, is)
	if i < 0 || f.at < 0 || f.at >= len(f.plots[i].Values) {
		return math.NaN()
	}
	return f.plots[i].Values[f.at]
}

func orderValue(key string, o *indicators.OrderFill) (string, bool, bool) {
	num := func(v float64) (string, bool, bool) { return formatNumber(v), false, true }
	side := func(size float64) (string, bool, bool) {
		switch {
		case size > 0:
			return "long", false, true
		case size < 0:
			return "short", false, true
		}
		return "flat", false, true
	}
	switch key {
	case "strategy.order.action":
		return o.Action, false, true
	case "strategy.order.contracts":
		return num(o.Contracts)
	case "strategy.order.price":
		return num(o.Price)
	case "strategy.order.id":
		return o.ID, true, true
	case "strategy.order.comment":
		return cmp.Or(o.Comment, o.ID), true, true
	case "strategy.order.alert_message":
		return o.AlertMessage, true, true
	case "strategy.position_size":
		return num(o.Position)
	case "strategy.market_position":
		return side(o.Position)
	case "strategy.market_position_size":
		return num(math.Abs(o.Position))
	case "strategy.prev_market_position":
		return side(o.PrevPosition)
	case "strategy.prev_market_position_size":
		return num(math.Abs(o.PrevPosition))
	}
	return "", false, false
}

// render puts values in place of the placeholders of template, once: what a
// value itself contains is never looked at. Unknown ones stay as they are.
// inJSON writes texts so that they stay inside a JSON string.
func (f *facts) render(template string, inJSON bool) string {
	room := maxRendered // what goes beyond is cut below
	out := placeholderRe.ReplaceAllStringFunc(template, func(m string) string {
		if room < 0 {
			return ""
		}
		v, text, ok := f.value(placeholderRe.FindStringSubmatch(m)[1])
		if !ok {
			return m
		}
		if text && inJSON {
			b, _ := json.Marshal(v)
			v = string(b[1 : len(b)-1])
		}
		room -= len(v)
		return v
	})
	return cut(printable(out), maxRendered)
}

// webhookBody is the body and its type: JSON if the message comes out as
// that, else plain text.
func (f *facts) webhookBody(template string) (body, contentType string) {
	if t := strings.TrimSpace(template); strings.HasPrefix(t, "{") || strings.HasPrefix(t, "[") {
		if s := f.render(template, true); json.Valid([]byte(s)) {
			return s, "application/json; charset=utf-8"
		}
	}
	return f.render(template, false), "text/plain; charset=utf-8"
}

// printable is s without control characters but tabs and line ends.
func printable(s string) string {
	return strings.Map(func(r rune) rune {
		if r < 0x20 && r != '\n' && r != '\t' || r == 0x7f || r >= 0x80 && r < 0xa0 {
			return -1
		}
		return r
	}, strings.ToValidUTF8(s, ""))
}

// needsBars is whether template says something of the bar that a quote does
// not have.
func needsBars(template string) bool {
	for _, m := range placeholderRe.FindAllStringSubmatch(template, -1) {
		switch m[1] {
		case "open", "high", "low", "volume":
			return true
		}
	}
	return false
}

func isoTime(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05Z") }

// formatNumber is v without the noise of floating point, never in powers of
// ten; NaN where there is none.
func formatNumber(v float64) string {
	if !finite(v) {
		return "NaN"
	}
	if v == 0 {
		return "0"
	}
	digits := max(0, 10-int(math.Ceil(math.Log10(math.Abs(v)))))
	s := strconv.FormatFloat(v, 'f', min(digits, 16), 64)
	if strings.Contains(s, ".") {
		s = strings.TrimRight(strings.TrimRight(s, "0"), ".")
	}
	return s
}

// intervalName is a bar size as {{interval}} has it: minutes, or 1D, 1W, 1M.
func intervalName(interval string) string {
	size, _ := provider.SplitInterval(interval)
	iv, ok := market.ParseInterval(size)
	if !ok {
		return "1"
	}
	switch iv.Unit {
	case 'm':
		return strconv.Itoa(iv.N)
	case 'h':
		return strconv.Itoa(iv.N * 60)
	case 's':
		return strconv.Itoa(iv.N) + "S"
	}
	return strconv.Itoa(iv.N) + strings.ToUpper(string(iv.Unit))
}

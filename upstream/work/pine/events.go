package pine

import (
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"candle/lang"
)

// What an alert can be set on: alert(), alertcondition() and the orders of a
// strategy.

// AlertEvent is one of those on a bar.
type AlertEvent struct {
	Kind    string // "alert", "condition" or "order"
	Bar     int
	Time    int64  // when the bar opens
	Index   int    // of a condition, in Script.Alerts; of an order, in Strategy.Fills
	Line    int    // of an alert(), the line of the call
	Title   string // of a condition; of an order, its id
	Message string // its placeholders filled in
	Freq    string // of an alert(): "all", "once_per_bar" or "once_per_bar_close"
}

// alertNote is a call of alert().
type alertNote struct {
	bar  int
	at   int32
	freq int
	text string
}

const maxAlertNotes = 20_000

// isLive is whether bar i is seen as it trades, or was: barstate.isrealtime.
func (m *Machine) isLive(i int) bool {
	return i == m.n-1 && !m.env.LastClosed || m.env.LiveFrom != 0 && m.bars[i].T >= m.env.LiveFrom
}

// noteAlert keeps a call of alert(): one a bar for each call in the script,
// or every one with alert.freq_all. A strategy that is calculated as bars
// close has not called it on one that goes on.
func (m *Machine) noteAlert(text string, freq int) {
	if m.strat != nil && m.strat.waits(m) {
		return
	}
	if freq != 0 {
		for k := len(m.alertNotes) - 1; k >= 0 && m.alertNotes[k].bar == m.i; k-- {
			if n := &m.alertNotes[k]; n.at == m.at {
				if freq == 2 { // as the bar closes: the last word
					n.text = text
				}
				return
			}
		}
	}
	if len(m.alertNotes) >= maxAlertNotes {
		m.alertNotes = slices.Clone(m.alertNotes[maxAlertNotes/2:])
	}
	m.alertNotes = append(m.alertNotes, alertNote{m.i, m.at, freq, text})
}

// AlertEvents are the events on the bars from from on of the last run, by
// bar: the calls of alert(), at most the newest 20,000, the conditions that
// were true, and the orders filled but those with disable_alert.
func (m *Machine) AlertEvents(from int) []AlertEvent {
	return m.NewestAlertEvents(from, math.MaxInt)
}

// NewestAlertEvents are the newest of AlertEvents, at most most, of the kinds
// named or of all. Only their messages are made: a script can have a hundred
// thousand events of long ones.
func (m *Machine) NewestAlertEvents(from, most int, kinds ...string) []AlertEvent {
	wants := func(kind string) bool { return len(kinds) == 0 || slices.Contains(kinds, kind) }
	var out []AlertEvent // the newest first
	freqs := [3]string{"all", "once_per_bar", "once_per_bar_close"}
	if wants("order") && m.Strategy != nil {
		for k := len(m.Strategy.Fills) - 1; k >= 0 && len(out) < most; k-- {
			if f := m.Strategy.Fills[k]; f.Bar >= from && !f.Silent {
				out = append(out, AlertEvent{Kind: "order", Bar: f.Bar, Time: f.Time, Index: k, Title: f.ID})
			}
		}
	}
	if wants("condition") {
		n := len(out)
		for i := len(m.bars) - 1; i >= max(from, 0) && len(out)-n < most; i-- {
			for j := len(m.s.Alerts) - 1; j >= 0 && len(out)-n < most; j-- {
				if m.AlertVals[j][i] == 1 {
					out = append(out, AlertEvent{Kind: "condition", Bar: i, Time: m.bars[i].T, Index: j, Title: m.s.Alerts[j].Title})
				}
			}
		}
	}
	if wants("alert") {
		n := len(out)
		for k := len(m.alertNotes) - 1; k >= 0 && len(out)-n < most; k-- {
			if a := m.alertNotes[k]; a.bar >= from {
				out = append(out, AlertEvent{Kind: "alert", Bar: a.bar, Time: m.bars[a.bar].T, Line: m.lineOf(a.at), Message: a.text, Freq: freqs[a.freq]})
			}
		}
	}
	slices.SortStableFunc(out, func(a, b AlertEvent) int { return b.Bar - a.Bar })
	out = out[:min(len(out), most)]
	slices.Reverse(out)
	for i := range out {
		switch e := &out[i]; e.Kind {
		case "condition":
			c := m.s.Alerts[e.Index]
			e.Message = m.FillPlaceholders(orElse(c.Message, c.Title), e.Bar)
		case "order":
			msg := orElse(m.Strategy.Fills[e.Index].Alert, orElse(m.s.OrderMessage, lang.T("{{strategy.order.action}} {{strategy.order.contracts}} @ {{strategy.order.price}}，{{ticker}}，持仓 {{strategy.position_size}}")))
			e.Message = m.FillOrderPlaceholders(msg, e.Index)
		}
	}
	return out
}

var placeholderRE = regexp.MustCompile(`\{\{\s*([^{}]+?)\s*\}\}`)

func fillIn(msg string, value func(name string) (string, bool)) string {
	if !strings.Contains(msg, "{{") {
		return msg
	}
	room := 4 * maxText // a short one can name a long text many times
	return placeholderRE.ReplaceAllStringFunc(msg, func(s string) string {
		v, ok := value(strings.TrimSpace(s[2 : len(s)-2]))
		if !ok {
			return s
		}
		if room -= len(v); room < 0 {
			return ""
		}
		return v
	})
}

// FillPlaceholders puts the values of bar i in the places msg has for them:
// {{open}}, {{high}}, {{low}}, {{close}}, {{volume}}, {{time}}, {{timenow}},
// {{ticker}}, {{exchange}}, {{interval}}, {{syminfo.currency}},
// {{syminfo.basecurrency}}, {{plot_0}} for the first plot and so on, and
// {{plot("Title")}}. What it does not know stays as it is.
func (m *Machine) FillPlaceholders(msg string, i int) string {
	return fillIn(msg, func(name string) (string, bool) { return m.placeholder(name, i) })
}

func (m *Machine) placeholder(name string, i int) (string, bool) {
	if i < 0 || i >= len(m.bars) {
		return "", false
	}
	b := m.bars[i]
	stamp := func(t int64) string { return time.UnixMilli(t).UTC().Format("2006-01-02T15:04:05Z") }
	switch name {
	case "open":
		return numText(b.O), true
	case "high":
		return numText(b.H), true
	case "low":
		return numText(b.L), true
	case "close":
		return numText(b.C), true
	case "volume":
		return numText(b.V), true
	case "time":
		return stamp(b.T), true
	case "timenow":
		return stamp(int64(m.now())), true
	case "ticker":
		return m.ticker(), true
	case "exchange":
		return m.exchange(), true
	case "interval":
		return m.env.Period, true
	case "syminfo.currency":
		return m.info().Currency, true
	case "syminfo.basecurrency":
		return m.info().BaseCurrency, true
	}
	at := -1
	if n, ok := strings.CutPrefix(name, "plot_"); ok {
		if k, err := strconv.Atoi(n); err == nil {
			at = k
		}
	} else if title, ok := strings.CutPrefix(name, "plot("); ok {
		title = strings.Trim(strings.TrimSpace(strings.TrimSuffix(title, ")")), `"'`)
		at = slices.IndexFunc(m.s.Plots, func(p Plot) bool { return p.Title == title })
	}
	if at < 0 || at >= len(m.Plots) {
		return "", false
	}
	return numText(m.Plots[at][i]), true
}

// FillOrderPlaceholders is FillPlaceholders for the order Strategy.Fills[k],
// with {{strategy.order.action}}, .contracts, .price, .id, .comment and
// .alert_message, {{strategy.position_size}}, {{strategy.market_position}}
// ("long", "short" or "flat"), .market_position_size, .prev_market_position
// and .prev_market_position_size too.
func (m *Machine) FillOrderPlaceholders(msg string, k int) string {
	if m.Strategy == nil || k < 0 || k >= len(m.Strategy.Fills) {
		return msg
	}
	f, before := m.Strategy.Fills[k], 0.0
	if k > 0 {
		before = m.Strategy.Fills[k-1].Size
	}
	way := func(size float64) string {
		switch {
		case size > 0:
			return "long"
		case size < 0:
			return "short"
		}
		return "flat"
	}
	return fillIn(msg, func(name string) (string, bool) {
		switch strings.TrimPrefix(name, "strategy.") {
		case "order.action":
			return f.Action, true
		case "order.contracts":
			return numText(f.Qty), true
		case "order.price":
			return numText(f.Price), true
		case "order.id":
			return f.ID, true
		case "order.comment":
			return orElse(f.Comment, f.ID), true
		case "order.alert_message":
			return f.Alert, true
		case "position_size":
			return numText(f.Size), true
		case "market_position":
			return way(f.Size), true
		case "market_position_size":
			return numText(math.Abs(f.Size)), true
		case "prev_market_position":
			return way(before), true
		case "prev_market_position_size":
			return numText(math.Abs(before)), true
		}
		return m.placeholder(name, f.Bar)
	})
}

// orderMessage reads the annotation //@strategy_alert_message of src.
func orderMessage(src string) string {
	for line := range strings.Lines(src) {
		if s, ok := strings.CutPrefix(strings.TrimSpace(line), "//@strategy_alert_message"); ok {
			return strings.TrimSpace(s)
		}
	}
	return ""
}

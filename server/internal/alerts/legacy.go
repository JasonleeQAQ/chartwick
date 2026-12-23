package alerts

import (
	"reflect"
	"strings"
)

// Version 1 knew crossings of the price with a number or a plot, and two
// frequencies.

const kindOther = "other"

// setLegacy writes a's version 1 fields from the new ones.
func (a *Alert) setLegacy() {
	a.Legacy = Legacy{Kind: kindOther, Frequency: "every", Note: a.Message}
	if a.Trigger == TriggerOnce {
		a.Frequency = "once"
	}
	if len(a.Note) > MaxNoteLen {
		a.Note = cut(a.Note, MaxNoteLen)
	}
	if len(a.Conditions) != 1 || a.Watchlist != "" {
		return
	}
	c := a.Conditions[0]
	if c.Left.Type != SrcPrice || c.Left.Field != "" || c.Right == nil || c.TF != "" {
		return
	}
	if c.Op != OpCrossing && c.Op != OpCrossingUp && c.Op != OpCrossingDown {
		return
	}
	switch c.Right.Type {
	case SrcValue:
		a.Kind, a.Condition, a.Level = "price", c.Op, *c.Right.Value
	case SrcPlot:
		a.Kind, a.Condition = "indicator", c.Op
		a.IndicatorID, a.Inputs, a.PlotIndex, a.PlotTitle = c.Right.IndicatorID, c.Right.Inputs, c.Right.Plot, c.Right.PlotTitle
	}
}

// condition is l in the new form.
func (l Legacy) condition() (Condition, bool) {
	c := Condition{Left: Operand{Type: SrcPrice}}
	switch strings.ToLower(strings.TrimSpace(l.Condition)) {
	case "", "crossing", "cross", "either":
		c.Op = OpCrossing
	case "crossing_up", "cross_up", "up", "above":
		c.Op = OpCrossingUp
	case "crossing_down", "cross_down", "down", "below":
		c.Op = OpCrossingDown
	default:
		return c, false
	}
	switch strings.ToLower(strings.TrimSpace(l.Kind)) {
	case "", "price":
		c.Right = number(l.Level)
	case "indicator":
		c.Right = &Operand{Type: SrcPlot, IndicatorID: l.IndicatorID, Inputs: l.Inputs, Plot: l.PlotIndex, PlotTitle: l.PlotTitle}
	default:
		return c, false
	}
	return c, true
}

func legacyTrigger(frequency string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(frequency)) {
	case "", "once":
		return TriggerOnce, true
	case "every", "every_time", "repeating":
		return TriggerEvery, true
	}
	return "", false
}

// fromLegacy completes a request of an old page, which has no conditions. It
// must not take from an alert what the page cannot know of: existing is the
// alert it changes, or nil.
func (in *UpsertInput) fromLegacy(existing *Alert) bool {
	cond, ok := in.condition()
	if !ok && (existing == nil || in.Kind != kindOther) {
		return false
	}
	trigger, ok := legacyTrigger(in.Frequency)
	if !ok {
		return false
	}
	in.Conditions, in.Trigger, in.Message = []Condition{cond}, trigger, in.Note
	if existing == nil {
		in.Notify = &Notify{Popup: true}
		return true
	}
	old := existing.Legacy
	same := in.Kind == old.Kind && in.Condition == old.Condition && in.Level == old.Level && in.IndicatorID == old.IndicatorID &&
		in.PlotIndex == old.PlotIndex && in.PlotTitle == old.PlotTitle &&
		(len(in.Inputs) == 0 && len(old.Inputs) == 0 || reflect.DeepEqual(in.Inputs, old.Inputs))
	if same || in.Kind == kindOther {
		in.Conditions = existing.clone().Conditions
	}
	if in.Frequency == old.Frequency {
		in.Trigger = existing.Trigger
	}
	if in.Note == old.Note {
		in.Message = existing.Message
	}
	in.Name, in.Watchlist, in.Session, in.Adj = existing.Name, existing.Watchlist, existing.Session, existing.Adj
	notify := existing.clone().Notify
	in.Notify = &notify
	if existing.Watchlist != "" {
		in.Symbol = ""
	}
	return true
}

// cut is s without what goes beyond n bytes, not in the middle of a letter.
func cut(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for n > 0 && s[n]&0xc0 == 0x80 {
		n--
	}
	return s[:n]
}

package indicators

import (
	"math"
	"strings"
	"unicode/utf8"

	"candle/pine"
)

// LogLine is a line a script wrote with log.info() and the like.
type LogLine struct {
	T     int64  `json:"t"`     // when the bar opens
	Level string `json:"level"` // info, warning, error
	Msg   string `json:"msg"`
	Line  int    `json:"line,omitempty"` // of the call in the script
}

// AlertEvent is an alert(), an alertcondition() or an order that came about.
type AlertEvent struct {
	T       int64  `json:"t"`
	Kind    string `json:"kind"`            // alert, condition, order
	Index   int    `json:"index,omitempty"` // of a condition among the script's
	Line    int    `json:"line,omitempty"`
	Title   string `json:"title,omitempty"`
	Message string `json:"message"`
	Freq    string `json:"freq,omitempty"`
}

// LineCost is what a line of the script took in a profiled run, all its
// passes together. Self leaves out the lines it called.
type LineCost struct {
	File   string  `json:"file,omitempty"`
	Line   int     `json:"line"`
	Count  int     `json:"count"`
	Ms     float64 `json:"ms"`
	SelfMs float64 `json:"selfMs"`
	Steps  int64   `json:"steps"`
}

const (
	maxLogLines   = 500
	maxAlertNotes = 200
	maxNoteText   = 4096 // bytes of one of their messages
	// notedBars is how far back alerts are told of: a run on many bars could
	// have one on each.
	notedBars = 500
)

func extractLogs(m *pine.Machine, times []int64) []LogLine {
	logs := m.Logs[max(len(m.Logs)-maxLogLines, 0):]
	var out []LogLine
	for _, l := range logs {
		if l.Bar >= 0 && l.Bar < len(times) {
			out = append(out, LogLine{T: times[l.Bar], Level: l.Level, Msg: l.Msg, Line: l.Line})
		}
	}
	return out
}

func extractAlertEvents(m *pine.Machine, n int) []AlertEvent {
	var out []AlertEvent
	for _, e := range m.NewestAlertEvents(max(n-notedBars, 0), maxAlertNotes) {
		out = append(out, AlertEvent{T: e.Time / 1000, Kind: e.Kind, Index: e.Index, Line: e.Line, Title: e.Title, Message: clip(e.Message, maxNoteText), Freq: e.Freq})
	}
	return out
}

// clip is the first n bytes of s, without half a character at the end.
func clip(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return strings.Clone(s[:n])
}

func extractProfile(m *pine.Machine) []LineCost {
	out := []LineCost{}
	ms := func(ns int64) float64 { return math.Round(float64(ns)/1e3) / 1e3 }
	for _, p := range m.Profile() {
		out = append(out, LineCost{File: p.File, Line: p.Line, Count: p.Count, Ms: ms(int64(p.Time)), SelfMs: ms(int64(p.Self)), Steps: p.Steps})
	}
	return out
}

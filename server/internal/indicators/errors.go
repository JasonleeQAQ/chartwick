package indicators

import (
	"errors"
	"fmt"
	"time"

	"candle/pine"

	"chartwick/internal/provider"
)

// ScriptError describes a Pine compile, runtime, or timeout error with source position.
type ScriptError struct {
	Kind    string `json:"kind"` // "compile" | "runtime" | "timeout"
	Message string `json:"error"`
	Zh      string `json:"zh,omitempty"` // Message in Chinese, where it is not the script's own words
	Line    int    `json:"line,omitempty"`
	Col     int    `json:"col,omitempty"`
	EndLine int    `json:"endLine,omitempty"`
	EndCol  int    `json:"endCol,omitempty"`
	Bar     int    `json:"bar,omitempty"`
	T       int64  `json:"t,omitempty"`    // when that bar opens, Unix seconds
	File    string `json:"file,omitempty"` // the library it is in, "user/Name/1"
	// Errors are all that the compiler found, the first one included.
	Errors []Diagnostic `json:"errors,omitempty"`
}

// Diagnostic is an error or a warning at a place in a script, from line and
// column 1.
type Diagnostic struct {
	Message string `json:"message"`
	Zh      string `json:"zh,omitempty"`
	Line    int    `json:"line"`
	Col     int    `json:"col"`
	EndLine int    `json:"endLine"`
	EndCol  int    `json:"endCol"`
	File    string `json:"file,omitempty"`
}

func (e *ScriptError) Error() string { return e.Message }

// other is zh where it says something else than msg.
func other(zh, msg string) string {
	if zh == msg {
		return ""
	}
	return zh
}

// outOfTime is what a script that ran longer than it may gives.
func outOfTime(limit time.Duration) *ScriptError {
	return &ScriptError{
		Kind: "timeout", Message: fmt.Sprintf("script execution exceeded %s time limit", limit),
		Zh: fmt.Sprintf("脚本运行超过了 %s 的时限", limit),
	}
}

func diagnostics(list []*pine.Error) []Diagnostic {
	out := make([]Diagnostic, 0, len(list))
	for _, e := range list {
		out = append(out, Diagnostic{e.Msg, other(e.Zh, e.Msg), max(e.Line, 1), max(e.Col, 1), max(e.EndLine, 1), max(e.EndCol, 1), e.File})
	}
	return out
}

func toCompileError(err error) *ScriptError {
	var own *ScriptError
	if errors.As(err, &own) {
		all := []Diagnostic{{own.Message, own.Zh, 1, 1, 1, 1, ""}}
		return &ScriptError{Kind: "compile", Message: own.Message, Zh: own.Zh, Line: 1, Col: 1, Errors: all}
	}
	all := diagnostics(pine.Errors(err))
	if len(all) == 0 {
		all = []Diagnostic{{err.Error(), "", 1, 1, 1, 1, ""}}
	}
	first := all[0]
	return &ScriptError{
		Kind: "compile", Message: first.Message, Zh: first.Zh, File: first.File,
		Line: first.Line, Col: first.Col, EndLine: first.EndLine, EndCol: first.EndCol,
		Errors: all,
	}
}

func toRuntimeError(err error, bars []provider.Bar) *ScriptError {
	w := pine.Words(err)
	out := &ScriptError{Kind: "runtime", Message: w.Shown, Zh: w.Zh}
	var re *pine.RunError
	if errors.As(err, &re) {
		out.Message, out.Zh, out.Bar, out.Line, out.Col, out.File = re.Msg, other(re.Zh, re.Msg), re.Bar, re.Line, re.Col, re.File
		if re.Bar >= 0 && re.Bar < len(bars) {
			out.T = bars[re.Bar].T / 1000
		}
	}
	return out
}

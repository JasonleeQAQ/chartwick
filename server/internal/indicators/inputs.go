package indicators

import (
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"

	"candle/pine"
)

// InputSpec describes one indicator input parameter and its default/resolved value.
type InputSpec struct {
	ID         string    `json:"id"`
	Index      int       `json:"index"`
	Title      string    `json:"title"`
	Untitled   bool      `json:"untitled,omitempty"` // the script gives none on purpose, Title is made up
	Kind       string    `json:"kind"`               // "int" | "float" | "bool" | "source" | "string" | "timeframe" | "color"
	Default    any       `json:"default"`
	Value      any       `json:"value,omitempty"`
	Min        *float64  `json:"min,omitempty"`
	Max        *float64  `json:"max,omitempty"`
	Step       *float64  `json:"step,omitempty"`
	Options    []string  `json:"options,omitempty"`
	NumOptions []float64 `json:"numOptions,omitempty"`
	Group      string    `json:"group,omitempty"`
	Tooltip    string    `json:"tooltip,omitempty"`
	Quiet      bool      `json:"quiet,omitempty"`
	// Type is the input function: Kind, or enum, session, symbol, text_area,
	// price, time. Inputs of one Inline share a line. Confirm asks for it as
	// the script is added; Inactive is greyed out with the values given.
	Type     string `json:"type,omitempty"`
	Inline   string `json:"inline,omitempty"`
	Confirm  bool   `json:"confirm,omitempty"`
	Inactive bool   `json:"inactive,omitempty"`
}

// extractInputSpecs describes the inputs of s with the values given, texts those of the ones without options.
func extractInputSpecs(s *pine.Script, resolved []float64, texts map[int]string) []InputSpec {
	out := make([]InputSpec, len(s.Inputs))
	type line struct{ group, inline string }
	titles, places := map[line]string{}, map[line]int{} // of the lines that inputs share
	for i, in := range s.Inputs {
		val := in.Def
		if i < len(resolved) {
			val = resolved[i]
		}
		spec := InputSpec{
			ID:         fmt.Sprintf("in_%d", i),
			Index:      i,
			Title:      in.Title,
			Kind:       in.Kind,
			Default:    inputFloatToJSON(in, in.Def),
			Value:      inputFloatToJSON(in, val),
			Options:    in.Options,
			NumOptions: slices.DeleteFunc(slices.Clone(in.NumOptions), func(v float64) bool { return !isFinite(v) }),
			Group:      in.Group,
			Tooltip:    in.Tooltip,
			Quiet:      in.Quiet,
			Inline:     in.Inline,
			Confirm:    in.Confirm,
			Inactive:   in.Inactive,
		}
		if in.Type != in.Kind {
			spec.Type = in.Type
		}
		at := line{in.Group, in.Inline}
		if places[at]++; titles[at] == "" {
			titles[at] = in.Title
		}
		if spec.Title == "" {
			spec.Untitled, spec.Title = true, fmt.Sprintf("Input %d", i+1)
			if of := titles[at]; in.Inline != "" && of != "" { // the second field of "Lengths"
				spec.Title = fmt.Sprintf("%s %d", of, places[at])
			}
		}
		if in.Kind == "source" {
			spec.Options = pine.Sources
		}
		if text, ok := texts[i]; ok {
			spec.Value = text
		}
		if isFinite(in.Min) {
			v := in.Min
			spec.Min = &v
		}
		if isFinite(in.Max) {
			v := in.Max
			spec.Max = &v
		}
		if isFinite(in.Step) && in.Step > 0 {
			v := in.Step
			spec.Step = &v
		}
		out[i] = spec
	}
	boundInputs(out)
	return out
}

func resolveInputs(s *pine.Script, raw map[string]any) ([]float64, map[int]string, []InputSpec) {
	floats := make([]float64, len(s.Inputs))
	var texts map[int]string
	for i, in := range s.Inputs {
		v := in.Def
		if raw != nil {
			keyID := fmt.Sprintf("in_%d", i)
			keyIdx := strconv.Itoa(i)
			var given any
			var found bool
			if g, ok := raw[keyID]; ok {
				given, found = g, true
			} else if in.Title != "" {
				if g, ok := raw[in.Title]; ok {
					given, found = g, true
				}
			}
			if !found {
				if g, ok := raw[keyIdx]; ok {
					given, found = g, true
				}
			}
			if text, ok := given.(string); ok && found && freeText(in) {
				if text = strings.ToValidUTF8(text[:min(len(text), maxInputText)], ""); text != in.Fixed {
					if texts == nil {
						texts = map[int]string{}
					}
					texts[i] = text
				}
			} else if found {
				if parsed, ok := parseInputValue(in, given); ok {
					v = parsed
				}
			}
		}
		floats[i] = v
	}
	return floats, texts, extractInputSpecs(s, floats, texts)
}

// freeText is whether an input takes any text: a symbol, a session or a string without options.
func freeText(in pine.Input) bool { return in.Kind == "string" && len(in.Options) == 0 }

// maxInputText is far more than any session or symbol, and enough for a text_area.
const maxInputText = 4096

func inputFloatToJSON(in pine.Input, v float64) any {
	switch in.Kind {
	case "int":
		return int(math.Round(v))
	case "float":
		if !isFinite(v) { // input.float(na) begins empty
			return nil
		}
		return v
	case "bool":
		return v != 0 && !math.IsNaN(v)
	case "source":
		idx := min(max(int(math.Round(v)), 0), len(pine.Sources)-1)
		return pine.Sources[idx]
	case "string", "timeframe":
		if len(in.Options) > 0 {
			idx := min(max(int(math.Round(v)), 0), len(in.Options)-1)
			return in.Options[idx]
		}
		return in.Fixed
	case "color":
		return packFloatToCSS(v, false)
	}
	return v
}

func parseInputValue(in pine.Input, raw any) (float64, bool) {
	switch in.Kind {
	case "int":
		f, ok := toFloat(raw)
		if !ok {
			return 0, false
		}
		f = math.Round(f)
		return clampMinMax(in, f), true
	case "float":
		f, ok := toFloat(raw)
		if !ok {
			return 0, false
		}
		return clampMinMax(in, f), true
	case "bool":
		switch x := raw.(type) {
		case bool:
			if x {
				return 1, true
			}
			return 0, true
		case string:
			switch strings.ToLower(strings.TrimSpace(x)) {
			case "true", "1", "yes", "on":
				return 1, true
			case "false", "0", "no", "off":
				return 0, true
			}
		default:
			if f, ok := toFloat(raw); ok {
				if f != 0 {
					return 1, true
				}
				return 0, true
			}
		}
		return 0, false
	case "source":
		if s, ok := raw.(string); ok {
			s = strings.ToLower(strings.TrimSpace(s))
			for idx, name := range pine.Sources {
				if name == s {
					return float64(idx), true
				}
			}
		}
		if f, ok := toFloat(raw); ok {
			idx := min(max(int(math.Round(f)), 0), len(pine.Sources)-1)
			return float64(idx), true
		}
		return 0, false
	case "string", "timeframe":
		if len(in.Options) == 0 {
			return in.Def, true
		}
		if s, ok := raw.(string); ok {
			for idx, opt := range in.Options {
				if strings.EqualFold(opt, strings.TrimSpace(s)) {
					return float64(idx), true
				}
			}
		}
		if f, ok := toFloat(raw); ok {
			idx := min(max(int(math.Round(f)), 0), len(in.Options)-1)
			return float64(idx), true
		}
		return 0, false
	case "color":
		if s, ok := raw.(string); ok {
			if packed, ok := parseCSSColor(s); ok {
				return packed, true
			}
		}
		if f, ok := toFloat(raw); ok {
			return f, true
		}
		return 0, false
	}
	return toFloat(raw)
}

func clampMinMax(in pine.Input, v float64) float64 {
	if !math.IsNaN(in.Min) && v < in.Min {
		v = in.Min
	}
	if !math.IsNaN(in.Max) && v > in.Max {
		v = in.Max
	}
	return v
}

func toFloat(v any) (float64, bool) {
	switch x := v.(type) {
	case float64:
		if math.IsNaN(x) || math.IsInf(x, 0) {
			return 0, false
		}
		return x, true
	case float32:
		return float64(x), true
	case int:
		return float64(x), true
	case int64:
		return float64(x), true
	case json.Number:
		f, err := x.Float64()
		return f, err == nil
	case string:
		f, err := strconv.ParseFloat(strings.TrimSpace(x), 64)
		return f, err == nil && !math.IsNaN(f) && !math.IsInf(f, 0)
	}
	return 0, false
}

func hashInputs(vals []float64, texts map[int]string) string {
	if len(vals) == 0 {
		return "none"
	}
	var b strings.Builder
	for i, v := range vals {
		if i > 0 {
			b.WriteByte(',')
		}
		b.WriteString(strconv.FormatUint(math.Float64bits(v), 16))
	}
	for i := range vals {
		if text, ok := texts[i]; ok {
			fmt.Fprintf(&b, ";%d=%q", i, text)
		}
	}
	return sha256Hex(b.String())
}

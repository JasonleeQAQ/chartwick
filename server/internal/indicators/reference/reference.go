// Package reference tells what the functions and variables of the script
// language do: the names and parameters come from the engine, the words are
// our own. The editor completes, hints and explains from it.
package reference

import (
	_ "embed"
	"strings"
	"sync"

	"candle/pine"
)

// Item is a function or a variable.
type Item struct {
	Name   string   `json:"name"`
	Kind   string   `json:"kind"`             // "function", "variable" or "constant"
	Type   string   `json:"type,omitempty"`   // what it gives
	Params []string `json:"params,omitempty"` // by place; the last ends in … when it repeats, one with ? may be left out
	Also   []string `json:"also,omitempty"`   // of the form that takes points
	Method string   `json:"method,omitempty"` // type it can be called on: a.push(x)
	EN     string   `json:"en"`
	ZH     string   `json:"zh"`
}

// Words is a text in the languages of the page.
type Words struct {
	EN string `json:"en"`
	ZH string `json:"zh"`
}

// Reference is the answer of GET /api/pine/reference.
type Reference struct {
	Items  []Item           `json:"items"`
	Params map[string]Words `json:"params"`
}

//go:embed functions.txt
var functionText string

//go:embed variables.txt
var variableText string

//go:embed families.txt
var familyText string

//go:embed parts.txt
var partText string

//go:embed params.txt
var paramText string

func rows(text string) [][]string {
	var out [][]string
	for line := range strings.Lines(text) {
		if line = strings.TrimSpace(line); line != "" {
			out = append(out, strings.Split(line, "|"))
		}
	}
	return out
}

func words(text string) map[string]Words {
	out := map[string]Words{}
	for _, r := range rows(text) {
		out[r[0]] = Words{r[1], r[2]}
	}
	return out
}

var objects = map[string]Words{
	"box": {"box", "矩形"}, "label": {"label", "标签"}, "line": {"line", "线"}, "linefill": {"fill", "填充"},
	"polyline": {"polyline", "折线"}, "table": {"table", "表格"}, "chart.point": {"point", "点"},
	"strategy.closedtrades": {"closed trade", "已平仓交易"}, "strategy.opentrades": {"open trade", "未平仓交易"},
}

// Table is the whole reference, made once.
var Table = sync.OnceValue(func() *Reference {
	out := &Reference{Params: words(paramText)}
	funcs, parts := map[string][]string{}, words(partText)
	for _, r := range rows(functionText) {
		funcs[r[0]] = r
	}
	for _, s := range pine.Signatures() {
		it := Item{Name: s.Name, Kind: "function", Params: s.Params, Also: s.Also, Method: s.Method}
		if r := funcs[s.Name]; r != nil {
			it.Type, it.EN, it.ZH = r[1], r[2], r[3]
		} else {
			it.Type, it.EN, it.ZH = member(s.Name, parts)
		}
		out.Items = append(out.Items, it)
	}
	vars := map[string][]string{}
	for _, r := range rows(variableText) {
		vars[r[0]] = r
	}
	families := rows(familyText)
	for _, name := range pine.Variables() {
		it := Item{Name: name, Kind: "variable"}
		r := vars[name]
		if base, percent := strings.CutSuffix(name, "_percent"); r == nil && percent && vars[base] != nil {
			b := vars[base]
			r = []string{name, b[1], strings.TrimSuffix(b[2], ".") + ", in percent.", strings.TrimSuffix(b[3], "。") + "（百分比）。"}
		}
		if r == nil {
			it.Kind = "constant"
			best := ""
			for _, f := range families {
				if strings.HasPrefix(name, f[0]) && len(f[0]) > len(best) {
					best, r = f[0], f
				}
			}
		}
		if r != nil {
			it.Type, it.EN, it.ZH = r[1], r[2], r[3]
		}
		out.Items = append(out.Items, it)
	}
	return out
})

// member describes the functions that come for each part of an object:
// box.set_top, table.cell_set_text, strategy.opentrades.profit.
func member(name string, parts map[string]Words) (typ, en, zh string) {
	dot := strings.LastIndexByte(name, '.')
	if dot < 0 {
		return "", "", ""
	}
	of, ok := objects[name[:dot]]
	if !ok {
		return "", "", ""
	}
	verb := name[dot+1:]
	if verb == "delete" {
		return "void", "Removes the " + of.EN + ".", "删除" + of.ZH + "。"
	}
	if verb == "copy" {
		return name[:dot], "A second " + of.EN + " like it.", "复制出一个相同的" + of.ZH + "。"
	}
	if part, ok := strings.CutPrefix(verb, "cell_set_"); ok {
		w, ok := parts[part]
		if !ok {
			return "", "", ""
		}
		return "void", "Changes the " + w.EN + " of a cell.", "改变单元格的" + w.ZH + "。"
	}
	if part, ok := strings.CutPrefix(verb, "set_"); ok {
		w, ok := parts[part]
		if !ok {
			return "", "", ""
		}
		return "void", "Changes the " + w.EN + " of the " + of.EN + ".", "改变" + of.ZH + "的" + w.ZH + "。"
	}
	part := strings.TrimPrefix(verb, "get_")
	w, ok := parts[part]
	if !ok {
		return "", "", ""
	}
	typ = "float"
	switch {
	case strings.HasSuffix(part, "text"), strings.HasSuffix(part, "_id"), strings.HasSuffix(part, "comment"):
		typ = "string"
	case strings.HasSuffix(part, "index"), strings.HasSuffix(part, "time"), strings.HasPrefix(part, "x"), part == "left", part == "right":
		typ = "int"
	}
	return typ, "The " + w.EN + " of the " + of.EN + ".", of.ZH + "的" + w.ZH + "。"
}

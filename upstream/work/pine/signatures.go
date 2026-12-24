package pine

import (
	"cmp"
	"slices"
)

// Signature is a function scripts can call, for completions and a reference.
type Signature struct {
	Name   string
	Params []string // as they can be named in a call; the last ends in … when it repeats
	Also   []string // of its other form, with points in place of coordinates
	// Method is the type of the first parameter when it can be called on a
	// value of it: a.push(x) for array.push(a, x).
	Method string
}

// Signatures are the functions built in, by name.
func Signatures() []Signature {
	var out []Signature
	add := func(name string, params []string) { out = append(out, Signature{Name: name, Params: params}) }
	on := func(kind, name string, params []string) {
		out = append(out, Signature{Name: kind + "." + name, Params: append([]string{"id"}, params...), Method: kind})
	}
	for n, f := range builtinFuncs {
		add(n, f.params)
	}
	for n, list := range preludeFuncs().funcs {
		var params []string
		for _, p := range list[0].params {
			params = append(params, p.t.text)
		}
		add(n, params)
	}
	for n, params := range requestParams {
		add(n, params)
	}
	for n, op := range arrOps {
		on("array", n, op.params)
	}
	for n, op := range orderOps {
		on("array", n, op.params)
	}
	for n, op := range matOps {
		on("matrix", n, op.params)
	}
	for n, op := range dictOps {
		on("map", n, op.params)
	}
	for kind, methods := range objMethods {
		for n, meth := range methods {
			s := Signature{Name: kind + "." + n, Params: meth.params, Also: meth.byPoint}
			if n != "new" {
				s.Method = kind
			}
			out = append(out, s)
		}
	}
	for n, params := range tileFuncs() {
		s := Signature{Name: n, Params: params}
		if kind, name, _ := tileFunc(n); name != "" && name != "header_cell" {
			s.Method = kind
		}
		out = append(out, s)
	}
	for kind, methods := range footprintMethods {
		for n, params := range methods {
			on(kind, n, params)
		}
	}
	on("array", "join", []string{"separator"})
	on("matrix", "mult", []string{"id2"})
	on("matrix", "sum", []string{"id2"})
	on("matrix", "diff", []string{"id2"})
	add("max_bars_back", []string{"var", "num"})
	add("array.new", []string{"size", "initial_value"})
	add("array.from", []string{"arg…"})
	add("matrix.new", []string{"rows", "columns", "initial_value"})
	add("map.new", nil)
	add("fill", []string{"plot1", "plot2", "color", "title", "editable", "show_last", "fillgaps", "display"})
	add("timestamp", []string{"timezone", "year", "month", "day", "hour", "minute", "second"})
	add("strategy", strategyDeclParams)
	add("library", []string{"title", "overlay", "dynamic_requests"})
	slices.SortFunc(out, func(a, b Signature) int {
		return cmp.Or(cmp.Compare(a.Name, b.Name), cmp.Compare(len(b.Params), len(a.Params)))
	})
	return slices.CompactFunc(out, func(a, b Signature) bool { return a.Name == b.Name })
}

// Variables are the names of the built-in variables and constants.
func Variables() []string {
	var out []string
	for n := range builtinVars {
		out = append(out, n)
	}
	slices.Sort(out)
	return out
}

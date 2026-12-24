package pine

import (
	"slices"
	"strings"
)

// Which conditions are the same on every bar: those made of settings, of the
// symbol and of the timeframe. What stands behind such a one runs on every bar or
// on none, as in type == "EMA" ? ta.ema(x, n) : ta.sma(x, n).

// fixedNames begins names that do not change from bar to bar. The constants are among them.
var fixedNames = []string{"timeframe.", "syminfo.", "format.", "display.", "order.", "color.", "location.", "shape.", "size.", "position.", "plot.",
	"hline.", "currency.", "extend.", "xloc.", "yloc.", "text.", "font.", "alert.", "dayofweek.", "barmerge.", "math.", "scale.", "label.style", "line.style"}

// fixity is found out for the whole script. A name is known by the function it is
// in, "" outside of any, whatever the block.
type fixity struct {
	funcs  map[string]*funcS
	enums  map[string]bool
	known  map[[2]string]bool // the variables there are
	varies map[[2]string]bool // and those that are not the same on every bar
	decls  []fixedDecl
}

type fixedDecl struct {
	in, name string // the function it is in, or whose parameter it is
	from     string // the function x is in
	x        expr
}

func fixityOf(body []stmt, funcs map[string]*funcS) *fixity {
	f := &fixity{funcs: funcs, enums: map[string]bool{}, known: map[[2]string]bool{}, varies: map[[2]string]bool{}}
	f.gather("", body)
	for more := true; more; {
		more = false
		for _, d := range f.decls {
			if k := [2]string{d.in, d.name}; !f.varies[k] && !f.fixed(d.from, d.x) {
				f.varies[k], more = true, true
			}
		}
	}
	return f
}

func (f *fixity) gather(in string, body any) {
	visit(body, func(n any) {
		moves := func(names ...string) {
			for _, name := range names {
				f.known[[2]string{in, name}], f.varies[[2]string{in, name}] = true, true
			}
		}
		switch n := n.(type) {
		case *enumS:
			f.enums[n.name] = true
		case *declS:
			f.known[[2]string{in, n.name}] = true
			f.decls = append(f.decls, fixedDecl{in, n.name, in, n.x})
		case *tupleDeclS:
			for _, t := range n.names {
				moves(t.text)
			}
		case *assignS:
			if k := [2]string{in, n.name}; f.known[k] {
				f.varies[k] = true
			} else {
				f.varies[[2]string{"", n.name}] = true
			}
		case *forS:
			moves(n.v)
		case *forInS:
			moves(n.idx, n.v)
		case *callX:
			fn := f.funcs[n.fn]
			if fn == nil {
				return
			}
			for i, a := range n.args {
				if at := slices.IndexFunc(fn.params, func(p paramX) bool { return p.t.text == a.name }); at >= 0 {
					i = at
				}
				if i < len(fn.params) {
					f.decls = append(f.decls, fixedDecl{fn.name, fn.params[i].t.text, in, a.x})
				}
			}
			if n.recv != nil && len(fn.params) > 0 {
				f.varies[[2]string{fn.name, fn.params[0].t.text}] = true
			}
		}
	})
	if list, ok := body.([]stmt); ok && in == "" {
		for _, st := range list {
			if fn, ok := st.(*funcS); ok {
				for _, p := range fn.params {
					f.known[[2]string{fn.name, p.t.text}] = true
				}
				f.gather(fn.name, fn.body)
			}
		}
	}
}

// fixed is whether x, in the function in, is the same on every bar.
func (f *fixity) fixed(in string, x expr) bool {
	ok := true
	visit(x, func(n any) {
		switch n := n.(type) {
		case *nameRef:
			ok = ok && f.fixedName(in, n.t.text)
		case *callX:
			ok = ok && n.recv == nil && f.funcs[n.fn] == nil && (n.fn == "input" || n.fn == "na" || n.fn == "nz" || n.fn == "int" || n.fn == "float" || n.fn == "bool" ||
				strings.HasPrefix(n.fn, "input.") || strings.HasPrefix(n.fn, "str.") || strings.HasPrefix(n.fn, "math.") && n.fn != "math.random" && n.fn != "math.sum" ||
				strings.HasPrefix(n.fn, "timeframe.") && n.fn != "timeframe.change")
			if n.fn == "input.source" {
				ok = false
			}
		case *indexX, *ifX, *switchX, *loopX, *fieldX:
			ok = false
		}
	})
	return ok
}

func (f *fixity) fixedName(in, name string) bool {
	head, _, dotted := strings.Cut(name, ".")
	for _, k := range [][2]string{{in, head}, {"", head}} {
		if f.known[k] {
			return !dotted && !f.varies[k]
		}
	}
	return f.enums[head] || slices.ContainsFunc(fixedNames, func(p string) bool { return strings.HasPrefix(name, p) })
}

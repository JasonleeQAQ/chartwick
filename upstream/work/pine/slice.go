package pine

import (
	"maps"
	"slices"
	"strings"
)

// A request's expression is worked out on other bars than the script's, and
// so is all it is made of: src = close > open ? high : low above it gives,
// in request.security(…, src), what it would on those bars. The expression
// is therefore compiled as a script of its own together with a copy of the
// statements before it that what it reads comes from: those that declare a
// variable it names, assign it or change what it holds, and what they name
// in turn. What is the same on every bar, an input and what is made of
// inputs, is read of the script around instead, and so is a loop's counter.

// recast finds and compiles those statements.
type recast struct {
	c, cc   *compiler // the script's compiler, and the expression's
	parts   map[*scope]*recastScope
	seen    map[*funcS]bool
	poison  bool
	outside bool // it names a plot, or the like, which no other bars have
	caps    []cx // what is read of the script around that is not the same on every bar
}

type recastScope struct {
	sc     *scope
	names  map[string]*variable
	picked map[int]bool // of sc.body
	mirror *scope
}

// slice compiles into cc what x, an expression in sc of c, is made of, and
// gives the scope to compile it in.
func (c *compiler) slice(cc *compiler, xs []expr, sc *scope) (*scope, *recast, error) {
	r := &recast{c: c, cc: cc, parts: map[*scope]*recastScope{}, seen: map[*funcS]bool{}}
	for _, x := range xs {
		walk(x, func(n string) { r.name(n, sc) })
	}
	switch {
	case r.poison:
		return nil, nil, errPoison
	case r.outside:
		return nil, nil, errAt(xs[0].at(), "request.security 的表达式里不能用 plot() 或 hline() 的结果")
	}
	parts := slices.SortedFunc(maps.Values(r.parts), func(a, b *recastScope) int { return int(a.sc.id - b.sc.id) })
	for _, p := range parts {
		if err := r.build(p); err != nil {
			return nil, nil, err
		}
	}
	return r.mirror(sc), r, nil
}

func (r *recast) part(sc *scope) *recastScope {
	p := r.parts[sc]
	if p == nil {
		p = &recastScope{sc: sc, names: map[string]*variable{}, picked: map[int]bool{}}
		r.parts[sc] = p
	}
	return p
}

// name follows the name n, of a variable or a function, as p.x or a.push,
// written in sc.
func (r *recast) name(n string, sc *scope) {
	head, _, _ := strings.Cut(n, ".")
	for s := sc; s != nil; s = s.parent {
		if v, ok := s.vars[head]; ok {
			r.take(s, head, v)
			break
		}
	}
	mod := sc.mod
	if mod.prelude {
		return
	}
	fs := slices.Concat(mod.funcs[n], mod.methods[n[strings.LastIndexByte(n, '.')+1:]])
	for _, f := range fs {
		if !r.seen[f] {
			r.seen[f] = true
			glob := r.c.glob(f.mod)
			for _, p := range f.params {
				if p.def != nil {
					walk(p.def, func(n string) { r.name(n, glob) })
				}
			}
			walk(f.body, func(n string) { r.name(n, glob) })
		}
	}
}

// take notes that name, v of the scope s, is needed.
func (r *recast) take(s *scope, name string, v *variable) {
	p := r.part(s)
	if _, ok := p.names[name]; ok {
		return
	}
	p.names[name] = v
	r.poison = r.poison || v.bad
	if v.konst == nil && (v.k == kPlot || v.k == kHline) {
		r.outside = true
	}
	if v.given() {
		return
	}
	for _, a := range s.params {
		if a.t.text == name && a.x != nil {
			walk(a.x, func(n string) { r.name(n, a.sc) })
		}
	}
	for i, st := range s.body[:s.at] {
		if !p.picked[i] && r.touches(st, name, s) {
			p.picked[i] = true
			walk(st, func(n string) { r.name(n, s) })
			for _, n := range declares(st) {
				if v := s.vars[n]; v != nil {
					r.take(s, n, v)
				}
			}
		}
	}
}

// given is whether v is read of the script around.
func (v *variable) given() bool {
	return v.konst != nil || v.simple || v.hasInputSrc || v.counter
}

// declares are the variables st declares where it stands.
func declares(st stmt) []string {
	switch st := st.(type) {
	case *declS:
		return []string{st.name}
	case *tupleDeclS:
		var out []string
		for _, n := range st.names {
			if n.text != "_" {
				out = append(out, n.text)
			}
		}
		return out
	}
	return nil
}

// touches is whether st declares name, assigns it or changes what it holds.
func (r *recast) touches(st stmt, name string, sc *scope) bool {
	if slices.Contains(declares(st), name) {
		return true
	}
	found := false
	visit(st, func(node any) {
		switch n := node.(type) {
		case *assignS:
			head, _, _ := strings.Cut(n.name, ".")
			found = found || head == name
		case *assignFieldS:
			found = found || rootName(n.recv) == name
		case *callX:
			found = found || r.changes(n, name, sc)
		}
	})
	return found
}

// changers are the methods that change the array, the matrix or the map
// they are called on.
var changers = func() map[string]bool {
	out := map[string]bool{}
	for _, n := range strings.Fields(`push unshift insert set fill remove pop shift clear reverse sort concat put put_all
		add_row add_col remove_row remove_col reshape swap_rows swap_columns`) {
		out[n] = true
	}
	return out
}()

// changes is whether the call x may change what name, a variable, holds: a
// method of its that does, or a function of the script's own it is given to.
func (r *recast) changes(x *callX, name string, sc *scope) bool {
	i := strings.LastIndexByte(x.fn, '.')
	fn := x.fn[i+1:]
	mine := len(sc.mod.funcs[x.fn]) > 0 || len(sc.mod.methods[fn]) > 0 || sc.mod.imports[strings.SplitN(x.fn, ".", 2)[0]] != nil
	if !mine && !changers[fn] {
		return false
	}
	if head, _, _ := strings.Cut(x.fn, "."); head == name && i > 0 || x.recv != nil && rootName(x.recv) == name {
		return true
	}
	for k, a := range x.args {
		if (mine || k == 0) && rootName(a.x) == name {
			return true
		}
	}
	return false
}

// rootName is the variable x starts from, as a of a.b.first(), "" for none.
func rootName(x expr) string {
	for {
		switch n := x.(type) {
		case *nameRef:
			head, _, _ := strings.Cut(n.t.text, ".")
			return head
		case *fieldX:
			x = n.x
		case *indexX:
			x = n.x
		case *callX:
			if n.recv == nil {
				head, _, ok := strings.Cut(n.fn, ".")
				if !ok {
					return ""
				}
				return head
			}
			x = n.recv
		default:
			return ""
		}
	}
}

// mirror is the scope of cc's that stands for sc of c.
func (r *recast) mirror(sc *scope) *scope {
	if sc.parent == nil {
		return r.cc.glob(sc.mod)
	}
	p := r.part(sc)
	if p.mirror == nil {
		p.mirror = newScope(r.mirror(sc.parent))
	}
	return p.mirror
}

func (r *recast) build(p *recastScope) error {
	to, cc := r.mirror(p.sc), r.cc
	defer cc.enter(p.sc.mod)()
	names := slices.Sorted(maps.Keys(p.names))
	for _, n := range names {
		if v := p.names[n]; v.given() && to.vars[n] == nil {
			to.vars[n] = r.read(v)
		}
	}
	for _, a := range p.sc.params {
		n := a.t.text
		if v := p.names[n]; v == nil || v.given() || a.x == nil || to.vars[n] != nil {
			continue
		}
		leave := cc.enter(a.sc.mod)
		v, err := cc.expr(a.x, r.mirror(a.sc))
		leave()
		if err != nil {
			return err
		}
		if a.typ != "" {
			if v, err = cc.as(v, a.typ, n, a.x.at()); err != nil {
				return err
			}
		}
		to.params = append(to.params, a)
		if f := cc.bind(to, n, v); !f.idle() {
			cc.preRun = append(cc.preRun, f)
		}
	}
	for _, i := range slices.Sorted(maps.Keys(p.picked)) {
		st := p.sc.body[i]
		f, err := cc.stmt(st, to)
		if err != nil {
			return err
		}
		to.body = append(to.body, st)
		to.at = len(to.body)
		if !f.idle() {
			f.pos = cc.pos(st)
			cc.preRun = append(cc.preRun, f)
		}
	}
	return nil
}

// bind declares name in sc as v, worked out by the statement it gives, if any.
func (c *compiler) bind(sc *scope, name string, v cx) instr {
	switch v.k {
	case kStr:
		slot := c.newStr()
		sc.vars[name] = &variable{k: kStr, slot: slot, simple: v.simple, tok: v.tok, local: true}
		text := v.s
		return does(func(m *Machine) { m.str[slot] = text(m) })
	case kFloat:
		slot := c.newLocal(false)
		sc.vars[name] = &variable{k: kFloat, slot: slot, simple: v.simple, ref: v.ref, tok: v.tok, local: true}
		return puts(slot, v)
	}
	sc.vars[name] = &variable{bad: true}
	return instr{}
}

// read is v, of the script around, as the expression's code reads it: from
// the machine around.
func (r *recast) read(v *variable) *variable {
	out := &variable{k: v.k, simple: v.simple, ref: v.ref, tok: v.tok}
	if v.hasInputSrc {
		j := v.inputSrc
		x := numX(func(m *Machine) float64 { return m.inputSource(j, m.i) })
		x.hist = func(m *Machine, k int) float64 {
			if k > m.i {
				return nan
			}
			return m.inputSource(j, m.i-k)
		}
		out.konst, out.hasInputSrc, out.inputSrc, out.simple = &x, true, j, false
		return out
	}
	if v.konst != nil && v.konst.konst {
		out.konst = v.konst
		return out
	}
	of := r.c.valueOf(v)
	x := of
	x.konst, x.hist, x.histSlot, x.fast = false, nil, 0, fast{} // its registers are not those of the expression's machine
	if v.k == kStr {
		x.s = func(m *Machine) string { return of.s(m.parent) }
	} else {
		x.f = func(m *Machine) float64 { return of.f(m.parent) }
	}
	if !v.simple {
		r.caps = append(r.caps, of)
	}
	out.konst = &x
	return out
}

// walk calls f with each name in node, a statement, an expression or a list
// of statements: variables', as they are written, and functions'.
func walk(node any, f func(name string)) {
	visit(node, func(node any) {
		switch n := node.(type) {
		case *nameRef:
			f(n.t.text)
		case *callX:
			f(n.fn)
		case *assignS:
			f(n.name)
		}
	})
}

// visit calls f with node and each statement and expression in it.
func visit(node any, f func(node any)) {
	xs := func(list ...expr) {
		for _, x := range list {
			if x != nil {
				visit(x, f)
			}
		}
	}
	body := func(list []stmt) {
		for _, st := range list {
			visit(st, f)
		}
	}
	if list, ok := node.([]stmt); ok {
		body(list)
		return
	}
	f(node)
	switch n := node.(type) {
	case *callX:
		xs(n.recv)
		for _, a := range n.args {
			xs(a.x)
		}
	case *indexX:
		xs(n.x, n.off)
	case *unaryX:
		xs(n.x)
	case *binaryX:
		xs(n.l, n.r)
	case *ternaryX:
		xs(n.c, n.a, n.b)
	case *tupleX:
		xs(n.xs...)
	case *ifX:
		xs(n.conds...)
		for _, b := range n.blocks {
			body(b)
		}
		body(n.els)
	case *switchX:
		xs(n.subject)
		for _, cs := range n.cases {
			xs(cs.match)
			body(cs.body)
		}
	case *fieldX:
		xs(n.x)
	case *loopX:
		visit(n.s, f)
	case *declS:
		xs(n.x)
	case *tupleDeclS:
		xs(n.x)
	case *assignS:
		xs(n.x)
	case *assignFieldS:
		xs(n.recv, n.x)
	case *exprS:
		xs(n.x)
	case *forS:
		xs(n.from, n.to, n.by)
		body(n.body)
	case *forInS:
		xs(n.arr)
		body(n.body)
	case *whileS:
		xs(n.cond)
		body(n.body)
	case *onceS:
		xs(n.cond)
		body(n.body)
	}
}

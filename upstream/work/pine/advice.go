package pine

import (
	"slices"
	"strings"
)

// What a script that compiles is told all the same. Most of it does not compile
// elsewhere, or gives another result than the one who wrote it may think. It
// runs here as it always has, so none of this is an error.

// adviser goes through the script itself, without the libraries it imports.
type adviser struct {
	c     *compiler
	funcs map[string]*funcS
	past  map[*funcS]bool // whether a function looks back at bars before; there while it is found out
	names []map[string]bool
	in    *funcS // the function gone through
	fix   *fixity
	lines map[[2]string]int // the inputs with a title so far, by the group and the line they share
}

func (c *compiler) advise(body []stmt) {
	a := &adviser{c: c, funcs: map[string]*funcS{}, past: map[*funcS]bool{}, lines: map[[2]string]int{}}
	for _, st := range body {
		if f, ok := st.(*funcS); ok && (!f.method || a.funcs[f.name] == nil) {
			a.funcs[f.name] = f
		}
	}
	a.fix = fixityOf(body, a.funcs)
	a.block(body, false)
}

// input looks at one that shares its line in the settings: only behind a single
// title do its fields stand where those of the other lines do.
func (a *adviser) input(x *callX) {
	i, ok := a.c.inputAt[x.t.start]
	if !ok {
		return
	}
	in := a.c.s.Inputs[i]
	if in.Inline == "" || in.Title == "" {
		return
	}
	line := [2]string{in.Group, in.Inline}
	if a.lines[line]++; a.lines[line] == 2 {
		a.c.warn(x.t, "设置里 inline 为 %q 的这一行有几个输入各有标题，和其他行对不齐：标题只给第一个，其余写 title = \"\"", in.Inline)
	}
}

// moves is whether x can change from bar to bar.
func (a *adviser) moves(x expr) bool {
	in := ""
	if a.in != nil {
		in = a.in.name
	}
	return !a.fix.fixed(in, x)
}

// looksBack is whether the function fn works on what it was given on the bars
// before.
func (a *adviser) looksBack(fn string) bool {
	if f := a.funcs[fn]; f != nil {
		if known, ok := a.past[f]; ok {
			return known
		}
		a.past[f] = false
		found := false
		own := map[string]bool{} // what is of the call: the past of all else is that of every bar
		for _, p := range f.params {
			own[p.t.text] = true
		}
		visit(f.body, func(n any) {
			switch n := n.(type) {
			case *declS:
				own[n.name] = true
			case *tupleDeclS:
				for _, t := range n.names {
					own[t.text] = true
				}
			}
		})
		visit(f.body, func(n any) {
			switch n := n.(type) {
			case *indexX:
				if x, ok := n.x.(*nameRef); ok && !own[x.t.text] {
					return
				}
				found = found || !isNumber(n.off, "0")
			case *callX:
				found = found || a.looksBack(n.fn)
			}
		})
		a.past[f] = found
		return found
	}
	if a.c.mod.version < 5 && !strings.Contains(fn, ".") {
		fn = "ta." + fn
	}
	return strings.HasPrefix(fn, "ta.") && (builtinFuncs[fn] != nil || len(preludeFuncs().funcs[fn]) > 0)
}

func isNumber(x expr, text string) bool {
	n, ok := x.(*numLit)
	return ok && n.t.text == text
}

func (a *adviser) block(body []stmt, sometimes bool) {
	a.names = append(a.names, map[string]bool{})
	for _, st := range body {
		a.stmt(st, sometimes)
	}
	a.names = a.names[:len(a.names)-1]
}

func (a *adviser) own(name string) { a.names[len(a.names)-1][name] = true }

// stmt goes through st; sometimes is whether it does not run once on each bar.
func (a *adviser) stmt(st stmt, sometimes bool) {
	c := a.c
	switch st := st.(type) {
	case *declS:
		if _, na := st.x.(*naLit); na && st.typ == "" && c.mod.version >= 4 {
			c.warn(st.t, "%s = na 看不出是哪一类，别处不能编译：前面写上类型，如 float %s = na", st.name, st.name)
		}
		a.expr(st.x, sometimes)
		a.own(st.name)
		if st.fixed {
			a.names[len(a.names)-1][" const "+st.name] = true
		}
	case *tupleDeclS:
		a.expr(st.x, sometimes)
		for _, n := range st.names {
			a.own(n.text)
		}
	case *assignS:
		a.assigned(st)
		a.expr(st.x, sometimes)
	case *assignFieldS:
		a.expr(st.recv, sometimes)
		a.expr(st.x, sometimes)
	case *exprS:
		a.expr(st.x, sometimes)
	case *forS:
		for _, x := range []expr{st.from, st.to, st.by} {
			a.expr(x, sometimes)
		}
		a.block(st.body, true)
	case *forInS:
		a.expr(st.arr, sometimes)
		a.block(st.body, true)
	case *whileS:
		a.expr(st.cond, true)
		a.block(st.body, true)
	case *onceS:
		a.expr(st.cond, sometimes)
		a.block(st.body, true)
	case *funcS:
		outer := a.names
		a.names, a.in = []map[string]bool{{}}, st
		for _, p := range st.params {
			a.expr(p.def, false)
		}
		a.block(st.body, false)
		a.names, a.in = outer, nil
	case *enumS:
		var titles []string
		for _, f := range st.fields {
			title := f.title
			if title == "" {
				title = f.t.text
			}
			if slices.Contains(titles, title) {
				c.warn(f.t, "enum %s 里有两个成员都叫 %q，别处不能编译", st.name, title)
			}
			titles = append(titles, title)
		}
	}
}

func (a *adviser) assigned(st *assignS) {
	name, _, isField := strings.Cut(st.name, ".")
	if isField {
		return
	}
	for i := len(a.names) - 1; i >= 0; i-- {
		if a.names[i][name] {
			if a.names[i][" const "+name] {
				a.c.warn(st.t, "%s 声明成了 const，别处不能再改它的值", name)
			}
			return
		}
	}
	if a.in == nil {
		return
	}
	for _, p := range a.in.params {
		if p.t.text == name {
			a.c.warn(st.t, "函数 %s 改了自己的参数 %s，别处不能编译：先放进另一个变量", a.in.name, name)
			return
		}
	}
	a.c.warn(st.t, "函数 %s 改了外面的变量 %s，别处不能编译：让函数返回新值，或放进数组、对象的字段", a.in.name, name)
}

func (a *adviser) expr(x expr, sometimes bool) {
	switch x := x.(type) {
	case *callX:
		if sometimes && a.looksBack(x.fn) {
			a.c.warn(x.t, "%s 要用之前 K 线上的值，这里不是每根 K 线都恰好算一次，它只看得到算过的那些：放到最外层算好再用", x.fn)
		}
		a.input(x)
		a.expr(x.recv, sometimes)
		for _, arg := range x.args {
			a.expr(arg.x, sometimes)
		}
	case *indexX:
		a.expr(x.x, sometimes)
		a.expr(x.off, sometimes)
	case *unaryX:
		a.expr(x.x, sometimes)
	case *binaryX:
		a.expr(x.l, sometimes)
		a.expr(x.r, sometimes || (x.op == "and" || x.op == "or") && a.c.mod.lazy() && a.moves(x.l))
	case *ternaryX:
		a.expr(x.c, sometimes)
		sometimes = sometimes || a.moves(x.c)
		a.expr(x.a, sometimes)
		a.expr(x.b, sometimes)
	case *tupleX:
		for _, x := range x.xs {
			a.expr(x, sometimes)
		}
	case *ifX:
		for i, cond := range x.conds {
			a.expr(cond, sometimes)
			sometimes = sometimes || a.moves(cond)
			a.block(x.blocks[i], sometimes)
		}
		a.block(x.els, sometimes)
	case *switchX:
		a.expr(x.subject, sometimes)
		sometimes = sometimes || x.subject != nil && a.moves(x.subject)
		for _, cs := range x.cases {
			a.expr(cs.match, sometimes)
			sometimes = sometimes || cs.match != nil && a.moves(cs.match)
			a.block(cs.body, sometimes)
		}
	case *fieldX:
		a.expr(x.x, sometimes)
	case *loopX:
		a.stmt(x.s, sometimes)
	}
}

// adviseBool is for a number where version 6 asks for true or false.
func (c *compiler) adviseBool(v cx, t token) {
	if c.mod.version >= 6 && c.mod.path == "" && !c.mod.prelude && (v.num == "int" || v.num == "float") && v.lit != "bool" {
		c.warn(t, "版本 6 的条件要是 bool，这里是 %s，别处不能编译：写成 x != 0 或 bool(x)", v.num)
	}
}

package pine

import (
	"slices"
	"strings"
)

// Types of the script's own: type name, its fields below it. name.new(…)
// makes an object of one; a variable holding it holds its id, as for a
// drawing, and p.price reads a field of it, p.price := x sets it. An
// object lives while a var reaches it, through the objects and the arrays
// that var holds (see sweep). Methods, method name(pivot this, …) =>, are
// functions called on their first parameter, as p.name(…).

// udt is a type of the script's own.
type udt struct {
	id         string // the name refs have it by: see typeName
	name       string
	fields     []*udtField
	nums, strs int  // how many of its fields hold numbers, and how many text
	defined    bool // its type statement has compiled: new can give its fields' defaults
	exported   bool
	bad        bool // its type statement did not compile
	varip      bool // it has a varip field
}

// udtField is a field: what its values are, where an object keeps it, and
// what it holds when new is not given it.
type udtField struct {
	name string
	ref
	str bool // text; else a number
	at  int  // its place among the numbers, or the texts
	def cx

	varip bool // it keeps its value through the updates of a bar
}

func (u *udt) field(name string) *udtField {
	for _, f := range u.fields {
		if f.name == name {
			return f
		}
	}
	return nil
}

// inst is an object of a type of the script's own: its fields' values.
type inst struct {
	t    *udt
	nums []float64
	strs []string
}

func (m *Machine) addInst(o inst) float64 {
	id := m.newID()
	m.obj.udts.add(id, o, 0)
	m.hasMore(1, o.bytes())
	return float64(id)
}

// declareType lays out the fields of the type st defines, before any
// code compiles: a field can be of a type defined below.
func (c *compiler) declareType(st *typeS) error {
	u := c.mod.types[st.name]
	for _, fd := range st.fields {
		if u.field(fd.t.text) != nil {
			return errAt(fd.t, "字段 %s 重复了", fd.t.text)
		}
		r, str, err := c.typeRef(fd.typ, fd.t)
		if err != nil {
			return err
		}
		f := &udtField{name: fd.t.text, ref: r, str: str, varip: fd.varip}
		if fd.varip {
			u.varip, c.s.varipFields = true, true
		}
		if str {
			f.at, u.strs = u.strs, u.strs+1
		} else {
			f.at, u.nums = u.nums, u.nums+1
		}
		u.fields = append(u.fields, f)
	}
	return nil
}

// defineType compiles the defaults of st's fields where st stands, in sc:
// as int barIndex = bar_index, they are worked out as new runs.
func (c *compiler) defineType(st *typeS, sc *scope) error {
	u := c.mod.types[st.name]
	if u.defined {
		return nil
	}
	for i, fd := range st.fields {
		f := u.fields[i]
		switch {
		case fd.def != nil:
			v, err := c.expr(fd.def, sc)
			if err != nil {
				return err
			}
			if f.def, err = fit(f, v, fd.def.at()); err != nil {
				return err
			}
		case f.str:
			f.def = naStrX
		case fd.typ == "bool": // false, as version 6 has it
			f.def = konstX(0)
		default:
			f.def = naX
		}
	}
	u.defined = true
	return nil
}

// fit is v as the field f takes it, or why f cannot.
func fit(f *udtField, v cx, t token) (cx, error) {
	switch {
	case f.str && isNaX(v):
		return naStrX, nil
	case f.str && v.k != kStr:
		return cx{}, errAt(t, "字段 %s 要是文字", f.name)
	case !f.str && v.k != kFloat:
		return cx{}, errAt(t, "字段 %s 要是数值", f.name)
	case !f.str && fitOf(f.ref, false, v) == fitNone && !(f.num == "int" && v.num == "float"):
		return cx{}, errAt(t, "字段 %s 是 %s，给的是 %s", f.name, refText(f.ref), valueText(v))
	}
	return v, nil
}

// fields compiles recv.path, as p.price or set.settings.htf: the fields of
// objects of the script's own types, or of chart.points.
func (c *compiler) fields(recv cx, path string, t token) (cx, error) {
	for _, name := range strings.Split(path, ".") {
		var err error
		if recv, err = c.field(recv, name, t); err != nil {
			return cx{}, err
		}
	}
	return recv, nil
}

func (c *compiler) field(recv cx, name string, t token) (cx, error) {
	u := c.types[recv.obj]
	if recv.k != kFloat || recv.held() || u == nil {
		get := pointFields[name]
		if get == nil || recv.k != kFloat || recv.held() || recv.obj != "" && recv.obj != objPoint || recv.num != "" {
			return cx{}, errAt(t, "%s 没有字段 %s", valueText(recv), name)
		}
		id := recv.f
		return typed(numX(func(m *Machine) float64 {
			if p, ok := m.obj.points.get(id(m)); ok {
				return get(p)
			}
			return nan
		}), map[bool]string{true: "float", false: "int"}[name == "price"]), nil
	}
	f := u.field(name)
	if f == nil {
		return cx{}, errAt(t, "%s 没有字段 %s", u.name, name)
	}
	id := recv.f
	if f.str {
		return cx{k: kStr, s: func(m *Machine) string {
			if o, ok := m.obj.udts.get(id(m)); ok {
				return o.strs[f.at]
			}
			return naStr
		}}, nil
	}
	of := c.operand(recv)
	out := numX(func(m *Machine) float64 {
		if o, ok := m.obj.udts.get(of.get(m)); ok {
			return o.nums[f.at]
		}
		return nan
	})
	out.ref = f.ref
	return out, nil
}

// assignField compiles head.path := x, and += and the others: a field of
// an object set. Of na, nothing is.
func (c *compiler) assignField(st *assignS, head, path string, sc *scope) (func(*Machine), error) {
	recv, err := c.name(token{kind: tkIdent, text: head, start: st.t.start, end: st.t.start + len(head)}, sc)
	if err != nil {
		return nil, err
	}
	name := path
	if i := strings.LastIndexByte(path, '.'); i >= 0 {
		if recv, err = c.fields(recv, path[:i], st.t); err != nil {
			return nil, err
		}
		name = path[i+1:]
	}
	return c.setField(recv, name, st.op, st.x, st.t, sc)
}

// setField compiles recv.name op x, op := or += and the like.
func (c *compiler) setField(recv cx, name, op string, x expr, t token, sc *scope) (func(*Machine), error) {
	u := c.types[recv.obj]
	if u == nil || recv.k != kFloat || recv.held() {
		if recv.obj == objPoint && pointFields[name] != nil && op == ":=" {
			return c.setPoint(recv, name, x, t, sc)
		}
		return nil, errAt(t, "Chartwick 只能给自定义类型（type）的字段赋值")
	}
	f := u.field(name)
	if f == nil {
		return nil, errAt(t, "%s 没有字段 %s", u.name, name)
	}
	v, err := c.value(x, sc)
	if err != nil {
		return nil, err
	}
	if v, err = fit(f, v, t); err != nil {
		return nil, err
	}
	id := recv.f
	if f.str {
		if op != ":=" && op != "+=" {
			return nil, errAt(t, "文字只能用 := 和 +=")
		}
		add := op == "+="
		return func(m *Machine) {
			s := v.s(m)
			h := id(m)
			if o, ok := m.obj.udts.editable(h); ok {
				if add {
					s = m.concat(o.strs[f.at], s)
				}
				o.strs[f.at] = s
			} else {
				m.naField(name)
			}
		}, nil
	}
	if f.held() && op != ":=" {
		return nil, errAt(t, "%s 是 %s，只能用 := 换成另一个", name, refText(f.ref))
	}
	do := arith(op[:1])
	return func(m *Machine) {
		x := v.f(m)
		h := id(m)
		if o, ok := m.obj.udts.editable(h); ok {
			if do != nil {
				x = do(o.nums[f.at], x)
			}
			o.nums[f.at] = x
		} else {
			m.naField(name)
		}
	}, nil
}

// naField stops the script for a field set of no object.
func (m *Machine) naField(name string) {
	m.runErr("对象是 na，不能给它的字段 %s 赋值", name)
}

// setPoint compiles p.price := x of a chart.point.
func (c *compiler) setPoint(recv cx, name string, x expr, t token, sc *scope) (func(*Machine), error) {
	v, err := c.value(x, sc)
	if err != nil {
		return nil, err
	}
	if v.k != kFloat {
		return nil, errAt(t, "字段 %s 要是数值", name)
	}
	id := recv.f
	return func(m *Machine) {
		x := v.f(m)
		m.obj.points.set(id(m), func(p *point) {
			switch name {
			case "index":
				p.index = x
			case "time":
				p.time = x
			default:
				p.price = x
			}
		})
	}, nil
}

func cloneInst(v inst) inst { v.nums, v.strs = slices.Clone(v.nums), slices.Clone(v.strs); return v }

// udtCall compiles u.new(…) and u.copy(p), or, of recv, an object of u,
// recv.copy().
func (c *compiler) udtCall(u *udt, name string, recv *cx, x *callX, sc *scope) (cx, error) {
	switch {
	case name == "new" && recv == nil:
		return c.udtNew(u, x, sc)
	case name == "copy":
		var params []string
		if recv == nil {
			params = []string{"object"}
		}
		a, err := c.args(x, params, sc)
		if err != nil {
			return cx{}, err
		}
		if recv != nil {
			a = []cx{*recv}
		}
		if err := need(x, a, []string{"object"}, "object"); err != nil {
			return cx{}, err
		}
		id := a[0].f
		c.s.objects, c.s.udts = true, true
		return objX(u.id, func(m *Machine) float64 {
			o, ok := m.obj.udts.get(id(m))
			if !ok {
				return nan
			}
			o.nums, o.strs = slices.Clone(o.nums), slices.Clone(o.strs)
			return m.addInst(o)
		}), nil
	}
	return cx{}, c.noFunc(x.t, u.name+"."+name)
}

func (c *compiler) udtNew(u *udt, x *callX, sc *scope) (cx, error) {
	if !u.defined {
		return cx{}, errAt(x.t, "类型 %s 要先定义再用", u.name)
	}
	params := make([]string, len(u.fields))
	for i, f := range u.fields {
		params[i] = f.name
	}
	a, err := c.args(x, params, sc)
	if err != nil {
		return cx{}, err
	}
	for i, f := range u.fields {
		if !given(a[i]) {
			a[i] = f.def
		} else if a[i], err = fit(f, a[i], a[i].tok); err != nil {
			return cx{}, err
		}
	}
	c.s.objects, c.s.udts = true, true
	return objX(u.id, func(m *Machine) float64 {
		o := inst{t: u, nums: make([]float64, u.nums), strs: make([]string, u.strs)}
		for i, f := range u.fields {
			if f.str {
				o.strs[f.at] = a[i].s(m)
			} else {
				o.nums[f.at] = a[i].f(m)
			}
		}
		return m.addInst(o)
	}), nil
}

// takes reports whether the method f can be called on recv with x's
// arguments: it is given no more than it takes, and those it has no default
// for.
func (c *compiler) takes(f *funcS, recv cx, x *callX) bool {
	if len(f.params) == 0 {
		return false
	}
	leave := c.enter(f.mod)
	r, str, err := c.typeRef(f.params[0].typ, token{})
	leave()
	if err != nil || fitOf(r, str, recv) == fitNone && !(r.num == "float" && recv.num == "int") {
		return false
	}
	params := f.params[1:]
	if len(x.args) > len(params) {
		return false
	}
	byPlace, named := 0, map[string]bool{}
	for _, a := range x.args {
		if a.name == "" {
			byPlace++
		} else {
			named[a.name] = true
		}
	}
	for i, p := range params {
		if p.def == nil && i >= byPlace && !named[p.t.text] {
			return false
		}
	}
	return true
}

package pine

import (
	"math"
	"slices"
)

// An array, a map or an object a request gives is made on another machine,
// and goes on changing there. What the script gets is a copy of it as it was
// on the bar asked for: kept apart from any machine, then made anew on the
// script's.

type frozen struct {
	nums       []float64
	texts      []string // what the numbers stand for, when they are text
	kids       []*frozen
	keys       *frozen // a map's, its values in the others
	rows, cols int     // a matrix's
	of         *udt
	point      point
}

const maxNested = 32

func (m *Machine) freezeAll(vals []float64, t string, depth int) *frozen {
	out := &frozen{}
	m.chargeArray(len(vals))
	r := refOf(t)
	switch {
	case t == "string":
		out.texts = make([]string, len(vals))
		for i, v := range vals {
			out.texts[i] = m.unbox(v)
		}
	case r.obj != "" && !r.isEnum():
		out.kids = make([]*frozen, len(vals))
		for i, v := range vals {
			out.kids[i] = m.freeze(v, r, depth+1)
		}
	default:
		out.nums = slices.Clone(vals)
	}
	return out
}

// freeze is a copy of what v, of the kind r, refers to; nil for na.
func (m *Machine) freeze(v float64, r ref, depth int) *frozen {
	if math.IsNaN(v) {
		return nil
	}
	if depth > maxNested {
		m.runErr("request.security 给的对象一层套一层，太深了")
	}
	switch {
	case r.arr:
		return m.freezeAll(m.array(v), r.elem, depth)
	case r.mat:
		x := m.matrix(v)
		out := m.freezeAll(x.v, r.elem, depth)
		out.rows, out.cols = x.rows, x.cols
		return out
	case r.dict:
		keys, vals := m.dict(v).pairs()
		out := m.freezeAll(vals, r.elem, depth)
		out.keys = m.freezeAll(keys, r.key, depth)
		return out
	}
	if p, ok := m.obj.points.get(v); ok {
		return &frozen{point: p}
	}
	o, ok := m.obj.udts.get(v)
	if !ok {
		return nil
	}
	m.chargeArray(len(o.nums) + len(o.strs))
	out := &frozen{of: o.t, nums: slices.Clone(o.nums), texts: slices.Clone(o.strs), kids: make([]*frozen, len(o.nums))}
	for _, f := range o.t.fields {
		if !f.str && refers(f.ref) {
			out.kids[f.at] = m.freeze(o.nums[f.at], f.ref, depth+1)
		}
	}
	return out
}

// refers is whether a number of the kind r is an id.
func refers(r ref) bool { return r.held() || r.obj != "" && !r.isEnum() }

func (m *Machine) thawAll(x *frozen, t string) []float64 {
	switch {
	case x.texts != nil:
		out := make([]float64, len(x.texts))
		for i, s := range x.texts {
			out[i] = m.box(s)
		}
		return out
	case x.kids != nil:
		out := make([]float64, len(x.kids))
		for i, k := range x.kids {
			out[i] = m.thaw(k, refOf(t))
		}
		return out
	}
	return slices.Clone(x.nums)
}

// thaw makes x, a copy of something of the kind r, anew on m.
func (m *Machine) thaw(x *frozen, r ref) float64 {
	if x == nil {
		return nan
	}
	live := refers(refOf(r.elem))
	switch {
	case r.arr:
		return m.newArray(m.thawAll(x, r.elem), live)
	case r.mat:
		return m.newMatrix(&matrix{rows: x.rows, cols: x.cols, v: m.thawAll(x, r.elem), refs: live})
	case r.dict:
		d := &dict{at: map[uint64]int{}, refs: live}
		vals := m.thawAll(x, r.elem)
		for i, k := range m.thawAll(x.keys, r.key) {
			d.put(k, vals[i])
		}
		return m.newDict(d)
	case x.of == nil:
		return m.addPoint(x.point)
	}
	o := inst{t: x.of, nums: slices.Clone(x.nums), strs: slices.Clone(x.texts)}
	m.chargeArray(len(o.nums) + len(o.strs))
	for _, f := range x.of.fields {
		if !f.str && refers(f.ref) {
			o.nums[f.at] = m.thaw(x.kids[f.at], f.ref)
		}
	}
	return m.addInst(o)
}

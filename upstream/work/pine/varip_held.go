package pine

import (
	"math"
	"slices"
)

// What varip variables and fields hold – arrays, matrices, maps, points and
// objects of the script's own types – is taken down before all of them go
// back to what they were as the bar began, and is put in again after that.
// Drawings do go back: a variable that held one made on this bar is na.
type hold struct {
	m              *Machine
	arrCut, objCut int // the last ids there were as the bar began
	lists          map[int]*heldList
	objs           map[int]any // *heldList of a matrix or a map, inst or point
	nowArr, nowObj map[int]float64
	toTake         []taking
	toGive         []giving
}

// heldList is what an array, a matrix or a map had in it.
type heldList struct {
	vals, keys      []float64
	texts, keyTexts []string // of vals and keys that are text
	rows, cols      int
	refs            bool
}

// heldSlot is a varip variable that holds more than a number.
type heldSlot struct {
	k int // its place in Script.varips
	ref
}

func isDrawing(kind string) bool {
	return slices.Contains([]string{objLabel, objLine, objBox, objLineFill, objPolyline, objTable}, kind)
}

func (s *Script) someVarip() bool { return len(s.varips) > 0 || len(s.varipStrs) > 0 || s.varipFields }

// hold takes down what the last run left.
func (m *Machine) hold() *hold {
	h := &hold{m: m, arrCut: m.arrs.cutoff, objCut: m.savedObjectID, lists: map[int]*heldList{}, objs: map[int]any{}, nowArr: map[int]float64{}, nowObj: map[int]float64{}}
	for _, v := range m.s.varipHeld {
		h.take(m.regs[m.s.varips[v.k]], v.ref)
	}
	if m.s.varipFields {
		for id, was := range m.obj.udts.before {
			if o := m.obj.udts.byID[id]; o != nil && was.exists && o.t.varip {
				h.take(float64(id), ref{obj: o.t.id})
			}
		}
	}
	return h
}

// taking is a list of values to be taken down, all of the kind r; giving,
// something that is there again and still has to be filled. Both wait in
// lists, not in calls: see reach.
type taking struct {
	vals []float64
	r    ref
}

type giving struct {
	was, now int
	r        ref
	made     bool
}

func (h *hold) take(v float64, r ref) {
	h.takeOne(v, r)
	for n := len(h.toTake); n > 0; n = len(h.toTake) {
		t := h.toTake[n-1]
		h.toTake = h.toTake[:n-1]
		for _, v := range t.vals {
			h.takeOne(v, t.r)
		}
	}
}

func (h *hold) takeOne(v float64, r ref) {
	if math.IsNaN(v) || r.num != "" || r.isEnum() {
		return
	}
	m, id := h.m, int(v)
	switch {
	case r.arr:
		a := m.arrs.byID[id]
		if a == nil || h.lists[id] != nil { // none, or a part of another array
			return
		}
		l := &heldList{vals: slices.Clone(a.v), refs: m.arrs.refs[id]}
		h.lists[id] = l
		l.texts = h.within(l.vals, r.elemRef())
	case h.objs[id] != nil:
	case r.mat:
		if x := m.obj.mats.byID[id]; x != nil {
			l := &heldList{vals: slices.Clone((*x).v), rows: (*x).rows, cols: (*x).cols, refs: (*x).refs}
			h.objs[id] = l
			l.texts = h.within(l.vals, r.elemRef())
		}
	case r.dict:
		if d := m.obj.dicts.byID[id]; d != nil {
			keys, vals := (*d).pairs()
			l := &heldList{keys: slices.Clone(keys), vals: slices.Clone(vals), refs: (*d).refs}
			h.objs[id] = l
			l.keyTexts, l.texts = h.within(l.keys, r.keyRef()), h.within(l.vals, r.elemRef())
		}
	case r.obj == objPoint:
		if p := m.obj.points.byID[id]; p != nil {
			h.objs[id] = *p
		}
	default:
		if o := m.obj.udts.byID[id]; o != nil {
			was := cloneInst(*o)
			h.objs[id] = was
			for _, f := range was.t.fields {
				if !f.str && refers(f.ref) && (f.varip || id > h.objCut) {
					h.toTake = append(h.toTake, taking{was.nums[f.at : f.at+1], f.ref})
				}
			}
		}
	}
}

// within has what the values are taken down, and gives their texts.
func (h *hold) within(vals []float64, r ref) (texts []string) {
	if r.num == "string" {
		for _, v := range vals {
			texts = append(texts, h.m.unbox(v))
		}
	} else if r.num == "" && !r.isEnum() {
		h.toTake = append(h.toTake, taking{vals, r})
	}
	return texts
}

// putAll gives the varip slots, of which at has what was in them, and the
// varip fields their values again.
func (h *hold) putAll(at []float64) {
	for _, v := range h.m.s.varipHeld {
		at[v.k] = h.put(at[v.k], v.ref)
	}
	var old []int
	for id, o := range h.objs {
		if _, ok := o.(inst); ok && id <= h.objCut {
			old = append(old, id)
		}
	}
	slices.Sort(old)
	for _, id := range old {
		h.put(float64(id), ref{obj: h.objs[id].(inst).t.id})
	}
	for n := len(h.toGive); n > 0; n = len(h.toGive) {
		g := h.toGive[n-1]
		h.toGive = h.toGive[:n-1]
		h.fill(g)
	}
}

// put is the id that v has now; na for something made on the bar of which
// nothing was taken down.
func (h *hold) put(v float64, r ref) float64 {
	if math.IsNaN(v) || r.num != "" || r.isEnum() {
		return v
	}
	id, cut, now := int(v), h.objCut, h.nowObj
	if r.arr {
		cut, now = h.arrCut, h.nowArr
	}
	if to, ok := now[id]; ok {
		return to
	}
	made := id > cut
	if r.arr && h.lists[id] == nil || !r.arr && (h.objs[id] == nil || isDrawing(r.obj)) {
		if made && refers(r) { // its id may soon be another's
			return nan
		}
		return v
	}
	switch {
	case made && r.arr:
		v = h.m.newArray(nil, h.lists[id].refs)
	case made:
		v = float64(h.m.newID())
	}
	now[id] = v
	h.toGive = append(h.toGive, giving{id, int(v), r, made})
	return v
}

// fill puts what was taken down of g.was into g.now.
func (h *hold) fill(g giving) {
	m, r := h.m, g.r
	more := func(bytes int64) {
		if g.made {
			m.hasMore(1, bytes)
		}
	}
	if r.arr {
		l := h.lists[g.was]
		m.arrs.put(g.now, h.again(l.vals, l.texts, r.elemRef()))
		if g.made {
			m.hasMore(0, int64(len(l.vals))*numberSize)
		}
		return
	}
	switch was := h.objs[g.was].(type) {
	case *heldList:
		vals := h.again(was.vals, was.texts, r.elemRef())
		if r.mat {
			m.obj.mats.put(g.now, &matrix{rows: was.rows, cols: was.cols, v: vals, refs: was.refs})
			more(matBytes + int64(len(vals))*numberSize)
			break
		}
		d := &dict{at: make(map[uint64]int, len(vals)), refs: was.refs}
		for i, k := range h.again(was.keys, was.keyTexts, r.keyRef()) {
			d.put(k, vals[i])
		}
		m.obj.dicts.put(g.now, d)
		more(dictBytes + int64(d.n)*pairBytes)
	case point:
		m.obj.points.put(g.now, was)
		more(pointBytes)
	case inst:
		if g.made {
			m.obj.udts.put(g.now, was)
			more(was.bytes())
		}
		now := m.obj.udts.byID[g.now]
		for _, f := range was.t.fields {
			switch {
			case now == nil || !g.made && !f.varip:
			case f.str:
				now.strs[f.at] = was.strs[f.at]
			default:
				now.nums[f.at] = h.put(was.nums[f.at], f.ref)
			}
		}
	}
}

func (h *hold) again(vals []float64, texts []string, r ref) []float64 {
	for i := range vals {
		if texts != nil {
			vals[i] = h.m.box(texts[i])
		} else {
			vals[i] = h.put(vals[i], r)
		}
	}
	return vals
}

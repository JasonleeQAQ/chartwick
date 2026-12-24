package pine

import (
	"math"

	"candle/lang"
)

// What a script may hold at a time, its requests with it: arrays, matrices,
// maps, points and objects of its own types. A bar's garbage counts until a
// sweep, which comes sooner the nearer the limit is.
const (
	maxHeld      = 500_000
	maxHeldBytes = 128 << 20
)

// holding is how many things there are, and about how much room they take.
type holding struct {
	n     int
	bytes int64
}

// hasMore counts n more things that take so many bytes, or fewer, below 0.
func (m *Machine) hasMore(n int, bytes int64) {
	m.own.n += n
	m.own.bytes += bytes
	all := &m.root().all
	all.n += n
	all.bytes += bytes
	if (n > 0 || bytes > 0) && (all.n > maxHeld || all.bytes > maxHeldBytes) {
		m.holdsTooMuch()
	}
}

func (m *Machine) holdsTooMuch() {
	e := m.fault(lang.W("脚本同时留着的数组、矩阵、映射、点和对象太多：最多 %d 个，一共最多 %d MB", maxHeld, maxHeldBytes>>20))
	e.Cause = ErrAllocLimit
	panic(e)
}

// nowHas is what m has, counted anew.
func (m *Machine) nowHas(t holding) {
	all := &m.root().all
	all.n += t.n - m.own.n
	all.bytes += t.bytes - m.own.bytes
	m.own = t
}

// hasIced counts the copies x and gone of what a request gives, which stay
// for the bars they are of.
func (m *Machine) hasIced(x *frozen, gone []*frozen) {
	bytes := x.size()
	for _, f := range gone {
		bytes -= f.size()
	}
	m.iced += bytes
	all := &m.root().all
	if all.bytes += bytes; bytes > 0 && all.bytes > maxHeldBytes {
		m.holdsTooMuch()
	}
}

// inAll is what m and its requests have.
func (m *Machine) inAll() holding {
	t := holding{m.own.n, m.own.bytes + m.iced}
	for _, site := range m.secs {
		for _, r := range site.runs {
			if r.sub != nil {
				of := r.sub.inAll()
				t.n += of.n
				t.bytes += of.bytes
			}
		}
	}
	return t
}

// What one thing takes: its place by id, the sweep's mark, and itself.
const (
	pointBytes = 2*inMap + 40
	viewBytes  = 2*inMap + 40
	arrayBytes = 2*inMap + 48
	instBytes  = 2*inMap + 80
	matBytes   = 2*inMap + 80
	dictBytes  = 2*inMap + 160
	pairBytes  = inMap + 2*numberSize + 1
)

// bytes leaves out what the texts say: the host looks after that, see
// Env.Weigh, and may have more room for it.
func (o *inst) bytes() int64 {
	return instBytes + int64(len(o.nums))*numberSize + int64(len(o.strs))*textSize
}

// reach marks, by id, the arrays and the objects a sweep has reached, and
// counts them.
type reach struct {
	m          *Machine
	epoch      uint64
	arrs, objs map[int]uint64
	nextSweep  int   // how many things there are when the next one is due
	nextBytes  int64 // or how much room they take
	live       holding
	todo       []inside // reached, what they hold not looked at yet
}

// inside is what something reached holds: the numbers of an object of the
// type of, or the ids of the objects in a collection.
type inside struct {
	of  *udt
	ids []float64
}

// arr marks the array v and all it leads to, once per sweep. What is still
// to be looked at stands in a list: a script can chain more objects than
// calls can go deep, and a stack that overflows ends the whole program.
func (r *reach) arr(v float64) {
	r.markArr(v)
	r.follow()
}

// obj is arr for an object: a point, a matrix, a map or one of the script's
// own types.
func (r *reach) obj(v float64) {
	r.markObj(v)
	r.follow()
}

func (r *reach) follow() {
	for n := len(r.todo); n > 0; n = len(r.todo) {
		h := r.todo[n-1]
		r.todo = r.todo[:n-1]
		if h.of == nil {
			for _, id := range h.ids {
				r.markObj(id)
			}
			continue
		}
		for _, f := range h.of.fields {
			if f.arr {
				r.markArr(h.ids[f.at])
			} else if f.obj != "" && !f.isEnum() || f.mat || f.dict {
				r.markObj(h.ids[f.at])
			}
		}
	}
	if cap(r.todo) > 1024 {
		r.todo = nil
	}
}

func (r *reach) has(bytes int64) {
	r.live.n++
	r.live.bytes += bytes
}

func (r *reach) markArr(v float64) {
	if math.IsNaN(v) || r.arrs[int(v)] == r.epoch {
		return
	}
	id := int(v)
	if w := r.m.arrs.views.byID[id]; w != nil {
		r.arrs[id] = r.epoch
		r.has(viewBytes)
		if id = w.parent; r.arrs[id] == r.epoch { // never a view itself
			return
		}
	}
	if a := r.m.arrs.byID[id]; a != nil {
		r.arrs[id] = r.epoch
		r.has(arrayBytes + int64(len(a.v))*numberSize)
		if r.m.arrs.refs[id] {
			r.todo = append(r.todo, inside{ids: a.v})
		}
	}
}

func (r *reach) markObj(v float64) {
	if math.IsNaN(v) || r.objs[int(v)] == r.epoch {
		return
	}
	id, all := int(v), &r.m.obj
	if o := all.udts.byID[id]; o != nil {
		r.objs[id] = r.epoch
		r.has(o.bytes())
		r.todo = append(r.todo, inside{o.t, o.nums})
	} else if x := all.mats.byID[id]; x != nil {
		r.objs[id] = r.epoch
		r.has(matBytes + int64(len((*x).v))*numberSize)
		if (*x).refs {
			r.todo = append(r.todo, inside{ids: (*x).v})
		}
	} else if d := all.dicts.byID[id]; d != nil {
		r.objs[id] = r.epoch
		r.has(dictBytes + int64(len((*d).keys))*pairBytes)
		if (*d).refs {
			_, vals := (*d).pairs()
			r.todo = append(r.todo, inside{ids: vals})
		}
	} else if has(&all.points, id) {
		r.objs[id] = r.epoch
		r.has(pointBytes)
	}
}

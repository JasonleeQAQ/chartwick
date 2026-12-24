package pine

import (
	"math"
	"slices"
	"strings"
)

// arrays are a machine's arrays by id. A variable holding an array holds
// its id; ids are never used again, so an id kept from a bar whose arrays
// are gone finds nothing. An array lives while a var reaches it (see
// sweep).
type arrays struct {
	byID      map[int]*array
	near      [16]*array   // by the last bits of their ids, the arrays last used
	spare     []*array     // those dropped, to be used again
	room      []array      // for the next ones
	refs      map[int]bool // those of chart.points or objects of the script's own types, which live while they do
	next      int
	recording bool
	cutoff    int
	before    []arrayPrior
	noted     map[int]int // by array, how many of before are its elements; -1 once before has all of it
	views     kept[view]
}

// array is one of them.
type array struct {
	id int
	v  []float64
}

// find is the array id, nil when there is none, or it is a view.
func (a *arrays) find(id float64) *array {
	k := int(id)
	if p := a.near[k&(len(a.near)-1)]; p != nil && p.id == k && id == id {
		return p
	}
	return a.look(id)
}

func (a *arrays) look(id float64) *array {
	p := a.byID[int(id)]
	if p == nil || id != id {
		return nil
	}
	a.near[p.id&(len(a.near)-1)] = p
	return p
}

// put makes v the elements of the array id.
func (a *arrays) put(id int, v []float64) {
	if p := a.byID[id]; p != nil {
		p.v = v
		return
	}
	a.add(id, v)
}

// add makes v the array id, one there is not yet.
func (a *arrays) add(id int, v []float64) {
	var p *array
	if n := len(a.spare); n > 0 {
		p, a.spare = a.spare[n-1], a.spare[:n-1]
	} else {
		if len(a.room) == 0 {
			a.room = make([]array, min(4+len(a.byID), 64))
		}
		p, a.room = &a.room[0], a.room[1:]
	}
	p.id, p.v = id, v
	a.byID[id] = p
}

func (a *arrays) drop(id int) {
	if p := a.byID[id]; p != nil {
		p.v = nil
		a.spare = append(a.spare, p)
	}
	delete(a.byID, id)
	delete(a.refs, id)
	if p := &a.near[id&(len(a.near)-1)]; *p != nil && (*p).id == id {
		*p = nil
	}
}

// view is an array that array.slice gave: n elements of the array parent
// from the place from on, not a copy of them.
type view struct{ parent, from, n int }
type arrayPrior struct {
	id, index      int
	old            float64
	values, backup []float64
	refs           bool
}

func (a *arrays) checkpoint(restore bool) {
	if restore {
		for id := a.cutoff + 1; id <= a.next; id++ {
			a.drop(id)
		}
		for i := len(a.before) - 1; i >= 0; i-- {
			p := a.before[i]
			id := p.id
			copy(p.values, p.backup)
			if p.index >= 0 {
				p.values[p.index] = p.old
			}
			a.put(id, p.values)
			if p.refs {
				a.refs[id] = true
			}
		}
		a.next = a.cutoff
	}
	a.views.checkpoint(restore)
	clear(a.before)
	a.before = a.before[:0]
	clear(a.noted)
	a.cutoff = a.next
	a.recording = !restore
}
func (a *arrays) changing(id, index int, bulk bool) {
	if !a.recording {
		return
	}
	if w := a.views.byID[id]; w != nil {
		a.views.changing(id)
		id, index, bulk = w.parent, -1, true
	}
	if id > a.cutoff || a.noted[id] < 0 {
		return
	}
	if a.noted == nil {
		a.noted = map[int]int{}
	}
	// A loop may change one array without end: all of it is kept once, soon
	// after which nothing more has to be.
	values := a.elems(id)
	if a.noted[id]++; bulk || a.noted[id] > 64+len(values)/8 {
		a.noted[id], index, bulk = -1, -1, true
	}
	p := arrayPrior{id: id, values: values, index: index, refs: a.refs[id]}
	if index >= 0 {
		p.old = p.values[index]
	}
	if bulk {
		p.backup = slices.Clone(p.values)
	}
	a.before = append(a.before, p)
}

// elems are the elements of the array id, not a view; none when there is none.
func (a *arrays) elems(id int) []float64 {
	if p := a.byID[id]; p != nil {
		return p.v
	}
	return nil
}

// maxArray is Pine's limit on an array's size.
const maxArray = 100_000

func (m *Machine) chargeArray(n int) {
	if n <= 0 || m.env.MaxArrayElems <= 0 {
		return
	}
	m.arrElems += int64(n)
	if m.arrElems > m.env.MaxArrayElems {
		e := m.fault(Words(ErrAllocLimit))
		e.Cause = ErrAllocLimit
		panic(e)
	}
}

func (m *Machine) newArray(v []float64, refs bool) float64 {
	if len(v) > maxArray {
		m.runErr("数组最多 %d 个元素", maxArray)
	}
	m.chargeArray(len(v))
	m.arrs.next++
	m.arrs.add(m.arrs.next, v)
	m.hasMore(1, arrayBytes+int64(len(v))*numberSize)
	if refs {
		if m.arrs.refs == nil {
			m.arrs.refs = map[int]bool{}
		}
		m.arrs.refs[m.arrs.next] = true
	}
	return float64(m.arrs.next)
}

func (m *Machine) array(id float64) []float64 {
	if p := m.arrs.find(id); p != nil {
		return p.v
	}
	w, ok := m.arrs.views.get(id)
	if !ok {
		m.runErr("数组是 na")
	}
	p := m.arrs.elems(w.parent)
	end := w.from + w.n
	if end > len(p) {
		m.runErr("array.slice 取的这一段超出了原来的数组：它现在只有 %d 个元素", len(p))
	}
	return p[w.from:end:end]
}

// holds is whether the array id holds objects that live while something
// does.
func (m *Machine) holds(id float64) bool {
	if w, ok := m.arrs.views.get(id); ok {
		return m.arrs.refs[w.parent]
	}
	return m.arrs.refs[int(id)]
}

// index is i of an array of n elements, from the end when negative.
func (m *Machine) index(i float64, n int, upto int) int {
	if i >= 0 && i < float64(upto) {
		return int(i)
	}
	return m.indexBack(i, n, upto)
}

func (m *Machine) indexBack(i float64, n int, upto int) int {
	k := int(i)
	if k < 0 {
		k += n
	}
	if math.IsNaN(i) || k < 0 || k >= upto {
		m.runErr("数组下标 %v 超出范围（数组有 %d 个元素）", i, n)
	}
	return k
}

// bound is i, or without where i is na, of an array of n elements, not
// counted from the end.
func (m *Machine) bound(i float64, without, n, upto int) int {
	if math.IsNaN(i) {
		i = float64(without)
	}
	if i < 0 || i >= float64(upto) {
		m.runErr("数组下标 %v 超出范围（数组有 %d 个元素）", i, n)
	}
	return int(i)
}

// percent is v as a percentage.
func (m *Machine) percent(v float64) float64 {
	if v < 0 || v > 100 {
		m.runErr("百分数 %v 要在 0 到 100 之间", v)
	}
	return v
}

// arrOp is a function on an array: what it is given after the array, and
// what it does with the array and those values.
type arrOp struct {
	params []string
	gives  vkind // kFloat a value, kVoid nothing
	typ    string
	newArr bool // the value is an array's id, of what the array holds
	elem   bool // the value is one of its elements
	run    func(m *Machine, id float64, a []float64, v [3]float64) float64
}

func store(m *Machine, id float64, a []float64) {
	if len(a) > maxArray {
		m.runErr("数组最多 %d 个元素", maxArray)
	}
	if p := m.arrs.find(id); p != nil {
		if len(a) > len(p.v) {
			m.chargeArray(len(a) - len(p.v))
			m.hasMore(0, int64(len(a)-len(p.v))*numberSize)
		}
		p.v = a
		return
	}
	if w, ok := m.arrs.views.get(id); ok {
		p := m.arrs.elems(w.parent)
		whole := slices.Concat(p[:w.from], a, p[w.from+w.n:])
		m.chargeArray(len(whole))
		w.n = len(a)
		m.arrs.views.put(int(id), w)
		store(m, float64(w.parent), whole)
		return
	}
	m.chargeArray(len(a))
	m.arrs.put(int(id), a)
}

// numbers are the elements of a but na, a itself when none is.
func numbers(a []float64) []float64 {
	if !anyNaN(a) {
		return a
	}
	out := make([]float64, 0, len(a))
	for _, v := range a {
		if !math.IsNaN(v) {
			out = append(out, v)
		}
	}
	return out
}

func sorted(a []float64) []float64 {
	s := slices.Clone(numbers(a))
	slices.Sort(s)
	return s
}

// ranked is the k-th of sorted(a), which it does without for the first and
// the last; na when there are not so many.
func ranked(a []float64, k int) float64 {
	s := numbers(a)
	if k < 0 || k >= len(s) {
		return nan
	}
	if k == 0 || k == len(s)-1 {
		x := s[0]
		for _, v := range s {
			if k == 0 && v < x || k != 0 && v > x {
				x = v
			}
		}
		if x != 0 { // of 0 and -0 either may come first
			return x
		}
	}
	return sorted(s)[k]
}

func variance(a []float64, biased float64) float64 {
	s := numbers(a)
	n := float64(len(s))
	if n == 0 || biased == 0 && n < 2 {
		return nan
	}
	mean := 0.0
	for _, v := range s {
		mean += v
	}
	mean /= n
	sq := 0.0
	for _, v := range s {
		sq += (v - mean) * (v - mean)
	}
	if biased == 0 {
		return sq / (n - 1)
	}
	return sq / n
}

func eqNa(a, b float64) bool { return a == b || math.IsNaN(a) && math.IsNaN(b) }

// equals is eqNa for numbers as the operators compare them.
func equals(a, b float64) bool { return sameNum(a, b) || math.IsNaN(a) && math.IsNaN(b) }

var arrOps = map[string]arrOp{
	"size": {gives: kFloat, typ: "int", run: func(_ *Machine, _ float64, a []float64, _ [3]float64) float64 { return float64(len(a)) }},
	"get": {params: []string{"index"}, gives: kFloat, elem: true, run: func(m *Machine, _ float64, a []float64, v [3]float64) float64 {
		if v[0] != v[0] {
			return nan
		}
		return a[m.index(v[0], len(a), len(a))]
	}},
	"set": {params: []string{"index", "value"}, gives: kVoid, run: func(m *Machine, _ float64, a []float64, v [3]float64) float64 {
		if v[0] == v[0] {
			a[m.index(v[0], len(a), len(a))] = v[1]
		}
		return nan
	}},
	"push": {params: []string{"value"}, gives: kVoid, run: func(m *Machine, id float64, a []float64, v [3]float64) float64 {
		store(m, id, append(a, v[0]))
		return nan
	}},
	"unshift": {params: []string{"value"}, gives: kVoid, run: func(m *Machine, id float64, a []float64, v [3]float64) float64 {
		store(m, id, slices.Insert(a, 0, v[0]))
		return nan
	}},
	"insert": {params: []string{"index", "value"}, gives: kVoid, run: func(m *Machine, id float64, a []float64, v [3]float64) float64 {
		k := len(a)
		if v[0] == v[0] {
			k = m.index(v[0], len(a), len(a)+1)
		}
		store(m, id, slices.Insert(a, k, v[1]))
		return nan
	}},
	"pop": {gives: kFloat, elem: true, run: func(m *Machine, id float64, a []float64, _ [3]float64) float64 {
		k := m.index(-1, len(a), len(a))
		store(m, id, a[:k])
		return a[k]
	}},
	"shift": {gives: kFloat, elem: true, run: func(m *Machine, id float64, a []float64, _ [3]float64) float64 {
		x := a[m.index(0, len(a), len(a))]
		store(m, id, slices.Delete(a, 0, 1))
		return x
	}},
	"remove": {params: []string{"index"}, gives: kFloat, elem: true, run: func(m *Machine, id float64, a []float64, v [3]float64) float64 {
		if v[0] != v[0] {
			return nan
		}
		k := m.index(v[0], len(a), len(a))
		x := a[k]
		store(m, id, slices.Delete(a, k, k+1))
		return x
	}},
	"clear": {gives: kVoid, run: func(m *Machine, id float64, a []float64, _ [3]float64) float64 {
		store(m, id, a[:0])
		return nan
	}},
	"first": {gives: kFloat, elem: true, run: func(m *Machine, _ float64, a []float64, _ [3]float64) float64 { return a[m.index(0, len(a), len(a))] }},
	"last":  {gives: kFloat, elem: true, run: func(m *Machine, _ float64, a []float64, _ [3]float64) float64 { return a[m.index(-1, len(a), len(a))] }},
	"indexof": {params: []string{"value"}, gives: kFloat, typ: "int", run: func(_ *Machine, _ float64, a []float64, v [3]float64) float64 {
		return float64(slices.IndexFunc(a, func(x float64) bool { return equals(x, v[0]) }))
	}},
	"lastindexof": {params: []string{"value"}, gives: kFloat, typ: "int", run: func(_ *Machine, _ float64, a []float64, v [3]float64) float64 {
		for k := len(a) - 1; k >= 0; k-- {
			if equals(a[k], v[0]) {
				return float64(k)
			}
		}
		return -1
	}},
	"includes": {params: []string{"value"}, gives: kFloat, typ: "bool", run: func(_ *Machine, _ float64, a []float64, v [3]float64) float64 {
		return boolF(slices.ContainsFunc(a, func(x float64) bool { return equals(x, v[0]) }))
	}},
	"min": {params: []string{"nth"}, gives: kFloat, typ: "elem", run: func(_ *Machine, _ float64, a []float64, v [3]float64) float64 {
		k, s := int(nzOr(v[0], 0)), numbers(a)
		if k < len(a) { // na has no rank of its own
			k = min(k, len(s)-1)
		}
		return ranked(s, k)
	}},
	"max": {params: []string{"nth"}, gives: kFloat, typ: "elem", run: func(_ *Machine, _ float64, a []float64, v [3]float64) float64 {
		k := int(nzOr(v[0], 0))
		if k < 0 {
			return nan
		}
		s := numbers(a)
		if k < len(a) {
			k = min(k, len(s)-1)
		}
		return ranked(s, len(s)-1-k)
	}},
	"range": {gives: kFloat, typ: "elem", run: func(_ *Machine, _ float64, a []float64, _ [3]float64) float64 {
		s := numbers(a)
		return ranked(s, len(s)-1) - ranked(s, 0)
	}},
	"sum": {gives: kFloat, typ: "elem", run: func(_ *Machine, _ float64, a []float64, _ [3]float64) float64 {
		t := 0.0
		for _, x := range numbers(a) {
			t += x
		}
		return t
	}},
	"avg": {gives: kFloat, typ: "float", run: func(_ *Machine, _ float64, a []float64, _ [3]float64) float64 {
		s := numbers(a)
		if len(s) == 0 {
			return nan
		}
		t := 0.0
		for _, x := range s {
			t += x
		}
		return t / float64(len(s))
	}},
	"median": {gives: kFloat, typ: "float", run: func(_ *Machine, _ float64, a []float64, _ [3]float64) float64 {
		s := sorted(a)
		if len(s) == 0 {
			return nan
		}
		if len(s)%2 == 1 {
			return s[len(s)/2]
		}
		return (s[len(s)/2-1] + s[len(s)/2]) / 2
	}},
	"variance": {params: []string{"biased"}, gives: kFloat, typ: "float", run: func(_ *Machine, _ float64, a []float64, v [3]float64) float64 {
		return variance(a, nzOr(v[0], 1))
	}},
	"stdev": {params: []string{"biased"}, gives: kFloat, typ: "float", run: func(_ *Machine, _ float64, a []float64, v [3]float64) float64 {
		return math.Sqrt(variance(a, nzOr(v[0], 1)))
	}},
	"reverse": {gives: kVoid, run: func(_ *Machine, _ float64, a []float64, _ [3]float64) float64 {
		slices.Reverse(a)
		return nan
	}},
	"fill": {params: []string{"value", "index_from", "index_to"}, gives: kVoid, run: func(m *Machine, _ float64, a []float64, v [3]float64) float64 {
		from, to := m.bound(v[1], 0, len(a), len(a)), m.bound(v[2], len(a), len(a), len(a)+1)
		for k := from; k < to; k++ {
			a[k] = v[0]
		}
		return nan
	}},
	"copy": {gives: kFloat, newArr: true, run: func(m *Machine, id float64, a []float64, _ [3]float64) float64 {
		return m.newArray(slices.Clone(a), m.holds(id))
	}},
	"slice": {params: []string{"index_from", "index_to"}, gives: kFloat, newArr: true, run: func(m *Machine, id float64, a []float64, v [3]float64) float64 {
		from, to := m.bound(v[0], 0, len(a), len(a)), m.bound(v[1], len(a), len(a), len(a)+1)
		if to < from {
			m.runErr("数组下标 %v 超出范围（数组有 %d 个元素）", v[1], len(a))
		}
		w := view{int(id), from, to - from}
		if of, ok := m.arrs.views.get(id); ok {
			w.parent, w.from = of.parent, of.from+from
		}
		m.arrs.next++
		m.arrs.views.add(m.arrs.next, w, 0)
		m.hasMore(1, viewBytes)
		return float64(m.arrs.next)
	}},
	"concat": {params: []string{"id2"}, gives: kFloat, newArr: true, run: func(m *Machine, id float64, a []float64, v [3]float64) float64 {
		store(m, id, append(a, m.array(v[0])...))
		return id
	}},
	"abs": {gives: kFloat, newArr: true, run: func(m *Machine, _ float64, a []float64, _ [3]float64) float64 {
		out := make([]float64, len(a))
		for i, x := range a {
			out[i] = math.Abs(x)
		}
		return m.newArray(out, false)
	}},
	"standardize": {gives: kFloat, newArr: true, run: func(m *Machine, _ float64, a []float64, _ [3]float64) float64 {
		out := make([]float64, len(a))
		mu, sd := mean(numbers(a)), math.Sqrt(variance(a, 1))
		for i, x := range a {
			if out[i] = nan; sd != 0 {
				out[i] = (x - mu) / sd
			}
		}
		return m.newArray(out, false)
	}},
	"covariance": {params: []string{"id2", "biased"}, gives: kFloat, run: func(m *Machine, _ float64, a []float64, v [3]float64) float64 {
		return covariance(a, m.array(v[0]), nzOr(v[1], 1))
	}},
	"every": {gives: kFloat, typ: "bool", run: func(_ *Machine, _ float64, a []float64, _ [3]float64) float64 {
		return boolF(len(a) > 0 && !slices.ContainsFunc(a, func(x float64) bool { return !truth(x) }))
	}},
	"some": {gives: kFloat, typ: "bool", run: func(_ *Machine, _ float64, a []float64, _ [3]float64) float64 {
		return boolF(slices.ContainsFunc(a, truth))
	}},
	"mode": {gives: kFloat, elem: true, run: func(_ *Machine, _ float64, a []float64, _ [3]float64) float64 { return modeOf(a) }},
	"percentile_linear_interpolation": {params: []string{"percentage"}, gives: kFloat, typ: "float", run: func(m *Machine, _ float64, a []float64, v [3]float64) float64 {
		return percentile(a, m.percent(v[0]))
	}},
	"percentile_nearest_rank": {params: []string{"percentage"}, gives: kFloat, elem: true, run: func(m *Machine, _ float64, a []float64, v [3]float64) float64 {
		return nearestRank(a, m.percent(nzOr(v[0], 0)))
	}},
	"percentrank": {params: []string{"index"}, gives: kFloat, typ: "float", run: func(m *Machine, _ float64, a []float64, v [3]float64) float64 {
		if len(a) == 0 {
			return nan
		}
		k := m.bound(v[0], 0, len(a), len(a))
		n := 0
		for i, x := range a {
			if i != k && x <= a[k] {
				n++
			}
		}
		if math.IsNaN(a[k]) || len(a) < 2 {
			return nan
		}
		return 100 * float64(n) / float64(len(a)-1)
	}},
}

// covariance is how a and b go together, over the places where both have a
// number.
func covariance(a, b []float64, biased float64) float64 {
	var xs, ys []float64
	for i := range min(len(a), len(b)) {
		if !math.IsNaN(a[i]) && !math.IsNaN(b[i]) {
			xs, ys = append(xs, a[i]), append(ys, b[i])
		}
	}
	n := float64(len(xs))
	if len(a) != len(b) || n == 0 || biased == 0 && n < 2 {
		return nan
	}
	mx, my, s := mean(xs), mean(ys), 0.0
	for i := range xs {
		s += (xs[i] - mx) * (ys[i] - my)
	}
	if biased == 0 {
		return s / (n - 1)
	}
	return s / n
}

// modeOf is the number a has most often, the smallest of those alike.
func modeOf(a []float64) float64 {
	best, most, run := nan, 0, 0
	s := sorted(a)
	for i, x := range s {
		if run++; i == 0 || s[i-1] != x {
			run = 1
		}
		if run > most {
			best, most = x, run
		}
	}
	return best
}

// percentile is the pct percentile of a, between the two nearest ranks: the
// k-th smallest of n numbers, from 1, stands at (k-0.5)/n.
func percentile(a []float64, pct float64) float64 {
	s := sorted(a)
	if len(s) == 0 || math.IsNaN(pct) {
		return nan
	}
	at := min(max(pct/100*float64(len(s))-0.5, 0), float64(len(s)-1))
	k := int(at)
	if k == len(s)-1 {
		return s[k]
	}
	return s[k] + (at-float64(k))*(s[k+1]-s[k])
}

// nearestRank is the smallest number of a that at least pct percent of them
// are no greater than.
func nearestRank(a []float64, pct float64) float64 {
	s := sorted(a)
	if len(s) == 0 || math.IsNaN(pct) {
		return nan
	}
	k := int(math.Ceil(pct / 100 * float64(len(s))))
	return s[min(max(k, 1), len(s))-1]
}

// An ordering says how two elements of an array go: x before y when
// negative, na after all numbers and before all texts.
type ordering func(m *Machine, x, y float64) int

func byNumber(_ *Machine, x, y float64) int {
	if math.IsNaN(x) || math.IsNaN(y) {
		return boolInt(math.IsNaN(x)) - boolInt(math.IsNaN(y))
	}
	return cmpF(x, y)
}

func byText(m *Machine, x, y float64) int {
	if math.IsNaN(x) || math.IsNaN(y) {
		return boolInt(math.IsNaN(y)) - boolInt(math.IsNaN(x))
	}
	return m.compareText(m.unbox(x), m.unbox(y))
}

func (m *Machine) compareText(s, t string) int {
	if n := min(len(s), len(t)); n > 256 {
		m.work(n / 4)
	}
	return strings.Compare(s, t)
}

type orderRun = func(m *Machine, a []float64, v float64, by ordering) float64

// orderOps are the functions that put an array's elements in order, or find
// one in an array in order. v is what they are given but sort_field.
var orderOps = map[string]struct {
	params []string
	gives  vkind
	newArr bool
	run    orderRun
}{
	"sort": {[]string{"order", "sort_field"}, kVoid, false, func(m *Machine, a []float64, v float64, by ordering) float64 {
		slices.SortStableFunc(a, func(x, y float64) int {
			if v < 0 {
				x, y = y, x
			}
			return by(m, x, y)
		})
		return nan
	}},
	"sort_indices": {[]string{"order", "sort_field"}, kFloat, true, func(m *Machine, a []float64, v float64, by ordering) float64 {
		at := make([]float64, len(a))
		for i := range at {
			at[i] = float64(i)
		}
		slices.SortStableFunc(at, func(i, j float64) int {
			x, y := a[int(i)], a[int(j)]
			if v < 0 {
				x, y = y, x
			}
			return by(m, x, y)
		})
		return m.newArray(at, false)
	}},
	// On an array sorted ascending: where val is, or -1; binary_search_leftmost
	// the element left of where it would be, binary_search_rightmost right of it.
	"binary_search": {[]string{"val", "sort_field"}, kFloat, false, func(m *Machine, a []float64, v float64, by ordering) float64 {
		if i, ok := slices.BinarySearchFunc(a, v, func(x, t float64) int { return by(m, x, t) }); ok {
			return float64(i)
		}
		return -1
	}},
	"binary_search_leftmost": {[]string{"val", "sort_field"}, kFloat, false, func(m *Machine, a []float64, v float64, by ordering) float64 {
		i, ok := slices.BinarySearchFunc(a, v, func(x, t float64) int { return by(m, x, t) })
		if ok {
			return float64(i)
		}
		return float64(max(i-1, 0))
	}},
	"binary_search_rightmost": {[]string{"val", "sort_field"}, kFloat, false, func(m *Machine, a []float64, v float64, by ordering) float64 {
		j, _ := slices.BinarySearchFunc(a, v, func(x, t float64) int {
			if by(m, x, t) <= 0 {
				return -1
			}
			return 1
		}) // the first greater than val
		if j > 0 && by(m, a[j-1], v) == 0 {
			return float64(j - 1)
		}
		return float64(j)
	}},
}

func nzOr(v, d float64) float64 {
	if math.IsNaN(v) {
		return d
	}
	return v
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func cmpF(x, y float64) int {
	switch {
	case x < y:
		return -1
	case x > y:
		return 1
	}
	return 0
}

func init() {
	builtinVars["order.ascending"] = func(*compiler) cx { return konstX(1) }
	builtinVars["order.descending"] = func(*compiler) cx { return konstX(-1) }
}

// arrayCall compiles array.name(…), or recv.name(…) for an array recv.
func (c *compiler) arrayCall(name string, recv *cx, x *callX, sc *scope) (cx, error) {
	c.s.arrays = true
	fn := "array." + name
	if typ, ok := strings.CutPrefix(name, "new_"); recv == nil && (ok || name == "new" || name == "from") {
		return c.newArray(typ, x, sc)
	}
	if name == "join" {
		return c.arrayJoin(recv, x, sc)
	}
	order, ordered := orderOps[name]
	op, ok := arrOps[name]
	if ordered {
		op, ok = arrOp{params: order.params, gives: order.gives, typ: "int"}, true
	}
	if !ok {
		return cx{}, c.noFunc(x.t, fn)
	}
	params := op.params
	if recv == nil {
		params = append([]string{"id"}, params...)
	}
	a, err := c.argsOf(fn, x, params, sc)
	if err != nil {
		return cx{}, err
	}
	if recv != nil {
		a = append([]cx{*recv}, a...)
	}
	if !given(a[0]) || !a[0].arr && !isNaX(a[0]) {
		return cx{}, errAt(x.t, "%s 的第一个参数要是数组", fn)
	}
	field := cx{k: kMissing}
	if ordered {
		field, a = a[2], a[:2]
	}
	for i, p := range op.params[:len(a)-1] {
		v := a[i+1]
		if !given(v) {
			switch p {
			case "nth", "biased", "order", "index_from", "index_to":
				continue
			}
			return cx{}, errAt(x.t, "%s 少了参数 %s", fn, p)
		}
		if p == "value" || p == "val" {
			if p == "val" && c.types[a[0].elem] != nil { // of the field, not an object
			} else if err := c.fitElem(fn, a[0].ref, v); err != nil {
				return cx{}, err
			}
			a[i+1] = boxed(v)
		} else if (p == "id2") != v.arr && !isNaX(v) || v.k != kFloat {
			return cx{}, errAt(v.tok, "%s 的参数 %s 不对", fn, p)
		}
	}
	id, rest := a[0], a[1:]
	var run func(m *Machine) float64
	pos := int32(x.t.start)
	if ordered {
		by, err := c.ordering(a[0].ref, field, op.params[0] == "val")
		if err != nil {
			return cx{}, err
		}
		run = runOrdered(name, order.run, c.operand(id), c.operand(or(rest[0], 1)), by, c.byNumber(a[0].ref), pos)
	} else {
		run = c.arrayRun(name, op, id, rest, pos)
	}
	if op.gives == kVoid {
		return cx{k: kVoid, f: run}, nil
	}
	out := numX(run)
	switch {
	case name == "sort_indices":
		out.ref = ref{arr: true, elem: "int"}
	case op.newArr:
		out.ref = ref{arr: true, elem: id.elem}
	case op.elem:
		out.ref = id.elemRef()
	case op.typ == "elem":
		out.num = id.elem
	default:
		out.num = op.typ
	}
	return unboxed(out), nil
}

// arrayWork is how much a function on an array has to do with each of its
// elements: nothing, a look, or the part of sorting them.
func arrayWork(name string) int {
	switch name {
	case "size", "get", "set", "push", "pop", "first", "last", "clear", "slice":
		return 0
	case "min", "max", "range", "median", "mode", "percentile_linear_interpolation", "percentile_nearest_rank":
		return 16
	}
	return 1
}

// fitElem is why v cannot be an element of the array, matrix or map r.
func (c *compiler) fitElem(fn string, r ref, v cx) error {
	if v.k != kFloat && v.k != kStr {
		return errAt(v.tok, "%s 的参数要是数值", fn)
	}
	if r.elem != "" && fitOf(r.elemRef(), r.elem == "string", v) == fitNone && !(r.elem == "int" && typeOf(v) == "float") {
		return errAt(v.tok, "%s：这里放的是 %s，给的是 %s", fn, refText(r.elemRef()), valueText(v))
	}
	return nil
}

// valueText names what v is.
func valueText(v cx) string {
	if t := typeOf(v); t != "" && !v.held() {
		return refText(refOf(t))
	}
	return refText(v.ref)
}

// newArray compiles array.new<type>(…), array.new_float(…) and
// array.from(…).
func (c *compiler) newArray(typ string, x *callX, sc *scope) (cx, error) {
	if len(x.targs) == 1 {
		typ = x.targs[0]
	}
	if x.fn == "array.from" {
		a, err := c.args(x, []string{"value…"}, sc)
		if err != nil {
			return cx{}, err
		}
		out := ref{arr: true}
		for i, v := range a {
			if !given(v) {
				return cx{}, lacks(x.t, x.fn, "arg0")
			}
			if err := c.fitElem(x.fn, out, v); err != nil {
				if t := typeOf(v); !(out.elem == "int" && t == "float") {
					return cx{}, err
				}
				out.elem = "float"
			}
			if out.elem == "" {
				out.elem = typeOf(v)
			}
			a[i] = boxed(v)
		}
		refs := c.live(out.elem)
		v := numX(func(m *Machine) float64 {
			v := make([]float64, len(a))
			for i, e := range a {
				v[i] = e.f(m)
			}
			return m.newArray(v, refs)
		})
		v.ref = out
		return v, nil
	}
	if typ == "" {
		return cx{}, errAt(x.t, "%s 的类型要写成 %s<类型>(…)", x.fn, x.fn)
	}
	r, _, err := c.typeRef("array<"+typ+">", x.t)
	if err != nil {
		return cx{}, err
	}
	a, err := c.args(x, []string{"size", "initial_value"}, sc)
	if err != nil {
		return cx{}, err
	}
	size, init := or(a[0], 0), or(a[1], nan)
	if typ == "bool" && !given(a[1]) {
		init = konstX(0)
	}
	if size.k != kFloat {
		return cx{}, errAt(size.tok, "%s 的参数 %s 要是数值", x.fn, "size")
	}
	if given(a[1]) {
		if err := c.fitElem(x.fn, r, a[1]); err != nil {
			return cx{}, err
		}
	}
	init = boxed(init)
	refs := c.live(r.elem)
	pos := int32(x.t.start)
	out := numX(func(m *Machine) float64 {
		n, init := size.f(m), init.f(m)
		m.at = pos
		if math.IsNaN(n) { // array.new<box>(na) is an empty one
			n = 0
		}
		if n < 0 || n > maxArray {
			m.runErr("数组的大小 %v 不对", n)
		}
		v := make([]float64, int(n))
		for i := range v {
			v[i] = init
		}
		return m.newArray(v, refs)
	})
	out.ref = r
	return out, nil
}

// arrayJoin compiles array.join(id, separator).
func (c *compiler) arrayJoin(recv *cx, x *callX, sc *scope) (cx, error) {
	params := []string{"id", "separator"}
	if recv != nil {
		params = params[1:]
	}
	a, err := c.args(x, params, sc)
	if err != nil {
		return cx{}, err
	}
	if recv != nil {
		a = append([]cx{*recv}, a...)
	}
	if !given(a[0]) || !a[0].arr {
		return cx{}, errAt(x.t, "%s 的第一个参数要是数组", "array.join")
	}
	sep := func(*Machine) string { return "," }
	if given(a[1]) {
		if a[1].k != kStr {
			return cx{}, errAt(a[1].tok, "%s 的参数 %s 要是文字", "array.join", "separator")
		}
		sep = a[1].text()
	}
	id, one := a[0].f, c.elemWriter(a[0].elem)
	return cx{k: kStr, s: func(m *Machine) string {
		with := sep(m)
		var b strings.Builder
		for i, v := range m.array(id(m)) {
			if i > 0 {
				b.WriteString(with)
			}
			b.WriteString(one(m, v, numText))
			if b.Len() > 4*maxText {
				break
			}
		}
		return m.checked(b.String())
	}}, nil
}

// byNumber is whether the elements of the array r go as numbers do.
func (c *compiler) byNumber(r ref) bool { return c.types[r.elem] == nil && r.elem != "string" }

// ordering is how the elements of the array r go: objects by the field
// given, its place among the type's or its name, else by the first. In a
// search, the second is not an element but the field's value.
func (c *compiler) ordering(r ref, field cx, search bool) (ordering, error) {
	u := c.types[r.elem]
	if u == nil {
		if given(field) && r.elem != "" {
			return nil, errAt(field.tok, "sort_field 只能用在自定义类型的数组上")
		}
		if !c.byNumber(r) {
			return byText, nil
		}
		return byNumber, nil
	}
	k := 0
	switch {
	case !given(field):
	case field.k == kStr && field.konst:
		k = slices.IndexFunc(u.fields, func(f *udtField) bool { return f.name == field.ks })
	case field.k == kFloat && field.konst:
		k = int(field.kv)
	default:
		k = -1
	}
	if k < 0 || k >= len(u.fields) || u.fields[k].held() || u.fields[k].obj != "" {
		return nil, errAt(field.tok, "sort_field 要是 %s 的一个数值或文字字段", u.name)
	}
	f := u.fields[k]
	if search {
		return func(m *Machine, x, y float64) int {
			p, ok := m.obj.udts.get(x)
			switch {
			case !ok:
				return 1
			case f.str:
				return strings.Compare(shown(p.strs[f.at]), shown(m.unbox(y)))
			}
			return byNumber(m, p.nums[f.at], y)
		}, nil
	}
	return func(m *Machine, x, y float64) int {
		p, ok1 := m.obj.udts.get(x)
		q, ok2 := m.obj.udts.get(y)
		switch {
		case !ok1 || !ok2:
			return boolInt(!ok1) - boolInt(!ok2)
		case f.str:
			return m.compareText(shown(p.strs[f.at]), shown(q.strs[f.at]))
		}
		return byNumber(m, p.nums[f.at], q.nums[f.at])
	}, nil
}

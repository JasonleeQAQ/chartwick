package pine

import (
	"math"
	"slices"
)

// Maps. A variable holding one holds its id, as for a matrix. The pairs
// stand in the order their keys were first put in.

// maxPairs is Pine's limit on a map's size.
const maxPairs = 50_000

type dict struct {
	at         map[uint64]int // where a key's pair is
	keys, vals []float64
	gone       []bool // pairs taken out, dropped as they become many
	n          int    // the pairs left
	refs       bool   // its values are objects that live while it holds them
}

// keyBits is the key k: 0 and -0 are one, and so is each na.
func keyBits(k float64) uint64 {
	if math.IsNaN(k) {
		return math.Float64bits(nan)
	}
	return math.Float64bits(k + 0)
}

func cloneDict(d *dict) *dict {
	cp := &dict{at: make(map[uint64]int, d.n), refs: d.refs}
	cp.keys, cp.vals = d.pairs()
	cp.keys, cp.vals = slices.Clone(cp.keys), slices.Clone(cp.vals)
	cp.gone, cp.n = make([]bool, len(cp.keys)), len(cp.keys)
	for i, k := range cp.keys {
		cp.at[keyBits(k)] = i
	}
	return cp
}

func (d *dict) get(k float64) float64 {
	if i, ok := d.at[keyBits(k)]; ok {
		return d.vals[i]
	}
	return nan
}

func (d *dict) put(k, v float64) (before float64) {
	b := keyBits(k)
	if i, ok := d.at[b]; ok {
		before, d.vals[i] = d.vals[i], v
		return before
	}
	d.at[b] = len(d.keys)
	d.keys, d.vals, d.gone = append(d.keys, k), append(d.vals, v), append(d.gone, false)
	d.n++
	return nan
}

func (d *dict) remove(k float64) (before float64) {
	b := keyBits(k)
	i, ok := d.at[b]
	if !ok {
		return nan
	}
	before = d.vals[i]
	delete(d.at, b)
	d.gone[i] = true
	if d.n--; len(d.keys) > 2*d.n+16 {
		*d = *cloneDict(d)
	}
	return before
}

// pairs are the keys and the values left, in order.
func (d *dict) pairs() (keys, vals []float64) {
	if d.n == len(d.keys) {
		return d.keys, d.vals
	}
	keys, vals = make([]float64, 0, d.n), make([]float64, 0, d.n)
	for i, k := range d.keys {
		if !d.gone[i] {
			keys, vals = append(keys, k), append(vals, d.vals[i])
		}
	}
	return keys, vals
}

func (m *Machine) newDict(d *dict) float64 {
	m.chargeArray(2*d.n + 4)
	id := m.newID()
	m.obj.dicts.add(id, d, 0)
	m.hasMore(1, dictBytes+int64(d.n)*pairBytes)
	return float64(id)
}

func (m *Machine) dict(id float64) *dict {
	d, ok := m.obj.dicts.get(id)
	if !ok {
		m.runErr("map 是 na")
	}
	return d
}

func (m *Machine) changedDict(id float64) *dict {
	m.dict(id)
	d, _ := m.obj.dicts.editable(id)
	return d
}

func (m *Machine) put(d *dict, k, v float64) float64 {
	n := d.n
	before := d.put(k, v)
	if d.n > n {
		if m.chargeArray(2); d.n > maxPairs {
			m.runErr("map 最多 %d 对", maxPairs)
		}
		m.hasMore(0, pairBytes)
	}
	return before
}

var dictOps = map[string]matOp{
	"size": {nil, "int", func(m *Machine, id float64, _ []float64) float64 { return float64(m.dict(id).n) }},
	"get":  {[]string{"key"}, "elem", func(m *Machine, id float64, v []float64) float64 { return m.dict(id).get(v[0]) }},
	"put": {[]string{"key", "value"}, "elem", func(m *Machine, id float64, v []float64) float64 {
		return m.put(m.changedDict(id), v[0], v[1])
	}},
	"put_all": {[]string{"id2"}, "void", func(m *Machine, id float64, v []float64) float64 {
		from := m.dict(v[0])
		m.work(16 * from.n)
		keys, vals := from.pairs()
		d := m.changedDict(id)
		for i, k := range slices.Clone(keys) {
			m.put(d, k, vals[i])
		}
		return nan
	}},
	"contains": {[]string{"key"}, "bool", func(m *Machine, id float64, v []float64) float64 {
		_, ok := m.dict(id).at[keyBits(v[0])]
		return boolF(ok)
	}},
	"remove": {[]string{"key"}, "elem", func(m *Machine, id float64, v []float64) float64 { return m.changedDict(id).remove(v[0]) }},
	"clear": {nil, "void", func(m *Machine, id float64, _ []float64) float64 {
		d := m.changedDict(id)
		*d = dict{at: map[uint64]int{}, refs: d.refs}
		return nan
	}},
	"copy": {nil, "same", func(m *Machine, id float64, _ []float64) float64 {
		m.work(16 * m.dict(id).n)
		return m.newDict(cloneDict(m.dict(id)))
	}},
	"keys": {nil, "keys", func(m *Machine, id float64, _ []float64) float64 {
		m.work(m.dict(id).n)
		keys, _ := m.dict(id).pairs()
		return m.newArray(slices.Clone(keys), false)
	}},
	"values": {nil, "array", func(m *Machine, id float64, _ []float64) float64 {
		d := m.dict(id)
		m.work(d.n)
		_, vals := d.pairs()
		return m.newArray(slices.Clone(vals), d.refs)
	}},
}

// dictCall compiles map.name(…), or recv.name(…) for a map recv.
func (c *compiler) dictCall(name string, recv *cx, x *callX, sc *scope) (cx, error) {
	c.s.objects, c.s.udts, c.s.arrays = true, true, true
	fn := "map." + name
	if name == "new" && recv == nil {
		if len(x.targs) != 2 {
			return cx{}, errAt(x.t, "%s 的类型要写成 %s<类型, 类型>()", x.fn, x.fn)
		}
		r, _, err := c.typeRef("map<"+x.targs[0]+","+x.targs[1]+">", x.t)
		if err != nil {
			return cx{}, err
		}
		if k := r.keyRef(); k.num == "" && !k.isEnum() {
			return cx{}, errAt(x.t, "map 的键要是 int、float、bool、string、color 或 enum")
		}
		if len(x.args) > 0 {
			return cx{}, tooMany(x.args[0].x.at(), x.fn, nil)
		}
		refs := c.live(r.elem)
		out := numX(func(m *Machine) float64 { return m.newDict(&dict{at: map[uint64]int{}, refs: refs}) })
		out.ref = r
		return out, nil
	}
	op, ok := dictOps[name]
	if !ok {
		return cx{}, c.noFunc(x.t, fn)
	}
	a, err := c.heldArgs(fn, recv, op.params, x, sc)
	if err != nil {
		return cx{}, err
	}
	if !a[0].dict {
		return cx{}, errAt(x.t, "%s 的第一个参数要是 map", fn)
	}
	for i, p := range op.params {
		switch v := a[i+1]; p {
		case "key":
			if fitOf(a[0].keyRef(), a[0].key == "string", v) == fitNone {
				return cx{}, errAt(v.tok, "%s：这里放的是 %s，给的是 %s", fn, refText(a[0].keyRef()), valueText(v))
			}
			a[i+1] = boxed(v)
		case "value":
			if err := c.fitElem(fn, a[0].ref, v); err != nil {
				return cx{}, err
			}
			a[i+1] = boxed(v)
		case "id2":
			if !v.dict || v.key != a[0].key {
				return cx{}, errAt(v.tok, "%s 的参数 %s 不对", fn, p)
			}
		}
	}
	return c.heldCall(a, op.gives, x, op.run), nil
}

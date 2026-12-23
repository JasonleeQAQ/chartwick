package pine

import (
	"math"
	"slices"
)

// The calls on arrays as they run. The values given are worked out first,
// then the array.

// arrayRun is op, the function name, on the array id with the values rest.
func (c *compiler) arrayRun(name string, op arrOp, id cx, rest []cx, pos int32) func(m *Machine) float64 {
	of, with := c.operand(id), make([]num, len(rest))
	for i, v := range rest {
		if with[i] = c.operand(naX); given(v) {
			with[i] = c.operand(v)
		}
	}
	switch name { // what scripts call in their loops
	case "size":
		return func(m *Machine) float64 {
			h := of.get(m)
			m.at = pos
			return float64(len(m.array(h)))
		}
	case "get":
		k := with[0]
		return func(m *Machine) float64 {
			i := k.get(m)
			h := of.get(m)
			m.at = pos
			a := m.array(h)
			if i != i {
				return nan
			}
			return a[m.index(i, len(a), len(a))]
		}
	case "set":
		k, x := with[0], with[1]
		return func(m *Machine) float64 {
			i := k.get(m)
			v := x.get(m)
			h := of.get(m)
			m.at = pos
			a := m.array(h)
			if i != i {
				return nan
			}
			j := m.index(i, len(a), len(a))
			m.arrs.changing(int(h), j, false)
			a[j] = v
			return nan
		}
	case "push":
		x := with[0]
		return func(m *Machine) float64 {
			v := x.get(m)
			h := of.get(m)
			m.at = pos
			a := m.array(h)
			m.arrs.changing(int(h), -1, false)
			store(m, h, append(a, v))
			return nan
		}
	}
	kept, weight := keeps[name], arrayWork(name)
	return func(m *Machine) float64 {
		var v [3]float64
		for i := range with {
			v[i] = with[i].get(m)
		}
		h := of.get(m)
		m.at = pos
		a := m.array(h)
		if weight > 0 {
			m.work(weight * len(a) / 4)
		}
		if m.arrs.recording {
			switch kept {
			case keepSize:
				m.arrs.changing(int(h), -1, false)
			case keepLast:
				m.arrs.changing(int(h), len(a)-1, false)
			case keepAll:
				m.arrs.changing(int(h), -1, true)
			}
		}
		return op.run(m, h, a, v)
	}
}

// keeps is what a function that changes an array has to have kept of it, for
// the bar to be run again: how many elements there were, the last one as
// well, or all.
var keeps = map[string]int{
	"concat": keepSize, "pop": keepLast,
	"clear": keepAll, "shift": keepAll, "remove": keepAll, "fill": keepAll, "reverse": keepAll, "insert": keepAll, "unshift": keepAll,
}

const (
	keepSize = iota + 1
	keepLast
	keepAll
)

// runOrdered is run, the function name of orderOps, on the array id with the
// value key.
func runOrdered(name string, run orderRun, id, key num, by ordering, numeric bool, pos int32) func(m *Machine) float64 {
	if numeric {
		if find := searches[name]; find != nil {
			return func(m *Machine) float64 {
				v := key.get(m)
				h := id.get(m)
				m.at = pos
				return find(m.array(h), v)
			}
		} else if name == "sort" {
			run = sortNumbers
		}
	}
	sorts, orders := name == "sort", name == "sort" || name == "sort_indices"
	return func(m *Machine) float64 {
		v := key.get(m)
		h := id.get(m)
		m.at = pos
		a := m.array(h)
		if orders {
			m.work(4 * len(a))
		}
		if sorts {
			m.arrs.changing(int(h), -1, true)
		}
		return run(m, a, v, by)
	}
}

// sortNumbers is orderOps's sort for an array of numbers, to the same result.
func sortNumbers(m *Machine, a []float64, v float64, by ordering) float64 {
	if slices.ContainsFunc(a, func(x float64) bool { return x != x || x == 0 && math.Signbit(x) }) {
		return orderOps["sort"].run(m, a, v, by) // where the order of those alike shows
	}
	slices.Sort(a)
	if v < 0 {
		slices.Reverse(a)
	}
	return nan
}

// searches are the searches of orderOps for arrays of numbers, to the same
// results.
var searches = map[string]func(a []float64, v float64) float64{
	"binary_search": func(a []float64, v float64) float64 {
		if i := lowerBound(a, v); i < len(a) && eqNa(a[i], v) {
			return float64(i)
		}
		return -1
	},
	"binary_search_leftmost": func(a []float64, v float64) float64 {
		i := lowerBound(a, v)
		if i < len(a) && eqNa(a[i], v) {
			return float64(i)
		}
		return float64(max(i-1, 0))
	},
	"binary_search_rightmost": func(a []float64, v float64) float64 {
		j := upperBound(a, v)
		if j > 0 && eqNa(a[j-1], v) {
			return float64(j - 1)
		}
		return float64(j)
	},
}

// lowerBound is where the first element of a not below v is, na being above
// all numbers. It looks at the places slices.BinarySearchFunc does: on an
// array out of order those decide what is found.
func lowerBound(a []float64, v float64) int {
	i, j := 0, len(a)
	for i < j {
		h := int(uint(i+j) >> 1)
		if a[h] < v {
			i = h + 1
		} else if v == v || a[h] != a[h] {
			j = h
		} else { // a number is below na
			i = h + 1
		}
	}
	return i
}

// upperBound is where the first element of a above v is: none is above na.
func upperBound(a []float64, v float64) int {
	if v != v {
		return len(a)
	}
	i, j := 0, len(a)
	for i < j {
		h := int(uint(i+j) >> 1)
		if a[h] <= v {
			i = h + 1
		} else {
			j = h
		}
	}
	return i
}

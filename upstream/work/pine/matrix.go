package pine

import (
	"math"
	"slices"
	"strings"

	"candle/lang"
)

// Matrices. A variable holding one holds its id, from the count objects
// have theirs from; one lives while a var reaches it (see sweep), and is put
// back as the newest bar began when that runs again.

// matrix is a table of rows by cols elements, row by row.
type matrix struct {
	rows, cols int
	v          []float64
	refs       bool // its elements are objects that live while it holds them
}

func cloneMatrix(x *matrix) *matrix {
	cp := *x
	cp.v = slices.Clone(x.v)
	return &cp
}

func (x *matrix) row(i int) []float64 { return slices.Clone(x.v[i*x.cols : (i+1)*x.cols]) }

func (x *matrix) col(j int) []float64 {
	out := make([]float64, x.rows)
	for i := range out {
		out[i] = x.v[i*x.cols+j]
	}
	return out
}

func (x *matrix) at(i, j int) float64 { return x.v[i*x.cols+j] }

func (m *Machine) newMatrix(x *matrix) float64 {
	if x.rows*x.cols > maxArray {
		m.runErr("矩阵最多 %d 个元素", maxArray)
	}
	m.chargeArray(len(x.v) + 1)
	id := m.newID()
	m.obj.mats.add(id, x, 0)
	m.hasMore(1, matBytes+int64(len(x.v))*numberSize)
	return float64(id)
}

func (m *Machine) matrix(id float64) *matrix {
	x, ok := m.obj.mats.get(id)
	if !ok {
		m.runErr("矩阵是 na")
	}
	return x
}

// changed is the matrix id, to be changed: kept as it was for the newest
// bar to run again from.
func (m *Machine) changed(id float64) *matrix {
	m.matrix(id)
	x, _ := m.obj.mats.editable(id)
	return x
}

// matOp is a function on a matrix: its parameters after the matrix, those
// ending in ? may be left out, and what it gives: "void", "matrix" of the
// same elements, "array" of them, "elem" one of them, "floatMatrix",
// "floats" or a type.
type matOp struct {
	params []string
	gives  string
	run    func(m *Machine, id float64, v []float64) float64
}

// place is the row or column v, of n, or, of a place to put one, n itself.
func (m *Machine) place(v float64, n int, what string) int {
	if math.IsNaN(v) || v < 0 || int(v) >= n {
		m.runErr("矩阵的%s %v 超出范围（一共 %d）", lang.W(what), v, n)
	}
	return int(v)
}

const rowText, colText = "行|矩阵", "列|矩阵"

func onMatrix(gives string, f func(m *Machine, x *matrix) float64) matOp {
	return matOp{gives: gives, run: func(m *Machine, id float64, _ []float64) float64 {
		x := m.matrix(id)
		m.work(len(x.v) / 2)
		return f(m, x)
	}}
}

func testMatrix(square bool, f func(x *matrix) bool) matOp {
	return onMatrix("bool", func(_ *Machine, x *matrix) float64 { return boolF((!square || x.rows == x.cols) && f(x)) })
}

// every is whether f holds of each element.
func (x *matrix) every(f func(i, j int, v float64) bool) bool {
	for k, v := range x.v {
		if !f(k/x.cols, k%x.cols, v) {
			return false
		}
	}
	return true
}

func (m *Machine) square(x *matrix) {
	if x.rows != x.cols {
		m.runErr("矩阵要是方的，这里是 %d 行 %d 列", x.rows, x.cols)
	}
}

// swap changes the rows a and b of x, or its columns.
func (x *matrix) swap(a, b int, rows bool) {
	if rows {
		for j := range x.cols {
			x.v[a*x.cols+j], x.v[b*x.cols+j] = x.v[b*x.cols+j], x.v[a*x.cols+j]
		}
		return
	}
	for i := range x.rows {
		x.v[i*x.cols+a], x.v[i*x.cols+b] = x.v[i*x.cols+b], x.v[i*x.cols+a]
	}
}

func (x *matrix) transposed() *matrix {
	out := &matrix{rows: x.cols, cols: x.rows, v: make([]float64, 0, len(x.v)), refs: x.refs}
	for j := range x.cols {
		out.v = append(out.v, x.col(j)...)
	}
	return out
}

// insert puts vals in as row, or column, k.
func (x *matrix) insert(k int, vals []float64, row bool) {
	if row {
		if x.rows == 0 {
			x.cols = len(vals)
		}
		x.v = slices.Insert(x.v, k*x.cols, vals...)
		x.rows++
		return
	}
	if x.cols == 0 {
		x.rows = len(vals)
	}
	out := make([]float64, 0, len(x.v)+x.rows)
	for i := range x.rows {
		r := x.v[i*x.cols : (i+1)*x.cols]
		out = append(append(append(out, r[:k]...), vals[i]), r[k:]...)
	}
	x.v, x.cols = out, x.cols+1
}

// addTo is add_row and add_col.
func addTo(row bool) func(m *Machine, id float64, v []float64) float64 {
	return func(m *Machine, id float64, v []float64) float64 {
		x := m.changed(id)
		n, across, what := x.rows, x.cols, rowText
		if !row {
			n, across, what = x.cols, x.rows, colText
		}
		vals := make([]float64, across)
		for i := range vals {
			vals[i] = nan
		}
		if !math.IsNaN(v[1]) {
			vals = m.array(v[1])
			if n > 0 && len(vals) != across {
				m.runErr("数组有 %d 个元素，矩阵的这一%s要 %d 个", len(vals), lang.W(what), across)
			}
		}
		k := n
		if !math.IsNaN(v[0]) {
			k = m.place(v[0], n+1, what)
		}
		m.chargeArray(len(vals))
		if len(x.v)+len(vals) > maxArray {
			m.runErr("矩阵最多 %d 个元素", maxArray)
		}
		m.hasMore(0, int64(len(vals))*numberSize)
		x.insert(k, vals, row)
		return nan
	}
}

// drop is remove_row and remove_col: what it takes out it gives.
func drop(row bool) func(m *Machine, id float64, v []float64) float64 {
	return func(m *Machine, id float64, v []float64) float64 {
		x := m.changed(id)
		n, what := x.rows, rowText
		if !row {
			n, what = x.cols, colText
		}
		if math.IsNaN(v[0]) {
			v[0] = float64(n - 1)
		}
		k := m.place(v[0], n, what)
		var gone []float64
		if row {
			gone = x.row(k)
			x.v = slices.Delete(x.v, k*x.cols, (k+1)*x.cols)
			x.rows--
		} else {
			gone = x.col(k)
			t := x.transposed()
			t.v = slices.Delete(t.v, k*t.cols, (k+1)*t.cols)
			t.rows--
			*x = *t.transposed()
		}
		return m.newArray(gone, x.refs)
	}
}

// each is a matrix of f of x's elements and y's, or the number y.
func each(f func(a, b float64) float64) func(m *Machine, x *matrix, y *matrix, k float64) *matrix {
	return func(m *Machine, x, y *matrix, k float64) *matrix {
		if y != nil && (x.rows != y.rows || x.cols != y.cols) {
			m.runErr("两个矩阵的大小不同：%d×%d 和 %d×%d", x.rows, x.cols, y.rows, y.cols)
		}
		out := &matrix{rows: x.rows, cols: x.cols, v: make([]float64, len(x.v))}
		for i, a := range x.v {
			b := k
			if y != nil {
				b = y.v[i]
			}
			out.v[i] = f(a, b)
		}
		return out
	}
}

var addMat, subMat = each(func(a, b float64) float64 { return a + b }), each(func(a, b float64) float64 { return a - b })

func (m *Machine) product(x, y *matrix) *matrix {
	if x.cols != y.rows {
		m.runErr("矩阵乘不了：左边 %d 列，右边 %d 行", x.cols, y.rows)
	}
	if x.rows*y.cols > maxArray {
		m.runErr("矩阵最多 %d 个元素", maxArray)
	}
	m.work(x.rows * x.cols * y.cols)
	out := &matrix{rows: x.rows, cols: y.cols, v: make([]float64, x.rows*y.cols)}
	for i := range x.rows {
		for k := range x.cols {
			a := x.at(i, k)
			for j := range y.cols {
				out.v[i*y.cols+j] += a * y.at(k, j)
			}
		}
	}
	return out
}

func eye(n int) *matrix {
	out := &matrix{rows: n, cols: n, v: make([]float64, n*n)}
	for i := range n {
		out.v[i*n+i] = 1
	}
	return out
}

// work counts n small steps of a function of its own loop, 16 for one of a
// script's.
func (m *Machine) work(n int) {
	m.steps += int64(n / 16)
	m.step()
}

var matOps map[string]matOp

func init() {
	arrayOf := func(m *Machine, v []float64, x *matrix) float64 { return m.newArray(v, x.refs) }
	stat := func(gives string, f func(v []float64) float64) matOp {
		return onMatrix(gives, func(_ *Machine, x *matrix) float64 { return f(x.v) })
	}
	matOps = map[string]matOp{
		"rows":           onMatrix("int", func(_ *Machine, x *matrix) float64 { return float64(x.rows) }),
		"columns":        onMatrix("int", func(_ *Machine, x *matrix) float64 { return float64(x.cols) }),
		"elements_count": onMatrix("int", func(_ *Machine, x *matrix) float64 { return float64(len(x.v)) }),
		"get": {[]string{"row", "column"}, "elem", func(m *Machine, id float64, v []float64) float64 {
			x := m.matrix(id)
			return x.at(m.place(v[0], x.rows, rowText), m.place(v[1], x.cols, colText))
		}},
		"set": {[]string{"row", "column", "value"}, "void", func(m *Machine, id float64, v []float64) float64 {
			x := m.changed(id)
			x.v[m.place(v[0], x.rows, rowText)*x.cols+m.place(v[1], x.cols, colText)] = v[2]
			return nan
		}},
		"row": {[]string{"row"}, "array", func(m *Machine, id float64, v []float64) float64 {
			x := m.matrix(id)
			return arrayOf(m, x.row(m.place(v[0], x.rows, rowText)), x)
		}},
		"col": {[]string{"column"}, "array", func(m *Machine, id float64, v []float64) float64 {
			x := m.matrix(id)
			return arrayOf(m, x.col(m.place(v[0], x.cols, colText)), x)
		}},
		"add_row":    {[]string{"row?", "array_id?"}, "void", addTo(true)},
		"add_col":    {[]string{"column?", "array_id?"}, "void", addTo(false)},
		"remove_row": {[]string{"row?"}, "array", drop(true)},
		"remove_col": {[]string{"column?"}, "array", drop(false)},
		"swap_rows": {[]string{"row1", "row2"}, "void", func(m *Machine, id float64, v []float64) float64 {
			x := m.changed(id)
			x.swap(m.place(v[0], x.rows, rowText), m.place(v[1], x.rows, rowText), true)
			return nan
		}},
		"swap_columns": {[]string{"column1", "column2"}, "void", func(m *Machine, id float64, v []float64) float64 {
			x := m.changed(id)
			x.swap(m.place(v[0], x.cols, colText), m.place(v[1], x.cols, colText), false)
			return nan
		}},
		"copy": onMatrix("matrix", func(m *Machine, x *matrix) float64 { return m.newMatrix(cloneMatrix(x)) }),
		"fill": {[]string{"value", "from_row?", "to_row?", "from_column?", "to_column?"}, "void", func(m *Machine, id float64, v []float64) float64 {
			x := m.changed(id)
			r0, r1, c0, c1 := m.window(x, v[1:])
			for i := r0; i < r1; i++ {
				for j := c0; j < c1; j++ {
					x.v[i*x.cols+j] = v[0]
				}
			}
			return nan
		}},
		"submatrix": {[]string{"from_row?", "to_row?", "from_column?", "to_column?"}, "matrix", func(m *Machine, id float64, v []float64) float64 {
			x := m.matrix(id)
			r0, r1, c0, c1 := m.window(x, v)
			out := &matrix{rows: r1 - r0, cols: c1 - c0, refs: x.refs}
			for i := r0; i < r1; i++ {
				out.v = append(out.v, x.v[i*x.cols+c0:i*x.cols+c1]...)
			}
			return m.newMatrix(out)
		}},
		"reshape": {[]string{"rows", "columns"}, "void", func(m *Machine, id float64, v []float64) float64 {
			x := m.changed(id)
			if !(v[0] >= 0 && v[1] >= 0 && v[0] <= maxArray && v[1] <= maxArray) || int(v[0])*int(v[1]) != len(x.v) {
				m.runErr("%d 个元素的矩阵排不成 %v 行 %v 列", len(x.v), v[0], v[1])
			}
			x.rows, x.cols = int(v[0]), int(v[1])
			return nan
		}},
		"reverse": {nil, "void", func(m *Machine, id float64, _ []float64) float64 {
			slices.Reverse(m.changed(id).v)
			return nan
		}},
		"transpose": onMatrix("matrix", func(m *Machine, x *matrix) float64 { return m.newMatrix(x.transposed()) }),
		"concat": {[]string{"id2"}, "same", func(m *Machine, id float64, v []float64) float64 {
			y := m.matrix(v[0])
			more, rows, cols := slices.Clone(y.v), y.rows, y.cols
			x := m.changed(id)
			if len(x.v) == 0 {
				x.cols = cols
			}
			if x.cols != cols {
				m.runErr("两个矩阵的列数不同：%d 和 %d", x.cols, cols)
			}
			if len(x.v)+len(more) > maxArray {
				m.runErr("矩阵最多 %d 个元素", maxArray)
			}
			m.chargeArray(len(more))
			m.hasMore(0, int64(len(more))*numberSize)
			x.v, x.rows = append(x.v, more...), x.rows+rows
			return id
		}},
		"sort": {[]string{"column?", "order?"}, "void", func(m *Machine, id float64, v []float64) float64 {
			x := m.changed(id)
			m.work(len(x.v) + 16*x.rows)
			k := m.place(nzOr(v[0], 0), x.cols, colText)
			rows := make([][]float64, x.rows)
			for i := range rows {
				rows[i] = x.row(i)
			}
			slices.SortStableFunc(rows, func(p, q []float64) int {
				a, b := p[k], q[k]
				if v[1] < 0 && !math.IsNaN(a) && !math.IsNaN(b) {
					a, b = b, a
				}
				return byNumber(m, a, b)
			})
			x.v = slices.Concat(rows...)
			return nan
		}},

		"avg":    stat("float", func(v []float64) float64 { return mean(numbers(v)) }),
		"max":    stat("elem", highest),
		"min":    stat("elem", lowest),
		"mode":   stat("elem", modeOf),
		"median": stat("float", func(v []float64) float64 { return percentile(v, 50) }),

		"det": onMatrix("float", func(m *Machine, x *matrix) float64 {
			m.square(x)
			m.work(x.rows * x.rows * x.rows)
			_, d, _ := x.eliminate(nil)
			return d
		}),
		"inv": onMatrix("floatMatrix", func(m *Machine, x *matrix) float64 {
			m.square(x)
			m.work(x.rows * x.rows * x.rows)
			out, _, rank := x.eliminate(eye(x.rows))
			if rank < x.rows {
				return nan
			}
			return m.newMatrix(out)
		}),
		"pinv": onMatrix("floatMatrix", func(m *Machine, x *matrix) float64 { return m.newMatrix(m.pseudoInverse(x)) }),
		"rank": onMatrix("int", func(m *Machine, x *matrix) float64 {
			m.work(x.rows * x.cols * min(x.rows, x.cols))
			_, _, r := x.eliminate(nil)
			return float64(r)
		}),
		"trace": onMatrix("float", func(m *Machine, x *matrix) float64 {
			m.square(x)
			s := 0.0
			for i := range x.rows {
				s += x.at(i, i)
			}
			return s
		}),
		"eigenvalues": onMatrix("floats", func(m *Machine, x *matrix) float64 {
			m.square(x)
			vals, _ := m.eigen(x)
			return m.newArray(vals, false)
		}),
		"eigenvectors": onMatrix("floatMatrix", func(m *Machine, x *matrix) float64 {
			m.square(x)
			_, vecs := m.eigen(x)
			return m.newMatrix(vecs)
		}),
		"pow": {[]string{"power"}, "matrix", func(m *Machine, id float64, v []float64) float64 {
			x := m.matrix(id)
			m.square(x)
			if !(v[0] >= 0) {
				m.runErr("matrix.pow 的次数要是 0 或正整数")
			}
			out, sq := eye(x.rows), x
			for n := uint64(v[0]); n > 0; n >>= 1 {
				if n&1 == 1 {
					out = m.product(out, sq)
				}
				if n > 1 {
					sq = m.product(sq, sq)
				}
			}
			return m.newMatrix(out)
		}},
		"kron": {[]string{"id2"}, "matrix", func(m *Machine, id float64, v []float64) float64 {
			x, y := m.matrix(id), m.matrix(v[0])
			if len(x.v)*len(y.v) > maxArray {
				m.runErr("矩阵最多 %d 个元素", maxArray)
			}
			out := &matrix{rows: x.rows * y.rows, cols: x.cols * y.cols}
			for i := range out.rows {
				for j := range out.cols {
					out.v = append(out.v, x.at(i/y.rows, j/y.cols)*y.at(i%y.rows, j%y.cols))
				}
			}
			return m.newMatrix(out)
		}},

		"is_square": testMatrix(true, func(*matrix) bool { return true }),
		"is_zero":   testMatrix(false, func(x *matrix) bool { return x.every(func(_, _ int, v float64) bool { return v == 0 }) }),
		"is_binary": testMatrix(false, func(x *matrix) bool { return x.every(func(_, _ int, v float64) bool { return v == 0 || v == 1 }) }),
		"is_identity": testMatrix(true, func(x *matrix) bool {
			return x.every(func(i, j int, v float64) bool { return v == boolF(i == j) })
		}),
		"is_diagonal": testMatrix(true, func(x *matrix) bool { return x.every(func(i, j int, v float64) bool { return i == j || v == 0 }) }),
		"is_antidiagonal": testMatrix(true, func(x *matrix) bool {
			return x.every(func(i, j int, v float64) bool { return i+j == x.rows-1 || v == 0 })
		}),
		"is_symmetric": testMatrix(true, (*matrix).symmetric),
		"is_antisymmetric": testMatrix(true, func(x *matrix) bool {
			return x.every(func(i, j int, v float64) bool { return v == -x.at(j, i) })
		}),
		"is_triangular": testMatrix(true, func(x *matrix) bool {
			return x.every(func(i, j int, v float64) bool { return i <= j || v == 0 }) ||
				x.every(func(i, j int, v float64) bool { return i >= j || v == 0 })
		}),
		"is_stochastic": testMatrix(false, func(x *matrix) bool {
			for i := range x.rows {
				s := 0.0
				for _, v := range x.v[i*x.cols : (i+1)*x.cols] {
					if !(v >= 0) {
						return false
					}
					s += v
				}
				if math.Abs(s-1) > 1e-9 {
					return false
				}
			}
			return true
		}),
	}
}

func (x *matrix) symmetric() bool {
	return x.every(func(i, j int, v float64) bool { return v == x.at(j, i) })
}

// window is the rows and the columns v gives, from and past the last.
func (m *Machine) window(x *matrix, v []float64) (r0, r1, c0, c1 int) {
	at := func(v float64, def, n int, what string) int {
		if math.IsNaN(v) {
			return def
		}
		return m.place(v, n+1, what)
	}
	r0, r1 = at(v[0], 0, x.rows, rowText), at(v[1], x.rows, x.rows, rowText)
	c0, c1 = at(v[2], 0, x.cols, colText), at(v[3], x.cols, x.cols, colText)
	if r1 < r0 || c1 < c0 {
		m.runErr("矩阵的范围不对：结束在开始前面")
	}
	return
}

// matrixCall compiles matrix.name(…), or recv.name(…) for a matrix recv.
func (c *compiler) matrixCall(name string, recv *cx, x *callX, sc *scope) (cx, error) {
	c.s.objects, c.s.udts, c.s.arrays = true, true, true
	fn := "matrix." + name
	if name == "new" && recv == nil {
		return c.newMatrixCall(x, sc)
	}
	if name == "mult" || name == "sum" || name == "diff" {
		return c.matrixMath(name, recv, x, sc)
	}
	op, ok := matOps[name]
	if !ok {
		return cx{}, c.noFunc(x.t, fn)
	}
	a, err := c.heldArgs(fn, recv, op.params, x, sc)
	if err != nil {
		return cx{}, err
	}
	if !a[0].mat {
		return cx{}, errAt(x.t, "%s 的第一个参数要是矩阵", fn)
	}
	for i, p := range op.params {
		switch p {
		case "value":
			if err := c.fitElem(fn, a[0].ref, a[i+1]); err != nil {
				return cx{}, err
			}
			a[i+1] = boxed(a[i+1])
		case "array_id?", "id2":
			if v := a[i+1]; given(v) && !isNaX(v) && !(v.arr && p != "id2" || v.mat && p == "id2") {
				return cx{}, errAt(v.tok, "%s 的参数 %s 不对", fn, strings.TrimSuffix(p, "?"))
			}
		}
	}
	return c.heldCall(a, op.gives, x, op.run), nil
}

// heldArgs are the arguments of a function on a matrix or a map, that
// first; one whose name ends in ? may be left out.
func (c *compiler) heldArgs(fn string, recv *cx, params []string, x *callX, sc *scope) ([]cx, error) {
	names := make([]string, 0, len(params)+1)
	if recv == nil {
		names = append(names, "id")
	}
	for _, p := range params {
		names = append(names, strings.TrimSuffix(p, "?"))
	}
	a, err := c.argsOf(fn, x, names, sc)
	if err != nil {
		return nil, err
	}
	if recv != nil {
		a = append([]cx{*recv}, a...)
	}
	for i, v := range a {
		if !given(v) && (i == 0 || !strings.HasSuffix(params[i-1], "?")) {
			return nil, lacks(x.t, fn, append([]string{"id"}, params...)[i])
		}
	}
	return a, nil
}

// heldCall is run given the values of a, the first the matrix or the map,
// giving what gives says.
func (c *compiler) heldCall(a []cx, gives string, x *callX, run func(m *Machine, id float64, v []float64) float64) cx {
	of, pos := a[0].ref, int32(x.t.start)
	out := numX(func(m *Machine) float64 {
		var buf [6]float64
		v := buf[:0]
		for _, e := range a {
			if given(e) {
				v = append(v, e.f(m))
			} else {
				v = append(v, nan)
			}
		}
		m.at = pos
		return run(m, v[0], v[1:])
	})
	switch gives {
	case "void":
		return cx{k: kVoid, f: out.f}
	case "matrix", "same":
		out.ref = of
	case "floatMatrix":
		out.ref = ref{mat: true, elem: "float"}
	case "floats":
		out.ref = ref{arr: true, elem: "float"}
	case "array":
		out.ref = ref{arr: true, elem: of.elem}
	case "keys":
		out.ref = ref{arr: true, elem: of.key}
	case "elem":
		out.ref = of.elemRef()
		return unboxed(out)
	default:
		out.num = gives
	}
	return out
}

func (c *compiler) newMatrixCall(x *callX, sc *scope) (cx, error) {
	if len(x.targs) != 1 {
		return cx{}, errAt(x.t, "%s 的类型要写成 %s<类型>(…)", x.fn, x.fn)
	}
	r, _, err := c.typeRef("matrix<"+x.targs[0]+">", x.t)
	if err != nil {
		return cx{}, err
	}
	a, err := c.argsOf(x.fn, x, []string{"rows", "columns", "initial_value"}, sc)
	if err != nil {
		return cx{}, err
	}
	rows, cols, init := or(a[0], 0), or(a[1], 0), or(a[2], nan)
	if rows.k != kFloat || cols.k != kFloat {
		return cx{}, errAt(x.t, "%s 的参数要是数值", x.fn)
	}
	if err := c.fitElem(x.fn, r, init); err != nil {
		return cx{}, err
	}
	if r.elem == "bool" && !given(a[2]) {
		init = konstX(0)
	}
	init = boxed(init)
	refs := c.live(r.elem)
	pos := int32(x.t.start)
	out := numX(func(m *Machine) float64 {
		nr, nc, v := rows.f(m), cols.f(m), init.f(m)
		m.at = pos
		if !(nr >= 0 && nc >= 0 && nr <= maxArray && nc <= maxArray && nr*nc <= maxArray) {
			m.runErr("矩阵的大小 %v×%v 不对，最多 %d 个元素", nr, nc, maxArray)
		}
		x := &matrix{rows: int(nr), cols: int(nc), v: make([]float64, int(nr)*int(nc)), refs: refs}
		for i := range x.v {
			x.v[i] = v
		}
		return m.newMatrix(x)
	})
	out.ref = r
	return out, nil
}

// matrixMath compiles matrix.mult, sum and diff: of two matrices, or a
// matrix and a number; mult's second may be an array, a column, giving one.
func (c *compiler) matrixMath(name string, recv *cx, x *callX, sc *scope) (cx, error) {
	fn := "matrix." + name
	params := []string{"id1", "id2"}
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
	l, r := a[0], a[1]
	if !given(l) || !given(r) || !l.mat || r.k != kFloat || r.dict || r.arr && name != "mult" {
		return cx{}, errAt(x.t, "%s 要一个矩阵，和一个矩阵或数", fn)
	}
	pos := int32(x.t.start)
	out := numX(func(m *Machine) float64 {
		lh, rh := l.f(m), r.f(m)
		m.at = pos
		x := m.matrix(lh)
		switch {
		case r.arr:
			v := m.array(rh)
			return m.newArray(m.product(x, &matrix{rows: len(v), cols: 1, v: v}).v, false)
		case r.mat && name == "mult":
			return m.newMatrix(m.product(x, m.matrix(rh)))
		case name == "mult":
			return m.newMatrix(each(func(a, b float64) float64 { return a * b })(m, x, nil, rh))
		}
		do := addMat
		if name == "diff" {
			do = subMat
		}
		if r.mat {
			return m.newMatrix(do(m, x, m.matrix(rh), 0))
		}
		return m.newMatrix(do(m, x, nil, rh))
	})
	out.ref = ref{mat: true, elem: l.elem}
	if r.arr {
		out.ref = ref{arr: true, elem: l.elem}
	}
	if r.elem == "float" || r.num == "float" {
		out.elem = "float"
	}
	return out, nil
}

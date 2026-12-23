package pine

import (
	"math"
	"slices"
)

// The linear algebra behind matrix.det, inv, pinv, rank and eigen….

// scale is x's largest element without its sign, what is small in x being
// told by it.
func (x *matrix) scale() float64 {
	s := 0.0
	for _, v := range x.v {
		s = max(s, math.Abs(v))
	}
	return s
}

// eliminate works x down to the identity by Gauss and Jordan's steps, with
// the largest pivot of each column, doing the same to rhs when given: that
// of the identity is x's inverse. It gives x's determinant and rank too.
func (x *matrix) eliminate(rhs *matrix) (*matrix, float64, int) {
	w := cloneMatrix(x)
	det, rank := 1.0, 0
	small := x.scale() * float64(max(x.rows, x.cols)) * 1e-14
	for j := 0; j < w.cols && rank < w.rows; j++ {
		p := rank
		for i := rank + 1; i < w.rows; i++ {
			if math.Abs(w.at(i, j)) > math.Abs(w.at(p, j)) {
				p = i
			}
		}
		pivot := w.at(p, j)
		if math.IsNaN(pivot) {
			return rhs, nan, 0
		}
		if math.Abs(pivot) <= small {
			det = 0
			continue
		}
		if p != rank {
			w.swap(p, rank, true)
			if rhs != nil {
				rhs.swap(p, rank, true)
			}
			det = -det
		}
		det *= pivot
		for i := range w.rows {
			if rhs == nil && i <= rank || i == rank {
				continue
			}
			if f := w.at(i, j) / pivot; f != 0 {
				w.addRow(i, rank, -f)
				if rhs != nil {
					rhs.addRow(i, rank, -f)
				}
			}
		}
		if rhs != nil {
			for k := range rhs.cols {
				rhs.v[rank*rhs.cols+k] /= pivot
			}
			for k := range w.cols {
				w.v[rank*w.cols+k] /= pivot
			}
		}
		rank++
	}
	if rank < x.rows {
		det = 0
	}
	return rhs, det, rank
}

func (x *matrix) addRow(to, from int, f float64) {
	for k := range x.cols {
		x.v[to*x.cols+k] += f * x.v[from*x.cols+k]
	}
}

// jacobi is the eigenvalues of the symmetric x, and its eigenvectors as
// columns, by Jacobi's rotations.
func (m *Machine) jacobi(x *matrix) ([]float64, *matrix) {
	n := x.rows
	a, v := cloneMatrix(x), eye(n)
	for range 60 {
		off := 0.0
		for i := range n {
			for j := range i {
				off += a.at(i, j) * a.at(i, j)
			}
		}
		if s := x.scale(); !(off > s*s*1e-30) {
			break
		}
		m.work(n * n * n)
		for p := range n {
			for q := p + 1; q < n; q++ {
				if a.at(p, q) == 0 {
					continue
				}
				th := (a.at(q, q) - a.at(p, p)) / (2 * a.at(p, q))
				t := 1 / (math.Abs(th) + math.Sqrt(th*th+1))
				if th < 0 {
					t = -t
				}
				cs := 1 / math.Sqrt(t*t+1)
				sn := t * cs
				for k := range n {
					i, j := k*n+p, k*n+q
					a.v[i], a.v[j] = cs*a.v[i]-sn*a.v[j], sn*a.v[i]+cs*a.v[j]
					v.v[i], v.v[j] = cs*v.v[i]-sn*v.v[j], sn*v.v[i]+cs*v.v[j]
				}
				for k := range n {
					i, j := p*n+k, q*n+k
					a.v[i], a.v[j] = cs*a.v[i]-sn*a.v[j], sn*a.v[i]+cs*a.v[j]
				}
			}
		}
	}
	vals := make([]float64, n)
	for i := range vals {
		vals[i] = a.at(i, i)
	}
	return vals, v
}

// pseudoInverse is x's Moore and Penrose inverse: with x'x = V D V', it is
// V D⁺ V' x', D⁺ the inverses of what is not zero in D.
func (m *Machine) pseudoInverse(x *matrix) *matrix {
	if slices.ContainsFunc(x.v, math.IsNaN) {
		out := x.transposed()
		for i := range out.v {
			out.v[i] = nan
		}
		return out
	}
	t := x.transposed()
	vals, v := m.jacobi(m.product(t, x))
	top := 0.0
	for _, d := range vals {
		top = max(top, d)
	}
	vd := cloneMatrix(v)
	for j, d := range vals {
		inv := 0.0
		if d > top*1e-13 {
			inv = 1 / d
		}
		for i := range vd.rows {
			vd.v[i*vd.cols+j] *= inv
		}
	}
	return m.product(m.product(vd, v.transposed()), t)
}

// eigen is x's eigenvalues, the largest first, na for one that is not real,
// and its eigenvectors of length 1 as columns.
func (m *Machine) eigen(x *matrix) ([]float64, *matrix) {
	n := x.rows
	if n == 0 {
		return nil, &matrix{}
	}
	if slices.ContainsFunc(x.v, func(v float64) bool { return math.IsNaN(v) || math.IsInf(v, 0) }) {
		out := &matrix{rows: n, cols: n, v: make([]float64, n*n)}
		for i := range out.v {
			out.v[i] = nan
		}
		return slices.Clone(out.v[:n]), out
	}
	var vals []float64
	var vecs *matrix
	if x.symmetric() {
		vals, vecs = m.jacobi(x)
	} else {
		vals = m.realEigenvalues(x)
		vecs = &matrix{rows: n, cols: n, v: make([]float64, n*n)}
		for j, l := range vals {
			for i, v := range m.eigenvector(x, l, j, vals) {
				vecs.v[i*n+j] = v
			}
		}
	}
	order := make([]int, n)
	for i := range order {
		order[i] = i
	}
	slices.SortStableFunc(order, func(i, j int) int { return byNumber(m, -vals[i], -vals[j]) })
	outVals, out := make([]float64, n), &matrix{rows: n, cols: n, v: make([]float64, n*n)}
	for j, from := range order {
		outVals[j] = vals[from]
		for i := range n {
			out.v[i*n+j] = vecs.at(i, from)
		}
	}
	return outVals, out
}

// realEigenvalues are x's by the QR method on its Hessenberg form, with
// shifts: what does not come apart in the end are pairs that are not real.
func (m *Machine) realEigenvalues(x *matrix) []float64 {
	n := x.rows
	h := cloneMatrix(x)
	for k := 1; k < n-1; k++ { // to Hessenberg's form by elimination
		p := k
		for i := k + 1; i < n; i++ {
			if math.Abs(h.at(i, k-1)) > math.Abs(h.at(p, k-1)) {
				p = i
			}
		}
		if h.at(p, k-1) == 0 {
			continue
		}
		if p != k {
			h.swap(p, k, true)
			h.swap(p, k, false)
		}
		for i := k + 1; i < n; i++ {
			f := h.at(i, k-1) / h.at(k, k-1)
			h.addRow(i, k, -f)
			for r := range n {
				h.v[r*n+k] += f * h.v[r*n+i]
			}
		}
	}
	vals := make([]float64, 0, n)
	pair := func(a, b, c, d float64) (float64, float64, bool) {
		half, det := (a+d)/2, a*d-b*c
		disc := half*half - det
		if disc < 0 {
			return nan, nan, false
		}
		r := math.Sqrt(disc)
		if half < 0 {
			r = -r
		}
		l1 := half + r
		if l1 == 0 {
			return 0, 0, true
		}
		return l1, det / l1, true
	}
	hi := n - 1
	eps := x.scale() * 1e-15
	for iter := 0; hi >= 0; iter++ {
		lo := hi
		for ; lo > 0; lo-- {
			if s := math.Abs(h.at(lo, lo)) + math.Abs(h.at(lo-1, lo-1)); math.Abs(h.at(lo, lo-1)) <= max(s*1e-15, eps*1e-3) {
				break
			}
		}
		a, b, c, d := 0.0, 0.0, 0.0, h.at(hi, hi)
		if hi > 0 {
			a, b, c = h.at(hi-1, hi-1), h.at(hi-1, hi), h.at(hi, hi-1)
		}
		if lo == hi {
			vals = append(vals, d)
			hi, iter = hi-1, 0
			continue
		}
		l1, l2, real := pair(a, b, c, d)
		if lo == hi-1 {
			vals = append(vals, l1, l2)
			hi, iter = hi-2, 0
			continue
		}
		if iter > 60*n {
			for ; hi >= lo; hi-- {
				vals = append(vals, nan)
			}
			iter = 0
			continue
		}
		m.work(16 * (hi - lo + 1))
		// A step with the eigenvalues of the last corner as shifts, both, so
		// that a pair that is not real is one step in real numbers.
		s, t := a+d, a*d-b*c
		if real && math.Abs(l1-d) > math.Abs(l2-d) {
			l1 = l2
		}
		if real {
			s, t = 2*l1, l1*l1
		}
		if iter%11 == 10 { // stuck: another shift
			w := math.Abs(c) + math.Abs(h.at(hi-1, hi-2))
			s, t = 1.5*w, w*w
		}
		h.francis(lo, hi, s, t)
	}
	return vals
}

// francis is Francis's double step on rows lo to hi of h, the shifts' sum s
// and product t.
func (h *matrix) francis(lo, hi int, s, t float64) {
	n := h.cols
	x := h.at(lo, lo)*h.at(lo, lo) + h.at(lo, lo+1)*h.at(lo+1, lo) - s*h.at(lo, lo) + t
	y := h.at(lo+1, lo) * (h.at(lo, lo) + h.at(lo+1, lo+1) - s)
	z := h.at(lo+1, lo) * h.at(lo+2, lo+1)
	for k := lo; k < hi; k++ {
		size := min(3, hi-k+1)
		v := [3]float64{x, y, z}
		norm := 0.0
		for _, e := range v[:size] {
			norm += e * e
		}
		if norm = math.Sqrt(norm); norm != 0 {
			if v[0] < 0 {
				norm = -norm
			}
			v[0] += norm
			beta := 0.0
			for _, e := range v[:size] {
				beta += e * e
			}
			for j := max(k-1, lo); j < n; j++ { // the rows
				sum := 0.0
				for i := range size {
					sum += v[i] * h.at(k+i, j)
				}
				for i := range size {
					h.v[(k+i)*n+j] -= 2 * sum / beta * v[i]
				}
			}
			for r := 0; r <= min(k+3, hi); r++ { // the columns
				sum := 0.0
				for i := range size {
					sum += v[i] * h.at(r, k+i)
				}
				for i := range size {
					h.v[r*n+k+i] -= 2 * sum / beta * v[i]
				}
			}
		}
		if k > lo {
			for i := k + 1; i <= min(k+2, hi); i++ {
				h.v[i*n+k-1] = 0
			}
		}
		if k < hi-1 {
			x, y, z = h.at(k+1, k), h.at(k+2, k), 0
			if k+3 <= hi {
				z = h.at(k+3, k)
			}
		}
	}
}

// eigenvector is one of x for the eigenvalue l, the j-th of vals, by
// solving (x - l) v = v, l moved a little, a few times over.
func (m *Machine) eigenvector(x *matrix, l float64, j int, vals []float64) []float64 {
	n := x.rows
	v := make([]float64, n)
	if math.IsNaN(l) {
		for i := range v {
			v[i] = nan
		}
		return v
	}
	same := 0
	for _, o := range vals[:j] {
		if math.Abs(o-l) <= 1e-9*max(1, math.Abs(l)) {
			same++
		}
	}
	shifted := cloneMatrix(x)
	for i := range n {
		shifted.v[i*n+i] -= l + max(x.scale(), 1)*1e-10
		v[i] = 1 / float64(1+(i+same)%n) // another start for each of an eigenvalue met again
	}
	m.work(n * n * n)
	inv, _, rank := shifted.eliminateAll()
	if rank < n {
		return v
	}
	for range 4 {
		next, norm := make([]float64, n), 0.0
		for i := range n {
			for k := range n {
				next[i] += inv.at(i, k) * v[k]
			}
			norm += next[i] * next[i]
		}
		norm = math.Sqrt(norm)
		for i := range next {
			next[i] /= norm
		}
		v = next
	}
	return v
}

// eliminateAll is x's inverse, however near to having none.
func (x *matrix) eliminateAll() (*matrix, float64, int) {
	n := x.rows
	w, out := cloneMatrix(x), eye(n)
	for j := range n {
		p := j
		for i := j + 1; i < n; i++ {
			if math.Abs(w.at(i, j)) > math.Abs(w.at(p, j)) {
				p = i
			}
		}
		if w.at(p, j) == 0 {
			w.v[p*n+j] = math.SmallestNonzeroFloat64 * (1 << 60)
		}
		w.swap(p, j, true)
		out.swap(p, j, true)
		pivot := w.at(j, j)
		for i := range n {
			if f := w.at(i, j) / pivot; i != j && f != 0 {
				w.addRow(i, j, -f)
				out.addRow(i, j, -f)
			}
		}
		for k := range n {
			out.v[j*n+k] /= pivot
			w.v[j*n+k] /= pivot
		}
	}
	return out, 1, n
}

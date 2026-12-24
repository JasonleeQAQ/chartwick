package bars

import (
	"math"
	"slices"
	"strconv"

	"chartwick/internal/provider"
)

// Response is the columnar JSON response for GET /api/bars.
type Response struct {
	Symbol string `json:"symbol"`
	TF     string `json:"tf"`
	// Session is the one the bars are of, which may not be the one asked for.
	Session string `json:"session,omitempty"`
	// Adj is "splits" where the dividends are left in the older prices.
	Adj string    `json:"adj,omitempty"`
	T   []int64   `json:"t"` // Unix seconds
	O   []float64 `json:"o"`
	H   []float64 `json:"h"`
	L   []float64 `json:"l"`
	C   []float64 `json:"c"`
	V   []float64 `json:"v"`
	// B is how much of V was bought at the ask, null where that is not known;
	// left out for sources that do not say.
	B     []float64 `json:"b,omitempty"`
	More  bool      `json:"more"`            // there may be older bars
	Newer bool      `json:"newer,omitempty"` // there are newer bars than these
}

// MarshalJSON encodes Response directly without reflection for fast /api/bars responses.
func (r Response) MarshalJSON() ([]byte, error) {
	n := len(r.T)
	buf := make([]byte, 0, n*84+128)
	buf = append(buf, `{"symbol":`...)
	buf = strconv.AppendQuote(buf, r.Symbol)
	buf = append(buf, `,"tf":`...)
	buf = strconv.AppendQuote(buf, r.TF)
	if r.Session != "" {
		buf = append(buf, `,"session":`...)
		buf = strconv.AppendQuote(buf, r.Session)
	}
	if r.Adj != "" {
		buf = append(buf, `,"adj":`...)
		buf = strconv.AppendQuote(buf, r.Adj)
	}
	buf = append(buf, `,"t":[`...)
	for i, v := range r.T {
		if i > 0 {
			buf = append(buf, ',')
		}
		buf = strconv.AppendInt(buf, v, 10)
	}
	appendFloats := func(key string, vals []float64) {
		buf = append(buf, key...)
		for i, v := range vals {
			if i > 0 {
				buf = append(buf, ',')
			}
			if math.IsNaN(v) || math.IsInf(v, 0) {
				buf = append(buf, '0')
				continue
			}
			if v == 0 {
				buf = append(buf, '0')
				continue
			}
			abs := math.Abs(v)
			fmtByte := byte('f')
			if abs < 1e-6 || abs >= 1e21 {
				fmtByte = 'e'
			}
			buf = strconv.AppendFloat(buf, v, fmtByte, -1, 64)
		}
		buf = append(buf, ']')
	}
	buf = append(buf, ']')
	appendFloats(`,"o":[`, r.O)
	appendFloats(`,"h":[`, r.H)
	appendFloats(`,"l":[`, r.L)
	appendFloats(`,"c":[`, r.C)
	appendFloats(`,"v":[`, r.V)
	if len(r.B) > 0 {
		buf = append(buf, `,"b":[`...)
		for i, v := range r.B {
			if i > 0 {
				buf = append(buf, ',')
			}
			if v < 0 {
				buf = append(buf, "null"...)
			} else {
				buf = strconv.AppendFloat(buf, v, 'f', -1, 64)
			}
		}
		buf = append(buf, ']')
	}
	buf = append(buf, `,"more":`...)
	buf = strconv.AppendBool(buf, r.More)
	if r.Newer {
		buf = append(buf, `,"newer":true`...)
	}
	buf = append(buf, '}')
	return buf, nil
}

// Columnar converts bars (with Bar.T in Unix ms) to the columnar API shape
// (with T in Unix seconds).
func Columnar(symbol, tf string, bars []provider.Bar, more bool) Response {
	n := len(bars)
	r := Response{
		Symbol: symbol,
		TF:     tf,
		T:      make([]int64, n),
		O:      make([]float64, n),
		H:      make([]float64, n),
		L:      make([]float64, n),
		C:      make([]float64, n),
		V:      make([]float64, n),
		More:   more,
	}
	for i, b := range bars {
		r.T[i] = b.T / 1000
		r.O[i] = b.O
		r.H[i] = b.H
		r.L[i] = b.L
		r.C[i] = b.C
		r.V[i] = b.V
	}
	if provider.TellsBought(symbol) && slices.ContainsFunc(bars, func(b provider.Bar) bool { return b.Buy >= 0 }) {
		r.B = make([]float64, n)
		for i, b := range bars {
			r.B[i] = b.Buy
		}
	}
	return r
}

package portfolio

import (
	"math"
	"math/big"
	"strconv"
	"strings"
)

// Dec is an amount of money, a price, a rate or a number of shares: a whole
// number of units of 10^-24. What people enter has 10 decimals at most, so a
// quantity times a price is exact, sums are exact whatever their order, and
// only a rate, a share of a cost and an odd split are rounded, to the 24th
// decimal. The zero value is 0. A Dec is never changed.
type Dec struct{ n *big.Int }

const (
	decimals     = 24
	inDecimals   = 10 // of a number as it is entered
	inDigits     = 15 // before its point
	rateDecimals = 10
)

var one = new(big.Int).Exp(big.NewInt(10), big.NewInt(decimals), nil)

func (a Dec) int() *big.Int {
	if a.n == nil {
		return new(big.Int)
	}
	return a.n
}

func whole(n int64) Dec { return Dec{new(big.Int).Mul(big.NewInt(n), one)} }

// ParseDec reads "12.5": digits with a point, no sign, no exponent.
func ParseDec(s string) (Dec, bool) {
	before, after, point := strings.Cut(s, ".")
	if before == "" || len(before) > inDigits || len(after) > inDecimals || point && after == "" {
		return Dec{}, false
	}
	for _, c := range before + after {
		if c < '0' || c > '9' {
			return Dec{}, false
		}
	}
	n, ok := new(big.Int).SetString(before+after+strings.Repeat("0", decimals-len(after)), 10)
	return Dec{n}, ok
}

// decOf is a rate or a price of the server's own, which are floats.
func decOf(f float64) (Dec, bool) {
	if !(f > 0) || f >= math.Pow(10, inDigits) {
		return Dec{}, false
	}
	d, ok := ParseDec(strconv.FormatFloat(f, 'f', rateDecimals, 64))
	return d, ok && d.Sign() > 0
}

func (a Dec) Add(b Dec) Dec { return Dec{new(big.Int).Add(a.int(), b.int())} }
func (a Dec) Sub(b Dec) Dec { return Dec{new(big.Int).Sub(a.int(), b.int())} }
func (a Dec) Neg() Dec      { return Dec{new(big.Int).Neg(a.int())} }
func (a Dec) Sign() int     { return a.int().Sign() }
func (a Dec) Cmp(b Dec) int { return a.int().Cmp(b.int()) }

func (a Dec) Mul(b Dec) Dec { return Dec{rounded(new(big.Int).Mul(a.int(), b.int()), one)} }

// Div is 0 for a division by zero, which callers rule out.
func (a Dec) Div(b Dec) Dec {
	if b.Sign() == 0 {
		return Dec{}
	}
	return Dec{rounded(new(big.Int).Mul(a.int(), one), b.int())}
}

// part is a·q/all, rounded once.
func (a Dec) part(q, all Dec) Dec {
	if all.Sign() == 0 {
		return Dec{}
	}
	return Dec{rounded(new(big.Int).Mul(a.int(), q.int()), all.int())}
}

// rounded is a/b to the nearest whole number, halves away from zero.
func rounded(a, b *big.Int) *big.Int {
	q, r := new(big.Int).QuoRem(a, b, new(big.Int))
	if r.Abs(r).Lsh(r, 1).CmpAbs(b) >= 0 {
		q.Add(q, big.NewInt(int64(a.Sign()*b.Sign())))
	}
	return q
}

// Float is the nearest float64, for everything that is not a sum of money.
func (a Dec) Float() float64 {
	f, _ := new(big.Rat).SetFrac(a.int(), one).Float64()
	return f
}

// String has as many decimals as it needs.
func (a Dec) String() string {
	n := a.int()
	s := new(big.Int).Abs(n).String()
	if len(s) <= decimals {
		s = strings.Repeat("0", decimals-len(s)+1) + s
	}
	out := strings.TrimRight(s[:len(s)-decimals]+"."+s[len(s)-decimals:], "0")
	out = strings.TrimSuffix(out, ".")
	if n.Sign() < 0 {
		out = "-" + out
	}
	return out
}

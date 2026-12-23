// Package symexpr reads arithmetic over symbols, such as US:AAPL/US:MSFT,
// 2*US:A - US:B or 1/BITSTAMP:BTCUSD, that a chart or a watchlist can show
// like a symbol of its own.
package symexpr

import (
	"errors"
	"maps"
	"math"
	"slices"
	"strconv"
	"strings"
)

// What an expression may hold at most: it comes from the address bar.
const (
	MaxLen   = 240
	MaxLegs  = 6 // different symbols
	maxDepth = 16
	maxNodes = 64
)

var (
	ErrSyntax   = errors.New("not a valid expression of symbols")
	ErrTooLong  = errors.New("the expression is too long")
	ErrTooMany  = errors.New("an expression may have 6 symbols at most")
	ErrTooDeep  = errors.New("the expression is nested too deep")
	ErrNoSymbol = errors.New("the expression has no symbol")
)

type kind byte

const (
	number kind = iota
	leg
	negate
	add
	subtract
	multiply
	divide
	power
)

type node struct {
	kind  kind
	value float64 // number
	leg   int     // index into Expr.Legs
	a, b  *node
}

// Expr is a parsed expression.
type Expr struct {
	Legs []string // the different symbols, in the order they come
	root *node
}

type parser struct {
	s     string
	i     int
	depth int
	nodes int
	e     *Expr
}

// Parse reads s. Precedence is the usual one: ^ from the right before * and /
// before + and -; a sign binds weaker than ^.
func Parse(s string) (*Expr, error) {
	if len(s) > MaxLen {
		return nil, ErrTooLong
	}
	p := &parser{s: s, e: &Expr{}}
	root, err := p.sum()
	if err != nil {
		return nil, err
	}
	if p.peek() != 0 {
		return nil, ErrSyntax
	}
	if len(p.e.Legs) == 0 {
		return nil, ErrNoSymbol
	}
	p.e.root = root
	return p.e, nil
}

// Single is whether the expression is no more than one symbol.
func (e *Expr) Single() bool { return e.root.kind == leg }

// peek is the next character that is no space, 0 at the end.
func (p *parser) peek() byte {
	for p.i < len(p.s) && p.s[p.i] == ' ' {
		p.i++
	}
	if p.i == len(p.s) {
		return 0
	}
	return p.s[p.i]
}

func (p *parser) node(n node) (*node, error) {
	if p.nodes++; p.nodes > maxNodes {
		return nil, ErrTooLong
	}
	return &n, nil
}

func (p *parser) enter() error {
	if p.depth++; p.depth > maxDepth {
		return ErrTooDeep
	}
	return nil
}

func (p *parser) binary(next func() (*node, error), ops map[byte]kind) (*node, error) {
	a, err := next()
	for err == nil {
		k, ok := ops[p.peek()]
		if !ok {
			return a, nil
		}
		p.i++
		var b *node
		if b, err = next(); err == nil {
			a, err = p.node(node{kind: k, a: a, b: b})
		}
	}
	return nil, err
}

func (p *parser) sum() (*node, error) {
	return p.binary(p.product, map[byte]kind{'+': add, '-': subtract})
}

func (p *parser) product() (*node, error) {
	return p.binary(p.signed, map[byte]kind{'*': multiply, '/': divide})
}

func (p *parser) signed() (*node, error) {
	c := p.peek()
	if c != '-' && c != '+' {
		return p.raised()
	}
	p.i++
	if err := p.enter(); err != nil {
		return nil, err
	}
	defer func() { p.depth-- }()
	a, err := p.signed()
	if err != nil || c == '+' {
		return a, err
	}
	return p.node(node{kind: negate, a: a})
}

func (p *parser) raised() (*node, error) {
	a, err := p.operand()
	if err != nil || p.peek() != '^' {
		return a, err
	}
	p.i++
	if err := p.enter(); err != nil {
		return nil, err
	}
	defer func() { p.depth-- }()
	b, err := p.signed()
	if err != nil {
		return nil, err
	}
	return p.node(node{kind: power, a: a, b: b})
}

func (p *parser) operand() (*node, error) {
	if p.peek() == '(' {
		p.i++
		if err := p.enter(); err != nil {
			return nil, err
		}
		defer func() { p.depth-- }()
		a, err := p.sum()
		if err != nil {
			return nil, err
		}
		if p.peek() != ')' {
			return nil, ErrSyntax
		}
		p.i++
		return a, nil
	}
	w := word(p.s[p.i:])
	if w == "" {
		return nil, ErrSyntax
	}
	p.i += len(w)
	if strings.Trim(w, "0123456789.") == "" {
		v, err := strconv.ParseFloat(w, 64)
		if err != nil || math.IsInf(v, 0) {
			return nil, ErrSyntax
		}
		return p.node(node{kind: number, value: v})
	}
	if !symbolLike(w) {
		return nil, ErrSyntax
	}
	i := slices.Index(p.e.Legs, w)
	if i < 0 {
		if len(p.e.Legs) == MaxLegs {
			return nil, ErrTooMany
		}
		i = len(p.e.Legs)
		p.e.Legs = append(p.e.Legs, w)
	}
	return p.node(node{kind: leg, leg: i})
}

func alnum(c byte) bool {
	return c >= '0' && c <= '9' || letter(c)
}

func letter(c byte) bool { return c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' }

// word is the number or symbol s begins with.
func word(s string) string {
	i := 0
	for i < len(s) {
		if c := s[i]; alnum(c) || strings.IndexByte("_.!&:", c) >= 0 {
			i++
			continue
		}
		n := hyphened(s[:i], s[i:])
		if n == 0 {
			break
		}
		i += n
	}
	return s[:i]
}

// hyphened is the length of what belongs to the ticker head from a hyphen on:
// a share class as in US:BRK-B, or a name as NSE:BAJAJ-AUTO. Any other hyphen
// is a minus, and so is one with a space after it.
func hyphened(head, s string) int {
	if len(s) < 2 || s[0] != '-' || !letter(s[1]) {
		return 0
	}
	n := 1
	for n < len(s) && alnum(s[n]) {
		n++
	}
	if n < len(s) && (s[n] == ':' || s[n] == '_') {
		return 0 // the prefix of the next symbol
	}
	prefix, code, ok := strings.Cut(strings.ToUpper(head), ":")
	switch {
	case !ok:
		prefix, code = "", prefix
	case prefix == "NSE" || prefix == "BSE":
		return n
	}
	if n > 3 || code == "" || strings.Trim(code, "ABCDEFGHIJKLMNOPQRSTUVWXYZ") != "" || len(code) > 5 {
		return 0
	}
	switch prefix {
	case "", "US", "NYSE", "AMEX", "NASDAQ", "ARCA", "BATS", "OTC":
		return n
	}
	return 0
}

// symbolLike is whether w can be a symbol: a code, or an exchange and a code.
func symbolLike(w string) bool {
	prefix, code, ok := strings.Cut(w, ":")
	if !ok {
		prefix, code = "X", prefix
	}
	return prefix != "" && len(prefix) <= 24 && code != "" && len(code) <= 32 && alnum(code[0]) &&
		!strings.Contains(code, ":") && !strings.Contains(w, "..") && strings.ContainsFunc(w, func(r rune) bool { return letter(byte(r)) })
}

// Map is the expression with its symbols renamed by f, which may refuse one.
func (e *Expr) Map(f func(string) (string, bool)) (*Expr, bool) {
	out := &Expr{}
	index := make([]int, len(e.Legs))
	for i, l := range e.Legs {
		name, ok := f(l)
		if !ok || !symbolLike(name) {
			return nil, false
		}
		j := slices.Index(out.Legs, name)
		if j < 0 {
			j = len(out.Legs)
			out.Legs = append(out.Legs, name)
		}
		index[i] = j
	}
	var copyOf func(n *node) *node
	copyOf = func(n *node) *node {
		if n == nil {
			return nil
		}
		c := *n
		c.a, c.b = copyOf(n.a), copyOf(n.b)
		if n.kind == leg {
			c.leg = index[n.leg]
		}
		return &c
	}
	out.root = copyOf(e.root)
	return out, true
}

var signs = map[kind]string{add: "+", subtract: "-", multiply: "*", divide: "/", power: "^"}

func rank(n *node) int {
	switch n.kind {
	case add, subtract:
		return 1
	case multiply, divide:
		return 2
	case negate:
		return 3
	case power:
		return 4
	}
	return 5
}

// String is the one way the expression is written: no spaces, and only the
// brackets it needs. Parse reads it back as the same expression.
func (e *Expr) String() string { return e.write(e.root, func(s string) string { return s }) }

// Short is String with the symbols as name shows them.
func (e *Expr) Short(name func(string) string) string { return e.write(e.root, name) }

func (e *Expr) write(n *node, name func(string) string) string {
	in := func(c *node, least int) string {
		if s := e.write(c, name); rank(c) >= least {
			return s
		} else {
			return "(" + s + ")"
		}
	}
	switch n.kind {
	case number:
		return strconv.FormatFloat(n.value, 'f', -1, 64)
	case leg:
		return name(e.Legs[n.leg])
	case negate:
		return "-" + in(n.a, 4)
	case power:
		return in(n.a, 5) + "^" + in(n.b, 5)
	}
	r := rank(n)
	left, right := in(n.a, r), in(n.b, r+1)
	if n.kind == subtract {
		// A hyphen could make a symbol without its exchange part of the one before.
		w := word(right)
		code, _, _ := strings.Cut(w, "-")
		if strings.ContainsFunc(w, func(r rune) bool { return letter(byte(r)) }) && !strings.Contains(w, ":") &&
			(len(code) < 3 || strings.Contains(left, ":")) {
			right = "(" + right + ")"
		}
	}
	return left + signs[n.kind] + right
}

// Eval is the expression's value with v holding each leg's, false where it
// has none.
func (e *Expr) Eval(v []float64) (float64, bool) {
	if len(v) != len(e.Legs) {
		return 0, false
	}
	x := eval(e.root, v)
	return x, !math.IsNaN(x) && !math.IsInf(x, 0)
}

func eval(n *node, v []float64) float64 {
	switch n.kind {
	case number:
		return n.value
	case leg:
		return v[n.leg]
	case negate:
		return -eval(n.a, v)
	}
	a, b := eval(n.a, v), eval(n.b, v)
	switch n.kind {
	case add:
		return a + b
	case subtract:
		return a - b
	case multiply:
		return a * b
	case divide:
		return a / b
	}
	return math.Pow(a, b)
}

// Linear is whether the expression only adds up multiples of its symbols, so
// that its value is money as theirs is.
func (e *Expr) Linear() bool {
	var degree func(n *node) int // -1 for none of 0 and 1
	degree = func(n *node) int {
		switch n.kind {
		case number:
			return 0
		case leg:
			return 1
		case negate:
			return degree(n.a)
		}
		a, b := degree(n.a), degree(n.b)
		switch {
		case a < 0 || b < 0:
			return -1
		case (n.kind == add || n.kind == subtract) && a == b:
			return a
		case n.kind == multiply && a+b < 2:
			return a + b
		case n.kind == divide && b == 0:
			return a
		case n.kind == power && a == 0 && b == 0:
			return 0
		}
		return -1
	}
	return degree(e.root) == 1
}

// Money is the currency the expression's value is in, "" where it is no
// money: with a currency pair in it, prices go over into the other currency,
// so US:AAPL*FX:USDJPY is in yen. of tells the currency a symbol's price is
// in and, for a pair, the one it is the price of.
func (e *Expr) Money(of func(sym string) (in, per string)) string {
	type money map[string]int // of each currency, 0 left out
	join := func(a, b money, sign int) money {
		out := maps.Clone(a)
		for c, n := range b {
			if out[c] += sign * n; out[c] == 0 {
				delete(out, c)
			}
		}
		return out
	}
	var walk func(n *node) (money, bool)
	walk = func(n *node) (money, bool) {
		switch n.kind {
		case number:
			return money{}, true
		case leg:
			in, per := of(e.Legs[n.leg])
			if in == "" {
				return nil, false
			}
			out := money{in: 1}
			if per != "" {
				out[per]--
			}
			return out, true
		case negate:
			return walk(n.a)
		}
		a, ok := walk(n.a)
		b, ok2 := walk(n.b)
		switch {
		case !ok || !ok2:
			return nil, false
		case n.kind == multiply:
			return join(a, b, 1), true
		case n.kind == divide:
			return join(a, b, -1), true
		case n.kind == power:
			return money{}, len(a) == 0 && len(b) == 0
		}
		return a, maps.Equal(a, b)
	}
	got, ok := walk(e.root)
	if !ok || len(got) != 1 {
		return ""
	}
	for c, n := range got {
		if n == 1 {
			return c
		}
	}
	return ""
}

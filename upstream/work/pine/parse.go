package pine

import (
	"slices"
	"strconv"
	"strings"

	"candle/lang"
)

// The syntax tree.

type expr interface{ at() token }

type (
	numLit   struct{ t token }
	strLit   struct{ t token }
	colorLit struct{ t token }
	boolLit  struct {
		t token
		v bool
	}
	naLit   struct{ t token }
	nameRef struct{ t token } // a variable or a built-in one, as close or ta.tr
	callX   struct {
		t     token // the function's name
		fn    string
		targs []string // the types in <>, as in array.new<int>()
		args  []argX
		recv  expr // what a method is called on, as lines.shift() in lines.shift().delete(); nil for a function
	}
	indexX struct {
		t      token
		x, off expr
	}
	unaryX struct {
		t  token
		op string
		x  expr
	}
	binaryX struct {
		t    token
		op   string
		l, r expr
	}
	ternaryX struct {
		t       token
		c, a, b expr
	}
	tupleX struct {
		t  token
		xs []expr
	}
	ifX struct {
		t      token
		conds  []expr
		blocks [][]stmt
		els    []stmt // nil without else
	}
	switchX struct {
		t       token
		subject expr // nil when each case is a condition
		cases   []switchCase
	}
	fieldX struct { // x.name, a field of what x gives; name runs on, as b.c, for a field's field
		t    token
		x    expr
		name string
	}
	loopX struct { // a loop as a value: what its last pass ends with
		t token
		s stmt
	}
)

type argX struct {
	name string
	x    expr
	t    token
}

type switchCase struct {
	match expr // nil for the default
	body  []stmt
}

func (x *numLit) at() token   { return x.t }
func (x *strLit) at() token   { return x.t }
func (x *colorLit) at() token { return x.t }
func (x *boolLit) at() token  { return x.t }
func (x *naLit) at() token    { return x.t }
func (x *nameRef) at() token  { return x.t }
func (x *callX) at() token    { return x.t }
func (x *indexX) at() token   { return x.t }
func (x *unaryX) at() token   { return x.t }
func (x *binaryX) at() token  { return x.t }
func (x *ternaryX) at() token { return x.t }
func (x *tupleX) at() token   { return x.t }
func (x *ifX) at() token      { return x.t }
func (x *switchX) at() token  { return x.t }
func (x *fieldX) at() token   { return x.t }
func (x *loopX) at() token    { return x.t }

type stmt interface{}

type (
	declS struct {
		t     token
		mode  string // "", "var" or "varip"
		typ   string
		name  string
		x     expr
		exp   bool // export const
		fixed bool // const
	}
	tupleDeclS struct {
		t     token
		names []token
		x     expr
	}
	assignS struct {
		t    token
		name string
		op   string // := += -= *= /= %=
		x    expr
	}
	assignFieldS struct { // recv.name := x, of a field of what an expression gives
		t    token
		recv expr
		name string
		op   string
		x    expr
	}
	exprS struct {
		x expr
		t token // where the statement starts
	}
	forS struct {
		t            token
		v            string
		from, to, by expr
		body         []stmt
	}
	forInS struct { // for x in a, for [i, x] in a
		t      token
		idx, v string
		arr    expr
		body   []stmt
	}
	whileS struct {
		t    token
		cond expr
		body []stmt
	}
	onceS struct { // once cond: the block runs the first time cond holds
		t    token
		cond expr // nil for true
		body []stmt
	}
	breakS    struct{ t token }
	continueS struct{ t token }
	funcS     struct {
		t      token
		name   string
		method bool // called on its first parameter, as x.name(…)
		params []paramX
		body   []stmt
		exp    bool // exported by a library
		mod    *module
	}
	typeS struct { // type name and its fields
		t      token
		name   string
		fields []typeField
		exp    bool
	}
	enumS struct { // enum name and its members
		t      token
		name   string
		fields []enumField
		exp    bool
	}
	importS struct { // import user/name/1 as alias
		t     token
		path  string
		alias string
	}
	badS struct { // a statement that did not parse, and the names it would have declared
		t     token
		names []string
	}
	paramS struct { // a function's parameter given x, a compiled argument from scope sc
		t   token
		typ string
		x   expr
		sc  *scope
	}
)

type enumField struct {
	t     token
	title string
}

type paramX struct {
	t   token
	typ string // as written, "" when not
	def expr
}

// typeField is a field of a type: its name, its type and its default.
type typeField struct {
	t   token
	typ string
	def expr // nil for na

	varip bool
}

// keywords are the words that are not names.
var keywords = map[string]bool{"and": true, "or": true, "not": true, "if": true, "else": true, "for": true,
	"in": true, "while": true, "switch": true, "var": true, "varip": true}

type parser struct {
	lines []line
	li    int
	toks  []token
	ti    int
	end   token // the end of the line being parsed, for errors
	more  bool  // the line goes on, past a comma, with another statement: a = 0, b = 0
	errs  []*Error
	depth int // expressions the parser is inside of
	high  int // the height of the last expression read
}

// maxDeep is how deep an expression can go. All that reads one calls itself
// for its parts, and a stack that grows too large ends the process.
const maxDeep = 1000

// deeper goes into an expression at t; the parser leaves it by p.depth--.
func (p *parser) deeper(t token) error {
	if p.depth++; p.depth > maxDeep {
		p.depth--
		return errAt(t, "这个表达式太长或嵌套得太深")
	}
	p.high = 0
	return nil
}

// above is the height of what the parts of heights hs make, at t.
func (p *parser) above(t token, hs ...int) error {
	if p.high = slices.Max(hs) + 1; p.high > maxDeep {
		return errAt(t, "这个表达式太长或嵌套得太深")
	}
	return nil
}

// parse reads a script or a library whose positions start at base. What it
// gives leaves out the statements that did not parse, their names in a badS.
func parse(src string, base int) ([]stmt, []*Error) {
	ls, errs := lines(src, base)
	p := &parser{lines: ls, errs: errs}
	if len(ls) > 0 && ls[0].level != 0 && !ls[0].bad {
		p.errs = append(p.errs, errAt(ls[0].toks[0], "第一行不能缩进"))
		for i := range ls {
			ls[i].level = max(ls[i].level-ls[0].level, 0)
		}
	}
	return p.block(0), p.errs
}

// block parses the lines at level, up to one less indented. A statement that
// does not parse is noted and passed over with the block below it.
func (p *parser) block(level int) []stmt {
	var out []stmt
	for p.more || p.li < len(p.lines) {
		if !p.more {
			l := p.lines[p.li]
			if l.level < level {
				break
			}
			if l.bad {
				p.skip(level)
				continue
			}
			if l.level > level {
				p.errs = append(p.errs, errAt(l.toks[0], "缩进不对：这一行比上一行多缩进了，但上一行不是 if、for、函数这类开头"))
				p.skip(level)
				continue
			}
			p.startLine()
		}
		p.more = false
		first := p.ti
		s, err := p.stmt(level)
		if err != nil {
			p.errs = append(p.errs, asError(err))
			p.more = false
			at := p.toks[min(first, len(p.toks)-1)]
			if at.text == "export" && first+1 < len(p.toks) {
				at = p.toks[first+1]
			}
			out = append(out, &badS{t: at, names: declared(p.toks[first:])})
			p.skip(level)
			continue
		}
		out = append(out, s)
	}
	return out
}

// skip passes the line the parser is at when that is indented past level or
// did not read, the lines below it that are, and the else branches of an if
// passed over.
func (p *parser) skip(level int) {
	if p.li < len(p.lines) && p.lines[p.li].bad {
		p.li++
	}
	for p.li < len(p.lines) {
		l := p.lines[p.li]
		if !(l.level > level || l.level == level && !l.bad && l.toks[0].kind == tkIdent && l.toks[0].text == "else") {
			return
		}
		p.li++
	}
}

// declared are the names a statement of toks would declare: that before =,
// those of [a, b] =, a function's before (…) =>, or what type, enum and
// import name. A line that ends unfinished takes in the ones after it: theirs
// too.
func declared(toks []token) []string {
	depth, arrow := 0, false
	for _, t := range toks {
		arrow = arrow || t.kind == tkOp && t.text == "=>"
	}
	if len(toks) > 1 && toks[0].kind == tkIdent && toks[0].text == "export" {
		toks = toks[1:]
	}
	if len(toks) > 1 && toks[0].kind == tkIdent {
		switch toks[0].text {
		case "type", "enum":
			return []string{toks[1].text}
		case "import":
			if as := toks[len(toks)-2]; as.text == "as" {
				return []string{toks[len(toks)-1].text}
			}
			for k := len(toks) - 1; k > 0; k-- {
				if toks[k].kind == tkIdent {
					return []string{toks[k].text}
				}
			}
		}
	}
	var names []string
	from := 0
	for k, t := range toks {
		if t.kind != tkOp {
			continue
		}
		switch t.text {
		case "(", "[":
			if depth == 0 && arrow && k > 0 && t.text == "(" {
				return append(names, toks[k-1].text)
			}
			depth++
		case ")", "]":
			depth--
		case "=":
			if depth != 0 || k == 0 {
				continue
			}
			if toks[k-1].kind == tkIdent {
				names = append(names, toks[k-1].text)
			} else {
				for _, n := range toks[from:k] {
					if n.kind == tkIdent {
						names = append(names, n.text)
					}
				}
			}
			from = k
		}
	}
	return names
}

// indented parses the block below the line just parsed, which must have one.
func (p *parser) indented(level int, after token) ([]stmt, error) {
	if p.li >= len(p.lines) || p.lines[p.li].level <= level {
		return nil, errAt(after, "下面缺少缩进的代码块")
	}
	return p.block(level + 1), nil
}

func (p *parser) startLine() {
	l := p.lines[p.li]
	p.li++
	p.toks, p.ti = l.toks, 0
	last := l.toks[len(l.toks)-1]
	p.end = token{start: last.end, end: last.end + 1}
}

func (p *parser) peek() token {
	if p.ti < len(p.toks) {
		return p.toks[p.ti]
	}
	return token{kind: tkOp, text: "", start: p.end.start, end: p.end.end}
}

func (p *parser) peekAt(k int) token {
	if p.ti+k < len(p.toks) {
		return p.toks[p.ti+k]
	}
	return token{kind: tkOp, start: p.end.start, end: p.end.end}
}

func (p *parser) atEnd() bool { return p.ti >= len(p.toks) }

func (p *parser) next() token {
	t := p.peek()
	if p.ti < len(p.toks) {
		p.ti++
	}
	return t
}

func (p *parser) isOp(s string) bool {
	t := p.peek()
	return t.kind == tkOp && t.text == s && p.ti < len(p.toks)
}

func (p *parser) isWord(s string) bool {
	t := p.peek()
	return t.kind == tkIdent && t.text == s && p.ti < len(p.toks)
}

func (p *parser) expect(s string) (token, error) {
	if !p.isOp(s) {
		t := p.peek()
		if p.atEnd() {
			return t, errAt(t, "这里少了 %s", s)
		}
		return t, errAt(t, "这里应该是 %s，不是 %s", s, t.text)
	}
	return p.next(), nil
}

func (p *parser) lineDone() error {
	if !p.atEnd() {
		t := p.peek()
		if t.kind == tkOp && t.text == "=" {
			return errAt(t, "比较两个值要用 ==，= 只用来声明变量")
		}
		return errAt(t, "这一行多出了 %s", describe(t))
	}
	return nil
}

// foreign is what is wrong with t at the start of a statement when it is how
// another language begins one, nil when it is not.
func (p *parser) foreign(t token) *Error {
	n := p.peekAt(1)
	switch t.text {
	case "function", "def", "func", "fn":
		if n.kind == tkIdent {
			return errAt(t, "定义函数不写 %s，直接写 名字(参数) => …", t.text)
		}
	case "elif", "elseif", "elsif":
		if n.kind != tkOp || n.text == "(" {
			return errAt(t, "%s 要写成 else if", t.text)
		}
	case "return":
		if n.kind != tkOp || n.text == "(" || n.text == "" || n.text == "-" || n.text == "[" {
			return errAt(t, "没有 return：函数最后一行的值就是它的结果")
		}
	case "let":
		if n.kind == tkIdent {
			return errAt(t, "声明变量不写 %s，直接写 名字 = 值", t.text)
		}
	}
	return nil
}

// unfinished is what is wrong with a line that ends, at t, where a value has
// to be.
func (p *parser) unfinished(t token) *Error {
	k := len(p.toks)
	if k == 0 || p.toks[k-1].kind != tkOp && !keywords[p.toks[k-1].text] {
		return errAt(t, "这一行还没写完")
	}
	last := p.toks[k-1]
	if k > 1 && (last.text == "+" || last.text == "-") && p.toks[k-2].text == last.text && p.toks[k-2].end == last.start {
		return errAt(token{start: p.toks[k-2].start, end: last.end}, "没有 %s：加减 1 要写成 x %s= 1", last.text+last.text, last.text)
	}
	return errAt(last, "%s 后面少了一个值", last.text)
}

// asError is err as an *Error, which all of the parser's and compiler's are.
func asError(err error) *Error {
	if e, ok := err.(*Error); ok {
		return e
	}
	return &Error{Msg: err.Error()}
}

func describe(t token) any {
	switch t.kind {
	case tkStr:
		return strconv.Quote(t.text)
	case tkNum, tkColor:
		return t.text
	}
	return lang.W("「%s」", t.text)
}

// nextIndented is whether the line after the one being parsed is a block
// below it.
func (p *parser) nextIndented(level int) bool {
	return p.li < len(p.lines) && !p.lines[p.li].bad && p.lines[p.li].level > level
}

// stmt parses a statement, from the parser's place in its line.
func (p *parser) stmt(level int) (stmt, error) {
	t := p.peek()
	if t.kind == tkIdent {
		n := p.peekAt(1)
		if e := p.foreign(t); e != nil {
			return nil, e
		}
		switch t.text {
		case "if", "switch":
			x, err := p.blockExpr(level)
			if err != nil {
				return nil, err
			}
			return &exprS{x, t}, nil
		case "for":
			return p.forStmt(level)
		case "while":
			p.next()
			cond, err := p.expr()
			if err != nil {
				return nil, err
			}
			if err := p.lineDone(); err != nil {
				return nil, err
			}
			body, err := p.indented(level, t)
			if err != nil {
				return nil, err
			}
			return &whileS{t: t, cond: cond, body: body}, nil
		case "once":
			if p.nextIndented(level) && !(n.kind == tkOp && (n.text == "=" || n.text == ":=")) && !p.isFuncDef() {
				return p.onceStmt(level)
			}
		case "break", "continue":
			p.next()
			if err := p.stmtDone(); err != nil {
				return nil, err
			}
			if t.text == "break" {
				return &breakS{t}, nil
			}
			return &continueS{t}, nil
		case "import":
			if n.kind == tkIdent {
				return p.importStmt()
			}
		case "export":
			if n.kind == tkIdent && level == 0 {
				p.next()
				s, err := p.stmt(level)
				if err != nil {
					return nil, err
				}
				switch s := s.(type) {
				case *funcS:
					s.exp = true
				case *typeS:
					s.exp = true
				case *enumS:
					s.exp = true
				case *declS:
					s.exp = true
				default:
					return nil, errAt(t, "export 后面要是函数、方法、type、enum 或 const 常量")
				}
				return s, nil
			}
		case "type":
			if n.kind == tkIdent && len(p.toks) == p.ti+2 {
				return p.typeDef(level)
			}
		case "enum":
			if n.kind == tkIdent && len(p.toks) == p.ti+2 {
				return p.enumDef(level)
			}
		case "method":
			if n.kind == tkIdent {
				p.next()
				if !p.isFuncDef() {
					return nil, errAt(t, "method 要写成 method 名字(类型 参数, …) =>")
				}
				return p.funcDef(level, true)
			}
		}
		if n.kind == tkOp && n.text == "(" && p.isFuncDef() {
			return p.funcDef(level, false)
		}
	}
	if p.isOp("[") && p.isTupleDecl() {
		return p.tupleDecl(level)
	}
	// A declaration: [var|varip] [type words] name = …
	save := p.ti
	mode := ""
	if (p.isWord("var") || p.isWord("varip")) && p.peekAt(1).kind == tkIdent {
		mode = p.next().text
	}
	fixed := p.isWord("const")
	typ, typed := p.declType()
	if p.peek().kind == tkIdent && p.peekAt(1).kind == tkOp && p.peekAt(1).text == "=" {
		name := p.next()
		p.next()
		if strings.Contains(name.text, ".") {
			return nil, errAt(name, "%s 不能当变量名；要改字段的值请用 :=", name.text)
		}
		x, err := p.stmtValue(level)
		if err != nil {
			return nil, err
		}
		return &declS{t: name, mode: mode, typ: typ, name: name.text, x: x, fixed: fixed && typed}, nil
	}
	if mode != "" || typed {
		return nil, errAt(p.peek(), "声明变量要写成 名字 = 值")
	}
	p.ti = save
	if p.peek().kind == tkIdent && p.isAssign(1) {
		name, op := p.next(), p.next()
		x, err := p.stmtValue(level)
		if err != nil {
			return nil, err
		}
		return &assignS{t: name, name: name.text, op: op.text, x: x}, nil
	}
	x, err := p.expr()
	if err != nil {
		return nil, err
	}
	if fx, ok := x.(*fieldX); ok && p.isAssign(0) { // a.get(0).price := 1
		op := p.next()
		v, err := p.stmtValue(level)
		if err != nil {
			return nil, err
		}
		return &assignFieldS{t: fx.t, recv: fx.x, name: fx.name, op: op.text, x: v}, nil
	}
	if p.isOp("=") || p.isAssign(0) {
		return nil, errAt(p.peek(), "%s 的左边只能是变量名", p.peek().text)
	}
	if err := p.stmtDone(); err != nil {
		return nil, err
	}
	return &exprS{x, t}, nil
}

// isAssign is whether the token k on is := or += and the like.
func (p *parser) isAssign(k int) bool {
	op := p.peekAt(k)
	return op.kind == tkOp && (op.text == ":=" || len(op.text) == 2 && op.text[1] == '=' && strings.Contains("+-*/%", op.text[:1]))
}

// onceStmt parses once and, when it has one, its condition.
func (p *parser) onceStmt(level int) (stmt, error) {
	t := p.next()
	o := &onceS{t: t}
	var err error
	if !p.atEnd() {
		if o.cond, err = p.expr(); err != nil {
			return nil, err
		}
	}
	if err := p.lineDone(); err != nil {
		return nil, err
	}
	o.body, err = p.indented(level, t)
	return o, err
}

// importStmt parses import user/name/version, as alias or not.
func (p *parser) importStmt() (stmt, error) {
	t := p.next()
	im := &importS{t: t}
	for !p.atEnd() && !p.isWord("as") {
		n := p.next()
		if n.kind == tkOp && n.text != "/" && n.text != "-" && n.text != "." {
			return nil, errAt(n, "import 要写成 import 用户名/库名/版本号 as 别名")
		}
		im.path += n.text
		im.t.end = n.end
	}
	parts := strings.Split(im.path, "/")
	if len(parts) != 3 || parts[0] == "" || parts[1] == "" {
		return nil, errAt(im.t, "import 要写成 import 用户名/库名/版本号 as 别名")
	}
	if v, err := strconv.Atoi(parts[2]); err != nil || v < 1 {
		return nil, errAt(im.t, "库的版本号要是 1、2 这样的整数")
	}
	im.alias = parts[1]
	if p.isWord("as") {
		p.next()
		a := p.next()
		if a.kind != tkIdent || strings.Contains(a.text, ".") {
			return nil, errAt(a, "as 后面应该是别名")
		}
		im.alias = a.text
	}
	return im, p.lineDone()
}

// enumDef parses enum name and its members below it, one a line, each with
// = its title or not.
func (p *parser) enumDef(level int) (stmt, error) {
	p.next()
	name := p.next()
	es := &enumS{t: name, name: name.text}
	if !p.nextIndented(level) {
		return nil, errAt(name, "enum 下面要列出成员")
	}
	for p.li < len(p.lines) && !p.lines[p.li].bad && p.lines[p.li].level > level {
		p.startLine()
		f := enumField{t: p.next()}
		if f.t.kind != tkIdent || strings.Contains(f.t.text, ".") {
			return nil, errAt(f.t, "enum 的成员要写成 名字 = \"说明\"")
		}
		f.title = f.t.text
		if p.isOp("=") {
			p.next()
			s := p.next()
			if s.kind != tkStr {
				return nil, errAt(s, "enum 的成员要写成 名字 = \"说明\"")
			}
			f.title = s.text
		}
		if err := p.lineDone(); err != nil {
			return nil, err
		}
		es.fields = append(es.fields, f)
	}
	return es, nil
}

// stmtValue is what follows a declaration's = or an assignment's :=: as
// valueExpr's, but a comma may end it, another statement following.
func (p *parser) stmtValue(level int) (expr, error) {
	if x, ok, err := p.blockValue(level); ok {
		return x, err
	}
	x, err := p.expr()
	if err != nil {
		return nil, err
	}
	return x, p.stmtDone()
}

// blockValue parses an if, a switch or a loop standing for a value; ok is
// false when the parser is at none.
func (p *parser) blockValue(level int) (x expr, ok bool, err error) {
	switch {
	case p.isWord("if") || p.isWord("switch"):
		x, err = p.blockExpr(level)
		return x, true, err
	case p.isWord("for") || p.isWord("while"):
		t := p.peek()
		s, err := p.stmt(level)
		if err != nil {
			return nil, true, err
		}
		return &loopX{t: t, s: s}, true, nil
	}
	return nil, false, nil
}

// body parses what follows a => on its line: statements a comma apart.
func (p *parser) body(level int) ([]stmt, error) {
	var out []stmt
	for {
		p.more = false
		s, err := p.stmt(level)
		if err != nil {
			return nil, err
		}
		out = append(out, s)
		if !p.more {
			return out, nil
		}
	}
}

// stmtDone ends a statement: at the end of its line, or at a comma that
// another statement follows.
func (p *parser) stmtDone() error {
	if p.isOp(",") && p.ti+1 < len(p.toks) {
		p.next()
		p.more = true
		return nil
	}
	return p.lineDone()
}

// valueExpr is what follows = or :=: an expression, or an if or a switch
// whose blocks follow.
func (p *parser) valueExpr(level int) (expr, error) {
	if x, ok, err := p.blockValue(level); ok {
		return x, err
	}
	x, err := p.expr()
	if err != nil {
		return nil, err
	}
	return x, p.lineDone()
}

// blockExpr parses an if or a switch at the parser's place in its line,
// which it must end, and the blocks below it.
func (p *parser) blockExpr(level int) (expr, error) {
	t := p.next()
	if t.text == "switch" {
		sw := &switchX{t: t}
		if !p.atEnd() {
			x, err := p.expr()
			if err != nil {
				return nil, err
			}
			sw.subject = x
		}
		if err := p.lineDone(); err != nil {
			return nil, err
		}
		if !p.nextIndented(level) {
			return nil, errAt(t, "switch 下面缺少分支")
		}
		for p.li < len(p.lines) && !p.lines[p.li].bad && p.lines[p.li].level == level+1 {
			p.startLine()
			var c switchCase
			if !p.isOp("=>") {
				x, err := p.expr()
				if err != nil {
					return nil, err
				}
				c.match = x
			}
			arrow, err := p.expect("=>")
			if err != nil {
				return nil, err
			}
			if p.atEnd() {
				body, err := p.indented(level+1, arrow)
				if err != nil {
					return nil, err
				}
				c.body = body
			} else {
				body, err := p.body(level + 1)
				if err != nil {
					return nil, err
				}
				c.body = body
			}
			sw.cases = append(sw.cases, c)
		}
		return sw, nil
	}
	ix := &ifX{t: t}
	for {
		cond, err := p.expr()
		if err != nil {
			return nil, err
		}
		if err := p.lineDone(); err != nil {
			return nil, err
		}
		body, err := p.indented(level, t)
		if err != nil {
			return nil, err
		}
		ix.conds, ix.blocks = append(ix.conds, cond), append(ix.blocks, body)
		if p.li >= len(p.lines) || p.lines[p.li].bad || p.lines[p.li].level != level || p.lines[p.li].toks[0].text != "else" || p.lines[p.li].toks[0].kind != tkIdent {
			return ix, nil
		}
		p.startLine()
		et := p.next()
		if p.isWord("if") {
			t = p.next()
			continue
		}
		if err := p.lineDone(); err != nil {
			return nil, err
		}
		els, err := p.indented(level, et)
		if err != nil {
			return nil, err
		}
		if els == nil {
			els = []stmt{}
		}
		ix.els = els
		return ix, nil
	}
}

func (p *parser) forStmt(level int) (stmt, error) {
	t := p.next()
	idx := ""
	if p.isOp("[") { // for [i, x] in a
		p.next()
		it := p.next()
		if it.kind != tkIdent {
			return nil, errAt(it, "for 后面应该是循环变量的名字")
		}
		idx = it.text
		if _, err := p.expect(","); err != nil {
			return nil, err
		}
	}
	v := p.next()
	if v.kind != tkIdent {
		return nil, errAt(v, "for 后面应该是循环变量的名字")
	}
	if idx != "" {
		if _, err := p.expect("]"); err != nil {
			return nil, err
		}
	}
	if idx != "" || p.isWord("in") {
		if !p.isWord("in") {
			return nil, errAt(p.peek(), "这里少了 %s", "in")
		}
		p.next()
		arr, err := p.expr()
		if err != nil {
			return nil, err
		}
		if err := p.lineDone(); err != nil {
			return nil, err
		}
		body, err := p.indented(level, t)
		if err != nil {
			return nil, err
		}
		return &forInS{t: t, idx: idx, v: v.text, arr: arr, body: body}, nil
	}
	if _, err := p.expect("="); err != nil {
		return nil, err
	}
	from, err := p.expr()
	if err != nil {
		return nil, err
	}
	if !p.isWord("to") {
		return nil, errAt(p.peek(), "for 循环要写成 for i = 0 to 10")
	}
	p.next()
	to, err := p.expr()
	if err != nil {
		return nil, err
	}
	var by expr
	if p.isWord("by") {
		p.next()
		if by, err = p.expr(); err != nil {
			return nil, err
		}
	}
	if err := p.lineDone(); err != nil {
		return nil, err
	}
	body, err := p.indented(level, t)
	if err != nil {
		return nil, err
	}
	return &forS{t: t, v: v.text, from: from, to: to, by: by, body: body}, nil
}

// typeDef parses type name and the fields below it, one a line: a type,
// a name, and = its default.
func (p *parser) typeDef(level int) (stmt, error) {
	p.next()
	name := p.next()
	ts := &typeS{t: name, name: name.text}
	if p.li >= len(p.lines) || p.lines[p.li].level <= level {
		return nil, errAt(name, "type 下面要列出字段")
	}
	for p.li < len(p.lines) && !p.lines[p.li].bad && p.lines[p.li].level > level {
		if l := p.lines[p.li]; l.level != level+1 {
			return nil, errAt(l.toks[0], "缩进不对")
		}
		p.startLine()
		f := typeField{varip: p.isWord("varip")}
		if f.varip {
			p.next()
		}
		t := p.peek()
		var typed bool
		if f.typ, typed = p.declType(); !typed {
			return nil, errAt(t, "字段要写成 类型 名字，如 float price")
		}
		f.t = p.next()
		var err error
		if p.isOp("=") {
			p.next()
			if f.def, err = p.expr(); err != nil {
				return nil, err
			}
		}
		if err := p.lineDone(); err != nil {
			return nil, err
		}
		ts.fields = append(ts.fields, f)
	}
	return ts, nil
}

// isFuncDef reports whether the line, at a name and (, defines a function:
// the brackets close and => follows.
func (p *parser) isFuncDef() bool {
	depth := 0
	for k := p.ti + 1; k < len(p.toks); k++ {
		t := p.toks[k]
		if t.kind != tkOp {
			continue
		}
		switch t.text {
		case "(", "[":
			depth++
		case ")", "]":
			depth--
			if depth == 0 {
				return k+1 < len(p.toks) && p.toks[k+1].kind == tkOp && p.toks[k+1].text == "=>"
			}
		}
	}
	return false
}

func (p *parser) funcDef(level int, method bool) (stmt, error) {
	name := p.next()
	p.next() // (
	f := &funcS{t: name, name: name.text, method: method}
	for !p.isOp(")") {
		typ, _ := p.declType()
		pt := p.next()
		if pt.kind != tkIdent {
			return nil, errAt(pt, "函数的参数应该是名字")
		}
		par := paramX{t: pt, typ: typ}
		if p.isOp("=") {
			p.next()
			d, err := p.expr()
			if err != nil {
				return nil, err
			}
			par.def = d
		}
		f.params = append(f.params, par)
		if p.isOp(",") {
			p.next()
		} else if !p.isOp(")") {
			return nil, errAt(p.peek(), "参数之间要用逗号隔开")
		}
	}
	p.next() // )
	if method && (len(f.params) == 0 || f.params[0].typ == "") {
		return nil, errAt(name, "method 的第一个参数要写明类型，如 method %s(pivot this)", name.text)
	}
	arrow := p.next()
	if p.atEnd() {
		body, err := p.indented(level, arrow)
		if err != nil {
			return nil, err
		}
		f.body = body
		return f, nil
	}
	body, err := p.body(level)
	if err != nil {
		return nil, err
	}
	f.body = body
	return f, nil
}

// qualifiers are the words before a type that say when its value is known.
var qualifiers = map[string]bool{"const": true, "input": true, "simple": true, "series": true}

// declType reads the type before a name, as float, series int, array<int>,
// int[], map<string, float> or a type of the script's own; ok is false,
// and the parser where it was, when no name follows one.
func (p *parser) declType() (typ string, ok bool) {
	save := p.ti
	isName := func() bool {
		t := p.peek()
		return p.ti < len(p.toks) && t.kind == tkIdent && !keywords[t.text]
	}
	for isName() && qualifiers[p.peek().text] && p.peekAt(1).kind == tkIdent {
		p.next()
		ok = true
	}
	mark := p.ti
	if typ = p.typeName(); typ != "" && isName() {
		return typ, true
	}
	if p.ti = mark; ok && isName() { // simple x, with no type
		return "", true
	}
	p.ti = save
	return "", false
}

// typeName reads a type, "" when there is none at the parser's place.
func (p *parser) typeName() string {
	t := p.peek()
	if t.kind != tkIdent || keywords[t.text] || p.atEnd() || p.deeper(t) != nil {
		return ""
	}
	defer func() { p.depth-- }()
	p.next()
	name := t.text
	if (name == "array" || name == "matrix" || name == "map") && p.isOp("<") {
		args := p.typeArgs()
		if want := map[string]int{"array": 1, "matrix": 1, "map": 2}[name]; len(args) != want {
			return ""
		}
		name += "<" + strings.Join(args, ",") + ">"
	}
	if p.isOp("[") && p.peekAt(1).kind == tkOp && p.peekAt(1).text == "]" {
		p.next()
		p.next()
		name = "array<" + name + ">"
	}
	return name
}

// typeArgs reads <a, b>, nil when it is not that.
func (p *parser) typeArgs() []string {
	p.next() // <
	var out []string
	for {
		for qualifiers[p.peek().text] {
			p.next()
		}
		n := p.typeName()
		if n == "" {
			return nil
		}
		out = append(out, n)
		if p.isOp(",") {
			p.next()
			continue
		}
		if !p.isOp(">") {
			return nil
		}
		p.next()
		return out
	}
}

// isTupleDecl reports whether the line is [a, b] = …
func (p *parser) isTupleDecl() bool {
	for k := p.ti; k < len(p.toks); k++ {
		if t := p.toks[k]; t.kind == tkOp && t.text == "]" {
			return k+1 < len(p.toks) && p.toks[k+1].kind == tkOp && (p.toks[k+1].text == "=" || p.toks[k+1].text == ":=")
		}
	}
	return false
}

func (p *parser) tupleDecl(level int) (stmt, error) {
	t := p.next()
	d := &tupleDeclS{t: t}
	for !p.isOp("]") {
		n := p.next()
		if n.kind != tkIdent {
			return nil, errAt(n, "[ ] 里应该是变量名")
		}
		d.names = append(d.names, n)
		if p.isOp(",") {
			p.next()
		}
	}
	p.next()
	if p.isOp(":=") {
		return nil, errAt(p.peek(), "Chartwick 不支持用 := 给 [a, b] 赋值，请用 =")
	}
	p.next()
	x, err := p.valueExpr(level)
	if err != nil {
		return nil, err
	}
	d.x = x
	return d, nil
}

// The expressions, by Pine's precedence: ?: below or, and, == !=, < > <= >=,
// + -, * / %, then the unary operators and not, then [] and calls.

func (p *parser) expr() (expr, error) {
	if p.isWord("if") || p.isWord("switch") {
		return nil, errAt(p.peek(), "if、switch 当值用时要放在 = 后面，单独占一行")
	}
	if err := p.deeper(p.peek()); err != nil {
		return nil, err
	}
	defer func() { p.depth-- }()
	c, err := p.binary(0)
	if err != nil {
		return nil, err
	}
	if !p.isOp("?") {
		return c, nil
	}
	t, hc := p.next(), p.high
	a, err := p.expr()
	if err != nil {
		return nil, err
	}
	ha := p.high
	if _, err := p.expect(":"); err != nil {
		return nil, err
	}
	b, err := p.expr()
	if err != nil {
		return nil, err
	}
	return &ternaryX{t: t, c: c, a: a, b: b}, p.above(t, hc, ha, p.high)
}

var levels = [][]string{{"or"}, {"and"}, {"==", "!="}, {"<", ">", "<=", ">="}, {"+", "-"}, {"*", "/", "%"}}

func (p *parser) binary(lv int) (expr, error) {
	if lv == len(levels) {
		return p.unary()
	}
	l, err := p.binary(lv + 1)
	if err != nil {
		return nil, err
	}
	for {
		t := p.peek()
		if p.atEnd() || (t.kind != tkOp && t.kind != tkIdent) {
			return l, nil
		}
		found := false
		for _, op := range levels[lv] {
			if t.text == op {
				found = true
			}
		}
		if !found {
			return l, nil
		}
		p.next()
		h := p.high
		r, err := p.binary(lv + 1)
		if err != nil {
			return nil, err
		}
		if err := p.above(t, h, p.high); err != nil {
			return nil, err
		}
		l = &binaryX{t: t, op: t.text, l: l, r: r}
	}
}

func (p *parser) unary() (expr, error) {
	if p.isOp("-") || p.isOp("+") || p.isWord("not") || p.isOp("!") {
		t := p.next()
		if err := p.deeper(t); err != nil {
			return nil, err
		}
		x, err := p.unary()
		p.depth--
		if err != nil {
			return nil, err
		}
		if err := p.above(t, p.high); err != nil {
			return nil, err
		}
		op := t.text
		if op == "!" {
			op = "not"
		}
		return &unaryX{t: t, op: op, x: x}, nil
	}
	x, err := p.primary()
	if err != nil {
		return nil, err
	}
	for {
		switch {
		case p.isOp("["):
			t, h := p.next(), p.high
			off, err := p.expr()
			if err != nil {
				return nil, err
			}
			if _, err := p.expect("]"); err != nil {
				return nil, err
			}
			if err := p.above(t, h, p.high); err != nil {
				return nil, err
			}
			x = &indexX{t: t, x: x, off: off}
		case p.isOp(".") && p.peekAt(1).kind == tkIdent && p.peekAt(2).kind == tkOp && p.peekAt(2).text == "(":
			p.next()
			t, h := p.next(), p.high
			p.next()
			c := &callX{t: t, fn: t.text, recv: x}
			if err := p.callArgs(c); err != nil {
				return nil, err
			}
			if err := p.above(t, h, p.high); err != nil {
				return nil, err
			}
			x = c
		case p.isOp(".") && p.peekAt(1).kind == tkIdent: // pivots.get(0).price
			p.next()
			t := p.next()
			x = &fieldX{t: t, x: x, name: t.text}
			if err := p.above(t, p.high); err != nil {
				return nil, err
			}
		default:
			return x, nil
		}
	}
}

// callArgs reads a call's arguments, after its (, and its ).
func (p *parser) callArgs(c *callX) error {
	h := 0
	for !p.isOp(")") {
		if p.atEnd() {
			return errAt(p.peek(), "少了 )")
		}
		var a argX
		if p.peek().kind == tkIdent && p.peekAt(1).kind == tkOp && p.peekAt(1).text == "=" {
			nt := p.next()
			a.name, a.t = nt.text, nt
			p.next()
		}
		x, err := p.expr()
		if err != nil {
			return err
		}
		if a.t.end == 0 {
			a.t = x.at()
		}
		a.x = x
		c.args = append(c.args, a)
		h = max(h, p.high)
		if p.isOp(",") {
			p.next()
		} else if p.atEnd() {
			return errAt(p.peek(), "少了 )")
		} else if !p.isOp(")") {
			return errAt(p.peek(), "参数之间要用逗号隔开")
		}
	}
	p.next()
	return p.above(c.t, h)
}

func (p *parser) primary() (expr, error) {
	t := p.next()
	p.high = 0
	switch t.kind {
	case tkNum:
		return &numLit{t}, nil
	case tkStr:
		return &strLit{t}, nil
	case tkColor:
		return &colorLit{t}, nil
	case tkIdent:
		switch t.text {
		case "true", "false":
			return &boolLit{t, t.text == "true"}, nil
		case "na":
			if !p.isOp("(") {
				return &naLit{t}, nil
			}
		}
		if keywords[t.text] {
			return nil, errAt(t, "这里不该出现 %s", t.text)
		}
		var targs []string
		if (t.text == "array.new" || t.text == "matrix.new" || t.text == "map.new") && p.isOp("<") {
			at := p.peek()
			if targs = p.typeArgs(); len(targs) != 1+boolInt(t.text == "map.new") {
				if t.text == "map.new" {
					return nil, errAt(at, "map.new 的类型要写成 map.new<键的类型, 值的类型>()")
				}
				return nil, errAt(at, "%s 的类型要写成 %s<类型>(…)", t.text, t.text)
			}
			if !p.isOp("(") {
				return nil, errAt(p.peek(), "这里少了 %s", "(")
			}
		}
		if !p.isOp("(") {
			return &nameRef{t}, nil
		}
		p.next()
		c := &callX{t: t, fn: t.text, targs: targs}
		return c, p.callArgs(c)
	case tkOp:
		switch t.text {
		case "(":
			x, err := p.expr()
			if err != nil {
				return nil, err
			}
			_, err = p.expect(")")
			return x, err
		case "[":
			tu, h := &tupleX{t: t}, 0
			for !p.isOp("]") {
				if p.atEnd() {
					return nil, errAt(p.peek(), "少了 ]")
				}
				x, err := p.expr()
				if err != nil {
					return nil, err
				}
				tu.xs = append(tu.xs, x)
				h = max(h, p.high)
				if p.isOp(",") {
					p.next()
				}
			}
			p.next()
			return tu, p.above(t, h)
		}
	}
	if t.text == "" {
		return nil, p.unfinished(t)
	}
	return nil, errAt(t, "这里不该出现 %s", describe(t))
}

package pine

import (
	"cmp"
	"math"
	"slices"
	"strings"
)

// ref is what a number refers to, as far as the compiler follows it: an
// array, a matrix or a map, of elements of type elem, or an object of kind
// obj, a drawing, a chart.point or of a type of the script's own (see
// obj.go and udt.go), or a member of an enum; and of a plain number, its
// type. Types are as c.typeName names them. The zero ref is a plain number
// of a type not followed.
type ref struct {
	arr, mat, dict bool
	key            string // a map's keys
	elem           string // as float, line or enum mode; "" when not followed
	obj            string
	num            string // "int", "float", "bool", "color", or "string" for text kept as its number: see box
}

// enumTag begins the name of an enum's type, telling it from an object's.
const enumTag = "enum "

func (r ref) held() bool { return r.arr || r.mat || r.dict }

func (r ref) isEnum() bool { return strings.HasPrefix(r.obj, enumTag) }

// or is r, with what it does not know taken from o.
func (r ref) or(o ref) ref {
	return ref{arr: r.arr || o.arr, mat: r.mat || o.mat, dict: r.dict || o.dict, key: cmp.Or(r.key, o.key),
		elem: cmp.Or(r.elem, o.elem), obj: cmp.Or(r.obj, o.obj), num: cmp.Or(r.num, o.num)}
}

// join is what a value that is a or b refers to.
func join(a, b cx) ref {
	switch {
	case isNaX(a) || a.k == kVoid || a.k == kMissing:
		return b.ref
	case isNaX(b) || b.k == kVoid || b.k == kMissing:
		return a.ref
	}
	r := a.ref.or(b.ref)
	switch an, bn := cmp.Or(a.num, a.lit), cmp.Or(b.num, b.lit); {
	case an == bn:
		r.num = an
	case (an == "int" || an == "float") && (bn == "int" || bn == "float"):
		r.num = "float"
	default:
		r.num = ""
	}
	return r
}

// refOf is what a value of the type t, as c.typeName names it, refers to.
func refOf(t string) ref {
	switch t {
	case "":
		return ref{}
	case "int", "float", "bool", "color", "string":
		return ref{num: t}
	}
	return ref{obj: t}
}

// elemRef is what an element of the array or matrix r, or a value of the
// map r, refers to; keyRef what a key of the map is.
func (r ref) elemRef() ref { return refOf(r.elem) }
func (r ref) keyRef() ref  { return refOf(r.key) }

// typeOf names v's type, for an array of it: "" when not followed.
func typeOf(v cx) string {
	switch {
	case v.k == kStr:
		return "string"
	case v.k != kFloat || v.held():
		return ""
	case v.lit != "":
		return v.lit
	}
	return cmp.Or(v.obj, v.num)
}

// refText writes r as a script would.
func refText(r ref) string {
	name := func(t string) string {
		t = strings.TrimPrefix(t, enumTag)
		if i := strings.LastIndexByte(t, '#'); i >= 0 {
			t = t[i+1:]
		}
		return cmp.Or(t, "?")
	}
	switch {
	case r.arr:
		return "array<" + name(r.elem) + ">"
	case r.mat:
		return "matrix<" + name(r.elem) + ">"
	case r.dict:
		return "map<" + name(r.key) + ", " + name(r.elem) + ">"
	}
	return name(cmp.Or(r.obj, r.num))
}

// live is whether the objects of the type t, as c.typeName names it, are
// kept only while something holds them.
func (c *compiler) live(t string) bool { return t == objPoint || c.types[t] != nil }

// typeRef is what a value of the type typ, as written, refers to; str is
// whether it is text.
func (c *compiler) typeRef(typ string, t token) (r ref, str bool, err error) {
	if head, rest, ok := strings.Cut(typ, "<"); ok && strings.HasSuffix(rest, ">") {
		parts := strings.Split(strings.TrimSuffix(rest, ">"), ",")
		for i, p := range parts {
			if strings.ContainsAny(p, "<>") {
				return ref{}, false, errAt(t, "%s 里不能再放数组、矩阵或 map，要放进 type 的字段里", head)
			}
			if parts[i], err = c.typeName(p, t); err != nil {
				return ref{}, false, err
			}
		}
		switch {
		case head == "array" && len(parts) == 1:
			return ref{arr: true, elem: parts[0]}, false, nil
		case head == "matrix" && len(parts) == 1:
			return ref{mat: true, elem: parts[0]}, false, nil
		case head == "map" && len(parts) == 2:
			return ref{dict: true, key: parts[0], elem: parts[1]}, false, nil
		}
		return ref{}, false, errAt(t, "不认识类型 %s", typ)
	}
	name, err := c.typeName(typ, t)
	if err != nil {
		return ref{}, false, err
	}
	return refOf(name), name == "string", nil
}

// typeName is the type written typ in the module being compiled, by the
// name refs have it: a type or enum of a library's own has the library's
// path before it, so that two of one name differ.
func (c *compiler) typeName(typ string, t token) (string, error) {
	switch typ {
	case "int", "float", "bool", "color", "string",
		objLabel, objLine, objBox, objLineFill, objPolyline, objTable, objPoint,
		objTileTable, objTileChart, objTilePlot, objTileHead:
		return typ, nil
	}
	mod, name := c.mod, typ
	if alias, rest, ok := strings.Cut(typ, "."); ok {
		if mod = c.mod.imports[alias]; mod == nil {
			return "", errAt(t, "不认识类型 %s", typ)
		}
		name = rest
	}
	if mod.bad {
		return "", errPoison
	}
	if u := mod.types[name]; u != nil {
		if u.bad {
			return "", errPoison
		}
		if mod != c.mod && !u.exported {
			return "", errAt(t, "%s 没有导出 %s", mod.path, name)
		}
		return u.id, nil
	}
	if lib := c.mod.imports[footprintLib]; lib != nil && lib.types[typ] != nil { // footprint, see footprints
		return lib.types[typ].id, nil
	}
	if e := mod.enums[name]; e != nil {
		if mod != c.mod && !e.exported {
			return "", errAt(t, "%s 没有导出 %s", mod.path, name)
		}
		return e.id, nil
	}
	return "", errAt(t, "不认识类型 %s", typ)
}

// enumType is an enum of the script's own. A value of it is the place of a
// member in its declaration.
type enumType struct {
	id       string // enumTag and its name
	name     string
	fields   []enumField
	exported bool
}

func (e *enumType) member(name string) int {
	return slices.IndexFunc(e.fields, func(f enumField) bool { return f.t.text == name })
}

func (e *enumType) title(v float64) string {
	if math.IsNaN(v) || int(v) < 0 || int(v) >= len(e.fields) {
		return naStr
	}
	return e.fields[int(v)].title
}

// value is the member in place i.
func (e *enumType) value(i int) cx {
	v := konstX(float64(i))
	v.obj = e.id
	return v
}

// How well an argument fits a parameter: as one of its type, as one that
// turns into it, as one whose type is not followed, or not at all.
const (
	fitNone = iota
	fitLoose
	fitCast
	fitExact
)

// fitOf is how well v fits a parameter that refers to r, text when str.
func fitOf(r ref, str bool, v cx) int {
	exact := func(ok bool) int {
		if ok {
			return fitExact
		}
		return fitNone
	}
	switch {
	case isNaX(v):
		return fitLoose
	case str || v.k == kStr:
		return exact(str && v.k == kStr)
	case v.k != kFloat:
		return fitNone
	case r.held() || v.held():
		if r.arr != v.arr || r.mat != v.mat || r.dict != v.dict {
			return fitNone
		}
		if v.elem == "" || r.elem == "" || r.key != "" && v.key == "" {
			return fitLoose
		}
		if r.elem == v.elem && r.key == v.key {
			return fitExact
		}
		isNum := func(t string) bool { return t == "int" || t == "float" }
		if r.key == v.key && isNum(r.elem) && isNum(v.elem) {
			return fitLoose
		}
		return fitNone
	case r.obj != "" || v.obj != "":
		if r.obj == v.obj {
			return fitExact
		}
		if v.obj == "" && typeOf(v) == "" {
			return fitLoose
		}
		return fitNone
	}
	switch have := typeOf(v); {
	case have == "":
		if r.num == "float" {
			return fitCast
		}
		return fitLoose
	case have == r.num:
		return fitExact
	case have == "int" && r.num == "float":
		return fitCast
	}
	return fitNone
}

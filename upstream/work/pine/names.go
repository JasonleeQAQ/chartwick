package pine

import (
	"cmp"
	"slices"
	"strings"
)

// Name is a name the script itself gives, and what it holds, for an editor to
// show: a variable, a parameter, or a function with what it gives.
type Name struct {
	Line int // of the declaration, from 1; that of the for for a loop's variable
	Name string
	Type string // as a script writes it: "float", "array<int>", "[float, float]"
}

// naming collects the types while the script compiles. A function is compiled
// at each call, so that a name in it can have several.
type naming struct {
	vars  map[nameAt][]*variable
	gives map[nameAt][]string
}

type nameAt struct {
	start int
	name  string
}

// typesOfName is after how many calls of a function its types are known well enough.
const typesOfName = 32

// named notes that the name declared at t is v.
func (c *compiler) named(t token, name string, v *variable) {
	if c.naming == nil || c.mod.path != "" || c.mod.prelude || name == "_" {
		return
	}
	at := nameAt{t.start, name}
	if l := c.naming.vars[at]; len(l) < typesOfName {
		c.naming.vars[at] = append(l, v)
	}
}

// gave notes that a call of f gave v.
func (c *compiler) gave(f *funcS, v cx) {
	if c.naming == nil || f.mod.path != "" || f.mod.prelude {
		return
	}
	at := nameAt{f.t.start, f.name}
	if l := c.naming.gives[at]; len(l) < typesOfName {
		c.naming.gives[at] = append(l, typeText(v))
	}
}

// typeText is v's type as a script writes it, "" when it is not known.
func typeText(v cx) string {
	switch v.k {
	case kStr:
		return "string"
	case kPlot:
		return "plot"
	case kHline:
		return "hline"
	case kTuple:
		parts := make([]string, len(v.refs))
		for i, r := range v.refs {
			parts[i] = refText(r)
		}
		return "[" + strings.Join(parts, ", ") + "]"
	case kFloat:
		if r := v.ref; r != (ref{}) {
			return refText(r)
		}
		return v.lit
	}
	return ""
}

// oneType is the type of a name that has those of l: a float where it is a
// float in one call and an int in another, "" where they have nothing in common.
func oneType(l []string) string {
	out := ""
	for _, t := range l {
		switch {
		case t == "" || t == out:
		case out == "":
			out = t
		case (t == "int" || t == "float") && (out == "int" || out == "float"):
			out = "float"
		default:
			return ""
		}
	}
	return out
}

// list is what was collected, in the order of src.
func (n *naming) list(src string) []Name {
	out := []Name{}
	add := func(at nameAt, types []string) {
		if t := oneType(types); t != "" {
			line, _ := lineCol(src, at.start)
			out = append(out, Name{line, at.name, t})
		}
	}
	for at, vars := range n.vars {
		types := make([]string, len(vars))
		for i, v := range vars {
			types[i] = typeText(cx{k: v.k, ref: v.ref})
		}
		add(at, types)
	}
	for at, types := range n.gives {
		add(at, types)
	}
	slices.SortFunc(out, func(a, b Name) int { return cmp.Or(cmp.Compare(a.Line, b.Line), cmp.Compare(a.Name, b.Name)) })
	return out
}

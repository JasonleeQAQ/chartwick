package main

import (
	"bufio"
	"fmt"
	"math"
	"math/bits"
	"reflect"
	"slices"
	"strconv"
)

// sink takes down what a run gives.
type sink interface {
	name(s string) // of what comes next
	num(v uint64)
	str(s string)
	float(v float64)
}

// hash is a sink that keeps 64 bits of it all.
type hash struct{ h uint64 }

func (h *hash) num(v uint64) { h.h = bits.RotateLeft64(h.h^v, 29)*0x9e3779b97f4a7c15 + 1 }
func (h *hash) name(string)  {}
func (h *hash) str(s string) {
	h.num(uint64(len(s)))
	for i := 0; i < len(s); i++ {
		h.num(uint64(s[i]))
	}
}

// Every bit of a number counts, the sign of zero too, but one na is as good
// as another: which of two operands' NaN a sum has is up to the processor.
func (h *hash) float(v float64) {
	if math.IsNaN(v) {
		h.num(0x7ff8dead)
		return
	}
	h.num(math.Float64bits(v))
}
func (h *hash) String() string { return fmt.Sprintf("%016x", h.h) }

// text is a sink that prints it, a value a line.
type text struct{ w *bufio.Writer }

func (t *text) name(s string)   { fmt.Fprintf(t.w, "%s:\n", s) }
func (t *text) num(v uint64)    { fmt.Fprintf(t.w, "  %d\n", v) }
func (t *text) str(s string)    { fmt.Fprintf(t.w, "  %q\n", s) }
func (t *text) float(v float64) { fmt.Fprintf(t.w, "  %s\n", strconv.FormatFloat(v, 'g', -1, 64)) }

// skipped are the names of fields that are left out: those only the newer of
// two versions has.
var skipped = map[string]bool{}

// take puts v and all it exports into to.
func take(to sink, v reflect.Value) {
	switch v.Kind() {
	case reflect.Float64:
		to.float(v.Float())
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64:
		to.num(uint64(v.Int()))
	case reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		to.num(v.Uint())
	case reflect.Bool:
		to.num(map[bool]uint64{true: 1}[v.Bool()])
	case reflect.String:
		to.str(v.String())
	case reflect.Slice, reflect.Array:
		to.num(uint64(v.Len()))
		if v.Type().Elem().Kind() == reflect.Float64 && v.Kind() == reflect.Slice {
			for _, x := range v.Interface().([]float64) {
				to.float(x)
			}
			return
		}
		for i := range v.Len() {
			take(to, v.Index(i))
		}
	case reflect.Map:
		keys := v.MapKeys()
		slices.SortFunc(keys, func(a, b reflect.Value) int {
			x, y := fmt.Sprint(a.Interface()), fmt.Sprint(b.Interface())
			return map[bool]int{true: -1, false: 1}[x < y]
		})
		to.num(uint64(len(keys)))
		for _, k := range keys {
			take(to, k)
			take(to, v.MapIndex(k))
		}
	case reflect.Pointer, reflect.Interface:
		if v.IsNil() {
			to.num(0)
			return
		}
		to.num(1)
		take(to, v.Elem())
	case reflect.Struct:
		for i := range v.NumField() {
			if f := v.Type().Field(i); f.IsExported() && !skipped[f.Name] {
				to.name(f.Name)
				take(to, v.Field(i))
			}
		}
	}
}

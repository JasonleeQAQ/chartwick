package pine

import (
	"reflect"
	"testing"
)

// A field that equal does not look at would keep a run that is of another
// symbol.
func TestSymbolInfoEqual(t *testing.T) {
	full := func() *SymbolInfo { return &SymbolInfo{Ticker: "AAPL", Numbers: map[string]float64{"employees": 1}} }
	if !full().equal(full()) || !(&SymbolInfo{}).equal(&SymbolInfo{Numbers: map[string]float64{}}) {
		t.Fatal("the same differ")
	}
	for i := range reflect.TypeFor[SymbolInfo]().NumField() {
		x := full()
		f := reflect.ValueOf(x).Elem().Field(i)
		switch f.Kind() {
		case reflect.String:
			f.SetString("other")
		case reflect.Float64:
			f.SetFloat(7)
		case reflect.Int64:
			f.SetInt(7)
		case reflect.Bool:
			f.SetBool(true)
		case reflect.Map:
			f.Set(reflect.ValueOf(map[string]float64{"employees": 2}))
		default:
			t.Fatalf("a field of a new kind: %s", f.Kind())
		}
		if x.equal(full()) {
			t.Errorf("%s is not compared", reflect.TypeFor[SymbolInfo]().Field(i).Name)
		}
	}
}

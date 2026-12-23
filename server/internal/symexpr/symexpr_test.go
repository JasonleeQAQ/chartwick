package symexpr

import (
	"errors"
	"math"
	"strings"
	"testing"
)

func TestParseWritesOneForm(t *testing.T) {
	for in, want := range map[string]string{
		"US:AAPL/US:MSFT":                  "US:AAPL/US:MSFT",
		" US:AAPL / US:MSFT ":              "US:AAPL/US:MSFT",
		"2*US:A - US:B":                    "2*US:A-US:B",
		"US:A - B":                         "US:A-(B)",
		"US:BRK-B/US:AAPL":                 "US:BRK-B/US:AAPL",
		"US:BRK-B-US:AAPL":                 "US:BRK-B-US:AAPL",
		"NSE:BAJAJ-AUTO/NSE:M&M":           "NSE:BAJAJ-AUTO/NSE:M&M",
		"1/BTCUSDT":                        "1/BTCUSDT",
		"BITSTAMP:BTCUSD-BTCUSDT":          "BITSTAMP:BTCUSD-(BTCUSDT)",
		"((US:A))":                         "US:A",
		"(US:A+US:C)/2":                    "(US:A+US:C)/2",
		"US:A-(US:C-US:D)":                 "US:A-(US:C-US:D)",
		"US:A/(US:C*US:D)":                 "US:A/(US:C*US:D)",
		"US:A^2^0.5":                       "US:A^(2^0.5)",
		"NSE:BAJAJ-AUTO - BTCUSDT":         "NSE:BAJAJ-AUTO-(BTCUSDT)",
		"(US:A^2)^0.5":                     "(US:A^2)^0.5",
		"-US:A^2":                          "-US:A^2", // -(A^2)
		"-(US:A+1)":                        "-(US:A+1)",
		"--US:A":                           "-(-US:A)",
		"1000PEPEUSDT/2":                   "1000PEPEUSDT/2",
		"US:A*-1":                          "US:A*-1",
		"US:A-2":                           "US:A-2",
		"CME:NQ/CME:ES*100000000000000000": "CME:NQ/CME:ES*100000000000000000",
	} {
		e, err := Parse(in)
		if err != nil {
			t.Errorf("Parse(%q): %v", in, err)
			continue
		}
		if got := e.String(); got != want {
			t.Errorf("Parse(%q) writes %q, want %q", in, got, want)
			continue
		}
		again, err := Parse(want)
		if err != nil || again.String() != want {
			t.Errorf("%q does not read back: %v", want, err)
			continue
		}
		v := []float64{3, 7, 11, 13, 17, 19}
		a, _ := e.Eval(v[:len(e.Legs)])
		b, _ := again.Eval(v[:len(again.Legs)])
		if a != b && math.Abs(a-b) > 1e-12*math.Abs(a) {
			t.Errorf("%q is %v, read back %v", in, a, b)
		}
	}
}

func TestParseRefuses(t *testing.T) {
	nested := func(n int) string { return strings.Repeat("(", n) + "US:A" + strings.Repeat(")", n) }
	for in, want := range map[string]error{
		"":                              ErrSyntax,
		"1+2":                           ErrNoSymbol,
		"US:A//US:B":                    ErrSyntax,
		"US:A/":                         ErrSyntax,
		"/US:A":                         ErrSyntax,
		"US:A US:B":                     ErrSyntax,
		"(US:A":                         ErrSyntax,
		"US:A)":                         ErrSyntax,
		"US:A/..":                       ErrSyntax,
		"US:A/../etc":                   ErrSyntax,
		"US:A;rm":                       ErrSyntax,
		"US:A/<b>":                      ErrSyntax,
		"US:A/\x00":                     ErrSyntax,
		"US:A/é":                        ErrSyntax,
		"US:A/US:B:C":                   ErrSyntax,
		"US:A/:B":                       ErrSyntax,
		"US:A*1.2.3":                    ErrSyntax,
		"A1/A2/A3/A4/A5/A6/A7":          ErrTooMany,
		nested(maxDepth + 1):            ErrTooDeep,
		strings.Repeat("(", 200):        ErrTooDeep,
		strings.Repeat("-", 200) + "A1": ErrTooDeep,
		"A1" + strings.Repeat("^2", 40): ErrTooDeep,
		"A1" + strings.Repeat("+1", 60): ErrTooLong,
		strings.Repeat("A", MaxLen+1):   ErrTooLong,
	} {
		if e, err := Parse(in); !errors.Is(err, want) {
			t.Errorf("Parse(%q) = %v, %v, want %v", in, e, err, want)
		}
	}
	if _, err := Parse(nested(maxDepth)); err != nil {
		t.Errorf("%d brackets: %v", maxDepth, err)
	}
	if _, err := Parse("A1/A2/A3/A4/A5/A6/A1"); err != nil {
		t.Errorf("6 symbols, one twice: %v", err)
	}
}

func TestEval(t *testing.T) {
	for in, want := range map[string]float64{
		"A1+A2*2":      8,
		"(A1+A2)*2":    10,
		"A1-A2-1":      -2,
		"A1/A2/2":      1.0 / 3,
		"2^A2^A1":      512,
		"-A1^2":        -4,
		"A2*-A1":       -6,
		"1/A1":         0.5,
		"A1 - -A2":     5,
		"(A1+A2)/A1^0": 5,
	} {
		e, err := Parse(in)
		if err != nil {
			t.Fatal(in, err)
		}
		v := make([]float64, len(e.Legs))
		for i, l := range e.Legs {
			v[i] = map[string]float64{"A1": 2, "A2": 3}[l]
		}
		if got, ok := e.Eval(v); !ok || math.Abs(got-want) > 1e-12 {
			t.Errorf("%s = %v, want %v", in, got, want)
		}
	}
	e, _ := Parse("1/(A1-A1)")
	if v, ok := e.Eval([]float64{2}); ok {
		t.Errorf("a division by zero gives %v", v)
	}
	e, _ = Parse("(0-A1)^0.5")
	if v, ok := e.Eval([]float64{2}); ok {
		t.Errorf("the root of a negative number gives %v", v)
	}
}

func TestLinear(t *testing.T) {
	for in, want := range map[string]bool{
		"A1-A2": true, "2*A1-A2/3": true, "-A1": true, "A1/A2": false, "A1*A2": false, "A1^2": false, "A1+1": false, "1/A1": false,
	} {
		e, _ := Parse(in)
		if e.Linear() != want {
			t.Errorf("%s linear: %v", in, !want)
		}
	}
}

func TestMoney(t *testing.T) {
	of := func(sym string) (string, string) {
		switch sym {
		case "FX:USDJPY":
			return "JPY", "USD"
		case "FX:USDHKD":
			return "HKD", "USD"
		case "X:H":
			return "HKD", ""
		case "X:NONE":
			return "", ""
		}
		return "USD", ""
	}
	for in, want := range map[string]string{
		"X:A*FX:USDJPY": "JPY", "FX:USDJPY*X:A/31.1": "JPY", "X:H/FX:USDHKD": "USD", "X:H/FX:USDHKD*FX:USDJPY": "JPY",
		"X:A*FX:USDJPY-X:B*FX:USDJPY": "JPY", "X:A*FX:USDJPY-X:B": "", "X:A/X:B": "", "X:A*X:B": "", "X:A/FX:USDJPY": "",
		"X:NONE*FX:USDJPY": "", "1/X:A": "", "X:A*2^3": "USD", "X:A^2": "",
	} {
		e, err := Parse(in)
		if err != nil {
			t.Fatal(in, err)
		}
		if got := e.Money(of); got != want {
			t.Errorf("%s is in %q, want %q", in, got, want)
		}
	}
}

func FuzzParse(f *testing.F) {
	for _, s := range []string{"US:A/US:B", "2*A1-(A2^3)", "US:BRK-B-A", "-(-A)"} {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, s string) {
		e, err := Parse(s)
		if err != nil {
			return
		}
		out := e.String()
		again, err := Parse(out)
		if err != nil {
			if errors.Is(err, ErrTooLong) || errors.Is(err, ErrTooDeep) {
				return // the brackets it adds
			}
			t.Fatalf("%q writes %q: %v", s, out, err)
		}
		if got := again.String(); got != out {
			t.Fatalf("%q writes %q, then %q", s, out, got)
		}
	})
}

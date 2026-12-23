package markets

import (
	"testing"
)

func TestCountriesAndTheNasdaq100(t *testing.T) {
	for code, want := range map[string]Class{
		"AAPL": {Country: "US", NDX: true}, "GOOG": {Country: "US", NDX: true}, "ASML": {Country: "NL", NDX: true}, "JPM": {Country: "US"},
		// Symbols that belonged to another company, and a town that has a namesake.
		"B": {Country: "CA"}, "TEN": {Country: "GR"}, "CDNA": {Country: "US"},
		// Two seats, or none that is beyond doubt.
		"SPOT": {}, "ZZAX": {},
	} {
		if c := classOf("US:" + code); c.Country != want.Country || c.NDX != want.NDX {
			t.Errorf("%s: %q, in the Nasdaq-100 %v", code, c.Country, c.NDX)
		}
	}
	all, seen, countries, members := classes(), map[string]string{}, 0, 0
	for _, f := range listedIn(countryList) {
		if len(f[0]) != 2 || len(f) < 2 {
			t.Errorf("%v", f)
		}
		for _, code := range f[1:] {
			if seen[code] != "" {
				t.Errorf("%s is in %s and %s", code, seen[code], f[0])
			}
			seen[code] = f[0]
		}
	}
	for _, c := range all {
		countries += b2i(c.Country != "")
		members += b2i(c.NDX)
	}
	if n := len(listedIn(nasdaq100)); countries < len(all)*9/10 || members != n || n < 95 || n > 110 {
		t.Errorf("%d of %d have a country; %d of %d members", countries, len(all), members, n)
	}
}

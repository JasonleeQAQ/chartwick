package economy

import (
	_ "embed"
	"slices"
	"strings"
)

//go:embed countries.txt
var countriesText string

// two are the codes with two letters by those with three.
var two = func() map[string]string {
	out := map[string]string{}
	for line := range strings.Lines(countriesText) {
		if three, code, ok := strings.Cut(strings.TrimSpace(line), " "); ok && three != "#" {
			out[three] = code
		}
	}
	return out
}()

var real = func() map[string]bool {
	out := map[string]bool{}
	for _, code := range two {
		out[code] = true
	}
	return out
}()

// Groups of countries that are kept beside them. They have no rank.
var Groups = []string{"1W", "EU", "EA", "G7", "G20", "OECD"}

// groups by what the offices call them.
var groups = map[string]string{
	"WLD": "1W",
	"EUU": "EU", "EU": "EU", "EU27_2020": "EU",
	"EMU": "EA", "EA": "EA", "EA20": "EA", "EA21": "EA", "XM": "EA",
	"G7": "G7", "G20": "G20", "OECD": "OECD",
}

// codeOf is the country or group an office means, "" for one that is not kept.
func codeOf(name string) string {
	switch name {
	case "EL":
		return "GR"
	case "UK":
		return "GB"
	}
	if g := groups[name]; g != "" {
		return g
	}
	if len(name) == 2 && real[name] {
		return name
	}
	return two[name]
}

// Codes are all countries and groups, in order.
func Codes() []string {
	out := slices.Clone(Groups)
	for code := range real {
		out = append(out, code)
	}
	slices.Sort(out)
	return out
}

// IsArea is whether code is a country or a group.
func IsArea(code string) bool { return real[code] || slices.Contains(Groups, code) }

// euro has the first month in which a country paid with it.
var euro = map[string]string{
	"AT": "1999-01", "BE": "1999-01", "DE": "1999-01", "ES": "1999-01", "FI": "1999-01", "FR": "1999-01", "IE": "1999-01", "IT": "1999-01",
	"LU": "1999-01", "NL": "1999-01", "PT": "1999-01", "GR": "2001-01", "SI": "2007-01", "CY": "2008-01", "MT": "2008-01", "SK": "2009-01",
	"EE": "2011-01", "LV": "2014-01", "LT": "2015-01", "HR": "2023-01", "BG": "2026-01",
}

// european are those whose figures Eurostat keeps up to date.
var european = func() map[string]bool {
	out := map[string]bool{"EU": true, "EA": true, "IS": true, "NO": true, "CH": true}
	for _, code := range strings.Fields("CZ DK HU PL RO SE") {
		out[code] = true
	}
	for code := range euro {
		out[code] = true
	}
	return out
}()

package pine

import (
	"math"
	"slices"
	"strconv"
	"strings"
)

// The number patterns str.format's {0,number,…} and str.tostring's format
// take, as Java's DecimalFormat: 0 a digit always shown, # one shown when
// there is one, . the decimal point, , the grouping, % times 100 and ‰
// times 1000 with their sign, other characters as they are, those between '
// too. After a ; comes what stands around a negative number in place of the
// minus. The two differ in how they round: str.format goes by the number as
// it is held, a tie to the even digit, and str.tostring by its shortest
// decimals, a tie up.

// numberStyles are the named styles of str.format's number placeholders.
var numberStyles = map[string]string{"": "#,##0.###", "integer": "#,##0", "percent": "#,##0%", "currency": "$#,##0.00"}

// affixes are the texts before and after a number.
type affixes struct{ before, after string }

// subpattern is a pattern's half for one sign: the texts around its digits,
// and those.
func subpattern(s string) (around affixes, digits string) {
	var before, after strings.Builder
	out, quoted := &before, false
	for i := 0; i < len(s); i++ {
		switch c := s[i]; {
		case c == '\'' && i+1 < len(s) && s[i+1] == '\'':
			out.WriteByte('\'')
			i++
		case c == '\'':
			quoted = !quoted
		case !quoted && strings.IndexByte("#0,.", c) >= 0 && out == &before:
			end := i
			for end < len(s) && strings.IndexByte("#0,.", s[end]) >= 0 {
				end++
			}
			digits, out = s[i:end], &after
			i = end - 1
		default:
			out.WriteByte(c)
		}
	}
	return affixes{before.String(), after.String()}, digits
}

// halves are the parts of pattern before and after its ;.
func halves(pattern string) (positive, negative string) {
	if strings.IndexByte(pattern, ';') < 0 {
		return pattern, ""
	}
	quoted := false
	for i := range len(pattern) {
		switch pattern[i] {
		case '\'':
			quoted = !quoted
		case ';':
			if !quoted {
				return pattern[:i], pattern[i+1:]
			}
		}
	}
	return pattern, ""
}

// patternText is v written by pattern: as str.format does with exact, else as
// str.tostring.
func patternText(v float64, pattern string, exact bool) string {
	if math.IsNaN(v) || math.IsInf(v, 0) && !exact {
		return "NaN"
	}
	positive, negative := halves(pattern)
	around, digits := subpattern(positive)
	if digits == "" {
		return around.before + around.after
	}
	switch {
	case strings.Contains(around.before+around.after, "%"):
		v *= 100
	case strings.Contains(around.before+around.after, "‰"):
		v *= 1000
	}
	whole, frac, _ := strings.Cut(digits, ".")
	minFrac := strings.Count(frac, "0")
	maxFrac := minFrac + strings.Count(frac, "#")
	minInt := strings.Count(whole, "0")
	group := 0
	if i := strings.LastIndexByte(whole, ','); i >= 0 {
		group = len(whole) - i - 1
	}

	intPart, fracPart := decimals(math.Abs(v), maxFrac, exact)
	for len(fracPart) > minFrac && strings.HasSuffix(fracPart, "0") {
		fracPart = fracPart[:len(fracPart)-1]
	}
	minus := math.Signbit(v) && (exact || strings.Trim(intPart+fracPart, "0") != "") // str.tostring has no -0
	if intPart == "0" && minInt == 0 && minFrac > 0 {
		intPart = "" // #.00 has no digit before the point that must be there
	}
	if len(intPart) < minInt {
		intPart = strings.Repeat("0", minInt-len(intPart)) + intPart
	}
	if group > 0 && len(intPart) > group && intPart != "∞" {
		var b strings.Builder
		for i := range len(intPart) {
			if i > 0 && (len(intPart)-i)%group == 0 {
				b.WriteByte(',')
			}
			b.WriteByte(intPart[i])
		}
		intPart = b.String()
	}
	if fracPart != "" {
		intPart += "." + fracPart
	}
	if minus {
		if own, _ := subpattern(negative); negative != "" && own != around {
			around = own
		} else {
			around.before = "-" + around.before
		}
	}
	return around.before + intPart + around.after
}

// decimals are the digits of v, 0 or more, before and after its point,
// rounded to n after it.
func decimals(v float64, n int, exact bool) (whole, frac string) {
	if math.IsInf(v, 0) {
		return "∞", ""
	}
	if exact {
		whole, frac, _ = strings.Cut(strconv.FormatFloat(v, 'f', n, 64), ".")
		return whole, frac
	}
	whole, frac, _ = strings.Cut(strconv.FormatFloat(v, 'f', -1, 64), ".")
	if len(frac) <= n {
		return whole, frac + strings.Repeat("0", n-len(frac))
	}
	up := frac[n] >= '5'
	d := []byte(whole + frac[:n])
	for i := len(d) - 1; up && i >= 0; i-- {
		if up = d[i] == '9'; up {
			d[i] = '0'
		} else {
			d[i]++
		}
	}
	if up {
		d = slices.Insert(d, 0, '1')
	}
	return string(d[:len(d)-n]), string(d[len(d)-n:])
}

// numText is v as str.tostring writes it without a format: ten decimals at
// most, and with an exponent where it is very large or very small.
func numText(v float64) string {
	size := math.Abs(v)
	switch {
	case math.IsNaN(v) || math.IsInf(v, 0):
		return "NaN"
	case size == math.Trunc(size) && size < 1e15:
		return strconv.FormatInt(int64(v), 10)
	case size > 1e-21 && size < 1e21:
		s := strconv.FormatFloat(size, 'f', -1, 64)
		if i := strings.IndexByte(s, '.'); i >= 0 && len(s)-i > 11 {
			whole, frac := decimals(size, 10, false)
			s = strings.TrimRight(strings.TrimRight(whole+"."+frac, "0"), ".")
		}
		if v < 0 && s != "0" {
			s = "-" + s
		}
		return s
	}
	digits, exp, _ := strings.Cut(strconv.FormatFloat(v, 'e', 10, 64), "e")
	n, _ := strconv.Atoi(exp)
	return strings.TrimRight(strings.TrimRight(digits, "0"), ".") + "E" + strconv.Itoa(n)
}

// javaText is v as an element of an array is written by str.format.
func javaText(v float64) string {
	switch size := math.Abs(v); {
	case math.IsNaN(v):
		return "NaN"
	case math.IsInf(v, 0):
		return strings.TrimPrefix(strconv.FormatFloat(v, 'f', -1, 64)+"inity", "+")
	case v == 0 || size >= 1e-3 && size < 1e7:
		s := strconv.FormatFloat(v, 'f', -1, 64)
		if strings.IndexByte(s, '.') < 0 {
			s += ".0"
		}
		return s
	}
	digits, exp, _ := strings.Cut(strconv.FormatFloat(v, 'e', -1, 64), "e")
	if strings.IndexByte(digits, '.') < 0 {
		digits += ".0"
	}
	n, _ := strconv.Atoi(exp)
	return digits + "E" + strconv.Itoa(n)
}

// formatNumber is str.tostring's v in format: a pattern, or one of the
// format.* kinds. tick is the market's, for format.mintick.
func formatNumber(v float64, format string, tick float64) string {
	switch format {
	case "", "inherit", "price":
		return numText(v)
	case "mintick":
		if math.IsNaN(v) {
			return "NaN"
		}
		_, frac := decimals(tick, tickDigits(tick), true)
		return patternText(roundHalfAway(v/tick)*tick, "0."+strings.Repeat("0", len(frac)), true)
	case "percent": // not times 100: 85.68 is 85.68%
		return patternText(v, "0.00", false) + "%"
	case "volume":
		for _, u := range []struct {
			size float64
			unit string
		}{{1e12, "T"}, {1e9, "B"}, {1e6, "M"}, {1e3, "K"}} {
			if math.Abs(v) >= u.size {
				return patternText(v/u.size, "0.###", false) + u.unit
			}
		}
		return patternText(v, "0", false)
	}
	return patternText(v, format, false)
}

// tickDigits is how many decimals the prices of a market of tick have: two
// for 0.25.
func tickDigits(tick float64) int {
	_, frac, _ := strings.Cut(strconv.FormatFloat(tick, 'f', -1, 64), ".")
	return min(len(frac), 16)
}

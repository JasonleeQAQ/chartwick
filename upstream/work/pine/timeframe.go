package pine

import (
	"strconv"
	"strings"
)

// shortTF writes "1D", "1W" and "1M" the way Env.Period and Data have them, without the 1.
func shortTF(tf string) string {
	tf = strings.TrimSpace(tf)
	if tf == "1D" || tf == "1W" || tf == "1M" {
		return tf[1:]
	}
	return tf
}

// parseTF reads a timeframe: how many of which unit, 0 for minutes.
func parseTF(tf string) (n int, unit byte, ok bool) {
	tf = strings.TrimSpace(tf)
	if tf == "" || len(tf) > 8 { // a script can write anything, and ask for it in a loop
		return 0, 0, false
	}
	num, u := tf, byte(0)
	if last := tf[len(tf)-1]; last < '0' || last > '9' {
		num, u = tf[:len(tf)-1], last
	}
	n = 1
	if num != "" {
		v, err := strconv.Atoi(num)
		if err != nil || v <= 0 {
			return 0, 0, false
		}
		n = v
	}
	switch u {
	case 0:
		if num == "" {
			return 0, 0, false
		}
		return n, 0, true
	case 'm':
		return n, 0, true
	case 'h', 'H':
		return n * 60, 0, true
	case 's', 'S':
		return n, 'S', true
	case 'd', 'D':
		return n, 'D', true
	case 'w', 'W':
		return n, 'W', true
	case 'M':
		return n, 'M', true
	}
	return 0, 0, false
}

// unit is what a bar of e is: how many of which unit, 0 for minutes. Its
// length tells where Period does not.
func (e *Env) unit() (n int, unit byte) {
	if n, unit, ok := parseTF(e.Period); ok {
		return n, unit
	}
	n, unit, _ = parseTF(tfFromSeconds(e.IntervalMs / 1000))
	return max(n, 1), unit
}

func tfFromSeconds(sec int64) string {
	switch {
	case sec <= 0:
		return ""
	case sec < 60:
		return strconv.FormatInt(sec, 10) + "S"
	case sec%(30*86_400) == 0:
		if n := sec / (30 * 86_400); n > 1 {
			return strconv.FormatInt(n, 10) + "M"
		}
		return "M"
	case sec%(7*86_400) == 0:
		if n := sec / (7 * 86_400); n > 1 {
			return strconv.FormatInt(n, 10) + "W"
		}
		return "W"
	case sec%86_400 == 0:
		if n := sec / 86_400; n > 1 {
			return strconv.FormatInt(n, 10) + "D"
		}
		return "D"
	default:
		return strconv.FormatInt(max(sec/60, 1), 10)
	}
}

// tfMillis is how long a bar of tf is, as "5", "240", "4H", "D", "3D", "W",
// "M" or "30S"; the chart's for "".
func tfMillis(tf string, env Env) int64 {
	n, unit, ok := parseTF(tf)
	if !ok {
		return env.IntervalMs
	}
	switch unit {
	case 0:
		return int64(n) * 60_000
	case 'S':
		return int64(n) * 1000
	case 'D':
		return int64(n) * 86_400_000
	case 'W':
		return int64(n) * 7 * 86_400_000
	case 'M':
		return int64(n) * 30 * 86_400_000
	}
	return env.IntervalMs
}

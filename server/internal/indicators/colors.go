package indicators

import (
	"fmt"
	"math"
	"strconv"
	"strings"

	"candle/pine"
)

// cssCache writes the colors of a row of bars: mostly the same few, one after
// another, so their texts are made once and shared.
type cssCache struct {
	packed float64
	css    string
	any    bool
	seen   map[float64]string
}

func (c *cssCache) of(v float64, keepZeroAlpha bool) string {
	if v != v {
		return ""
	}
	if c.any && v == c.packed {
		return c.css
	}
	css, ok := c.seen[v]
	if !ok {
		css = packFloatToCSS(v, keepZeroAlpha)
		if c.seen == nil {
			c.seen = map[float64]string{}
		}
		c.seen[v] = css
	}
	c.packed, c.css, c.any = v, css, true
	return css
}

// compressColors is the one color all of packed have, or each bar's.
func compressColors(packed []float64, keepZeroAlpha bool) (string, ColorSeries) {
	if len(packed) == 0 {
		return "", nil
	}
	var css cssCache
	first := css.of(packed[0], keepZeroAlpha)
	same := 1
	for same < len(packed) && css.of(packed[same], keepZeroAlpha) == first {
		same++
	}
	if same == len(packed) {
		return first, nil
	}
	cols := make(ColorSeries, len(packed))
	for i, v := range packed {
		cols[i] = css.of(v, keepZeroAlpha)
	}
	return "", cols
}

func packFloatToCSS(v float64, keepZeroAlpha bool) string {
	r, g, b, a, ok := pine.Unpack(v)
	if !ok {
		return ""
	}
	return rgbaToCSS(r, g, b, a, keepZeroAlpha)
}

func uint32ToCSS(c uint32, keepZeroAlpha bool) string {
	if c == 0 {
		return ""
	}
	r := uint8(c >> 24)
	g := uint8(c >> 16)
	b := uint8(c >> 8)
	a := uint8(c)
	return rgbaToCSS(r, g, b, a, keepZeroAlpha)
}

func rgbaToCSS(r, g, b, a uint8, keepZeroAlpha bool) string {
	if a == 0 {
		if !keepZeroAlpha {
			return ""
		}
		return fmt.Sprintf("rgba(%d,%d,%d,0)", r, g, b)
	}
	if a == 255 {
		return fmt.Sprintf("#%02x%02x%02x", r, g, b)
	}
	alpha := math.Round(float64(a)/255.0*1000) / 1000
	return fmt.Sprintf("rgba(%d,%d,%d,%g)", r, g, b, alpha)
}

func parseCSSColor(s string) (float64, bool) {
	s = strings.TrimSpace(s)
	if strings.HasPrefix(s, "#") {
		hexStr := s[1:]
		if len(hexStr) == 6 {
			v, err := strconv.ParseUint(hexStr, 16, 32)
			if err != nil {
				return 0, false
			}
			return pine.Pack(uint8(v>>16), uint8(v>>8), uint8(v), 255), true
		}
		if len(hexStr) == 8 {
			v, err := strconv.ParseUint(hexStr, 16, 32)
			if err != nil {
				return 0, false
			}
			return pine.Pack(uint8(v>>24), uint8(v>>16), uint8(v>>8), uint8(v)), true
		}
	}
	if strings.HasPrefix(s, "rgba(") && strings.HasSuffix(s, ")") {
		parts := strings.Split(s[5:len(s)-1], ",")
		if len(parts) == 4 {
			r, err1 := strconv.Atoi(strings.TrimSpace(parts[0]))
			g, err2 := strconv.Atoi(strings.TrimSpace(parts[1]))
			b, err3 := strconv.Atoi(strings.TrimSpace(parts[2]))
			af, err4 := strconv.ParseFloat(strings.TrimSpace(parts[3]), 64)
			if err1 == nil && err2 == nil && err3 == nil && err4 == nil {
				a := uint8(math.Round(min(max(af, 0), 1) * 255))
				return pine.Pack(uint8(min(max(r, 0), 255)), uint8(min(max(g, 0), 255)), uint8(min(max(b, 0), 255)), a), true
			}
		}
	}
	return 0, false
}

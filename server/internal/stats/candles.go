package stats

import (
	"math"

	"chartwick/internal/provider"
)

// The candlestick patterns of the library's scripts (pattern_*.pine), with the
// trend filter those begin with: a reversal counts only after the move it
// turns, by the close against its 50-bar average on the pattern's first bar.

// candle is one bar as the rules see it. Comparisons with what is not known,
// NaN, are false.
type candle struct {
	o, h, l, c             float64
	body, top, foot, mid   float64
	span, upper, lower     float64
	usual, eps             float64 // usual is the mean body of the ten bars before
	white, black           bool
	long, small, doji      bool
	noUpper, noLower, full bool
	rising, falling        bool
}

// A Pattern is one the last bars can form.
type Pattern struct {
	// Code stands in saved screens: a pattern keeps it, a new one gets one of
	// its own. Above 0 bullish, below bearish, above neutral for neither.
	Code int
	ID   string // of the script, without "pattern_"
	is   func(x *[5]candle) bool
}

const neutral = 100

// Patterns are all there are; the place of each is its bit in Figures.Candles.
var Patterns = []Pattern{
	{1, "abandoned_baby_bull", func(x *[5]candle) bool {
		return x[2].falling && x[2].black && x[2].long && x[1].doji && x[1].h < x[2].l-x[0].eps && x[0].white && x[0].l > x[1].h+x[0].eps
	}},
	{-1, "abandoned_baby_bear", func(x *[5]candle) bool {
		return x[2].rising && x[2].white && x[2].long && x[1].doji && x[1].l > x[2].h+x[0].eps && x[0].black && x[0].h < x[1].l-x[0].eps
	}},
	{-2, "dark_cloud_cover", func(x *[5]candle) bool {
		return x[1].rising && x[1].white && x[1].long && x[0].black && x[0].o >= x[1].c-x[0].eps && x[0].c < x[1].mid-x[0].eps && x[0].c > x[1].o+x[0].eps
	}},
	{neutral + 1, "doji", func(x *[5]candle) bool { return x[0].doji && !x[0].noUpper && !x[0].noLower }},
	{2, "doji_star_bull", func(x *[5]candle) bool {
		return x[1].falling && x[1].black && x[1].long && x[0].doji && x[0].top < x[1].foot-x[0].eps
	}},
	{-3, "doji_star_bear", func(x *[5]candle) bool {
		return x[1].rising && x[1].white && x[1].long && x[0].doji && x[0].foot > x[1].top+x[0].eps
	}},
	{-4, "downside_tasuki_gap", func(x *[5]candle) bool {
		e := x[0].eps
		return x[2].falling && x[2].black && x[2].long && x[1].black && x[1].top < x[2].foot-e && x[0].white &&
			x[0].o < x[1].o-e && x[0].o > x[1].c+e && x[0].c > x[1].o+e && x[0].c < x[2].c-e
	}},
	{3, "upside_tasuki_gap", func(x *[5]candle) bool {
		e := x[0].eps
		return x[2].rising && x[2].white && x[2].long && x[1].white && x[1].foot > x[2].top+e && x[0].black &&
			x[0].o > x[1].o+e && x[0].o < x[1].c-e && x[0].c < x[1].o-e && x[0].c > x[2].c+e
	}},
	{4, "dragonfly_doji", func(x *[5]candle) bool { return x[0].doji && x[0].noUpper && !x[0].noLower }},
	{-5, "gravestone_doji", func(x *[5]candle) bool { return x[0].doji && x[0].noLower && !x[0].noUpper }},
	{5, "engulfing_bull", func(x *[5]candle) bool {
		e := x[0].eps
		return x[1].falling && x[1].black && x[0].white && x[0].long && x[0].o <= x[1].c+e && x[0].c >= x[1].o-e && x[0].body > x[1].body+e
	}},
	{-6, "engulfing_bear", func(x *[5]candle) bool {
		e := x[0].eps
		return x[1].rising && x[1].white && x[0].black && x[0].long && x[0].o >= x[1].c-e && x[0].c <= x[1].o+e && x[0].body > x[1].body+e
	}},
	{-7, "evening_doji_star", func(x *[5]candle) bool { return eveningStar(x) && x[1].doji }},
	{-8, "evening_star", func(x *[5]candle) bool { return eveningStar(x) && x[1].small && !x[1].doji }},
	{6, "morning_doji_star", func(x *[5]candle) bool { return morningStar(x) && x[1].doji }},
	{7, "morning_star", func(x *[5]candle) bool { return morningStar(x) && x[1].small && !x[1].doji }},
	{-9, "falling_three_methods", func(x *[5]candle) bool {
		rest := func(c *candle) bool { return c.white && c.small }
		return x[4].falling && x[4].black && x[4].long && rest(&x[3]) && rest(&x[2]) && rest(&x[1]) && inside(x) &&
			x[0].black && x[0].long && x[0].c < x[4].c-x[0].eps
	}},
	{8, "rising_three_methods", func(x *[5]candle) bool {
		rest := func(c *candle) bool { return c.black && c.small }
		return x[4].rising && x[4].white && x[4].long && rest(&x[3]) && rest(&x[2]) && rest(&x[1]) && inside(x) &&
			x[0].white && x[0].long && x[0].c > x[4].c+x[0].eps
	}},
	{-10, "falling_window", func(x *[5]candle) bool { return x[1].falling && x[0].h < x[1].l-x[0].eps }},
	{9, "rising_window", func(x *[5]candle) bool { return x[1].rising && x[0].l > x[1].h+x[0].eps }},
	{10, "hammer", func(x *[5]candle) bool { return x[0].falling && hanging(&x[0]) }},
	{-11, "hanging_man", func(x *[5]candle) bool { return x[0].rising && hanging(&x[0]) }},
	{11, "inverted_hammer", func(x *[5]candle) bool { return x[0].falling && shooting(&x[0]) }},
	{-12, "shooting_star", func(x *[5]candle) bool { return x[0].rising && shooting(&x[0]) }},
	{12, "harami_bull", func(x *[5]candle) bool {
		return x[1].falling && x[1].black && x[1].long && x[0].white && x[0].small && !x[0].doji && within(x)
	}},
	{-13, "harami_bear", func(x *[5]candle) bool {
		return x[1].rising && x[1].white && x[1].long && x[0].black && x[0].small && !x[0].doji && within(x)
	}},
	{13, "harami_cross_bull", func(x *[5]candle) bool {
		return x[1].falling && x[1].black && x[1].long && x[0].doji && within(x)
	}},
	{-14, "harami_cross_bear", func(x *[5]candle) bool {
		return x[1].rising && x[1].white && x[1].long && x[0].doji && within(x)
	}},
	{14, "kicking_bull", func(x *[5]candle) bool {
		return x[1].black && x[1].full && x[0].white && x[0].full && x[0].l > x[1].h+x[0].eps
	}},
	{-15, "kicking_bear", func(x *[5]candle) bool {
		return x[1].white && x[1].full && x[0].black && x[0].full && x[0].h < x[1].l-x[0].eps
	}},
	{15, "long_lower_shadow", func(x *[5]candle) bool { return x[0].span > 0 && x[0].lower >= x[0].span*0.75-x[0].eps }},
	{-16, "long_upper_shadow", func(x *[5]candle) bool { return x[0].span > 0 && x[0].upper >= x[0].span*0.75-x[0].eps }},
	{16, "marubozu_white", func(x *[5]candle) bool { return x[0].white && x[0].full }},
	{-17, "marubozu_black", func(x *[5]candle) bool { return x[0].black && x[0].full }},
	{-18, "on_neck", func(x *[5]candle) bool {
		return x[1].falling && x[1].black && x[1].long && x[0].white && x[0].small && x[0].o < x[1].l-x[0].eps && same(&x[0], x[0].c, x[1].l)
	}},
	{17, "piercing", func(x *[5]candle) bool {
		e := x[0].eps
		return x[1].falling && x[1].black && x[1].long && x[0].white && x[0].o <= x[1].c+e && x[0].c > x[1].mid+e && x[0].c < x[1].o-e
	}},
	{neutral + 2, "spinning_top_black", func(x *[5]candle) bool { return x[0].black && spinning(&x[0]) }},
	{neutral + 3, "spinning_top_white", func(x *[5]candle) bool { return x[0].white && spinning(&x[0]) }},
	{-19, "three_black_crows", func(x *[5]candle) bool {
		e := x[0].eps
		crow := func(c *candle) bool { return c.black && c.long && c.lower <= c.span*0.2+e }
		return x[2].rising && crow(&x[2]) && crow(&x[1]) && crow(&x[0]) && x[1].c < x[2].c-e && x[0].c < x[1].c-e &&
			x[1].o <= x[2].o+e && x[1].o >= x[2].c-e && x[0].o <= x[1].o+e && x[0].o >= x[1].c-e
	}},
	{18, "three_white_soldiers", func(x *[5]candle) bool {
		e := x[0].eps
		soldier := func(c *candle) bool { return c.white && c.long && c.upper <= c.span*0.2+e }
		return x[2].falling && soldier(&x[2]) && soldier(&x[1]) && soldier(&x[0]) && x[1].c > x[2].c+e && x[0].c > x[1].c+e &&
			x[1].o >= x[2].o-e && x[1].o <= x[2].c+e && x[0].o >= x[1].o-e && x[0].o <= x[1].c+e
	}},
	{19, "tri_star_bull", func(x *[5]candle) bool {
		return x[2].falling && x[2].doji && x[1].doji && x[0].doji && x[1].top < x[2].foot-x[0].eps && x[1].top < x[0].foot-x[0].eps
	}},
	{-20, "tri_star_bear", func(x *[5]candle) bool {
		return x[2].rising && x[2].doji && x[1].doji && x[0].doji && x[1].foot > x[2].top+x[0].eps && x[1].foot > x[0].top+x[0].eps
	}},
	{20, "tweezer_bottom", func(x *[5]candle) bool {
		return x[1].falling && x[1].black && x[1].long && x[0].white && same(&x[0], x[0].l, x[1].l)
	}},
	{-21, "tweezer_top", func(x *[5]candle) bool {
		return x[1].rising && x[1].white && x[1].long && x[0].black && same(&x[0], x[0].h, x[1].h)
	}},
}

func eveningStar(x *[5]candle) bool {
	e := x[0].eps
	return x[2].rising && x[2].white && x[2].long && x[1].foot > x[2].top+e && x[0].black && x[0].long && x[0].c < x[2].mid-e
}

func morningStar(x *[5]candle) bool {
	e := x[0].eps
	return x[2].falling && x[2].black && x[2].long && x[1].top < x[2].foot-e && x[0].white && x[0].long && x[0].c > x[2].mid+e
}

// inside is whether the three bars in the middle stay in the first one's range.
func inside(x *[5]candle) bool {
	return max(x[1].h, x[2].h, x[3].h) < x[4].h-x[0].eps && min(x[1].l, x[2].l, x[3].l) > x[4].l+x[0].eps
}

// within is whether the last body is in the one before.
func within(x *[5]candle) bool {
	return x[0].top <= x[1].top+x[0].eps && x[0].foot >= x[1].foot-x[0].eps
}

func hanging(c *candle) bool {
	return c.small && !c.doji && c.lower >= 2*c.body-c.eps && c.upper <= c.span*0.1+c.eps
}

func shooting(c *candle) bool {
	return c.small && !c.doji && c.upper >= 2*c.body-c.eps && c.lower <= c.span*0.1+c.eps
}

func spinning(c *candle) bool {
	return c.small && !c.doji && c.upper > c.body+c.eps && c.lower > c.body+c.eps
}

// same is whether two prices are one by the size of c's usual bodies.
func same(c *candle, a, b float64) bool { return math.Abs(a-b) <= c.usual*0.05+c.eps }

func candleOf(b provider.Bar, usual, trend float64) candle {
	x := candle{o: b.O, h: b.H, l: b.L, c: b.C, usual: usual, eps: b.C * 1e-9}
	x.body, x.top, x.foot, x.mid = math.Abs(b.C-b.O), max(b.O, b.C), min(b.O, b.C), (b.O+b.C)/2
	x.span, x.upper, x.lower = b.H-b.L, b.H-x.top, x.foot-b.L
	x.white, x.black = b.C > b.O, b.C < b.O
	x.long, x.small = x.body > usual+x.eps, x.body <= usual+x.eps
	x.doji = x.span > 0 && x.body <= x.span*0.05+x.eps
	x.noUpper, x.noLower = x.upper <= x.span*0.05+x.eps, x.lower <= x.span*0.05+x.eps
	x.full = x.long && x.upper <= x.body*0.05+x.eps && x.lower <= x.body*0.05+x.eps
	x.rising, x.falling = b.C > trend+x.eps, b.C < trend-x.eps
	return x
}

// Candles are the patterns that the last of bars ends, as bits by their place
// in Patterns.
func Candles(bars []provider.Bar) uint64 {
	var x [5]candle
	for back := range x {
		i := len(bars) - 1 - back
		if i < 0 { // no bar: nothing it is asked is true
			x[back] = candle{o: nan, h: nan, l: nan, c: nan, body: nan, top: nan, foot: nan, mid: nan, span: nan, upper: nan, lower: nan, usual: nan}
			continue
		}
		usual, trend := nan, nan
		if i >= 10 {
			usual = 0
			for _, b := range bars[i-10 : i] {
				usual += math.Abs(b.C-b.O) / 10
			}
		}
		if i >= 49 {
			trend = 0
			for _, b := range bars[i-49 : i+1] {
				trend += b.C
			}
			trend /= 50
		}
		x[back] = candleOf(bars[i], usual, trend)
	}
	var out uint64
	for i := range Patterns {
		if Patterns[i].is(&x) {
			out |= 1 << i
		}
	}
	return out
}

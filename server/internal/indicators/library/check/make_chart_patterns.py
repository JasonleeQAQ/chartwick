#!/usr/bin/env python3
"""Writes pine/chart_*.pine and pine/chart_patterns_all.pine from one set of parts, so
that the single scripts and the one with all patterns cannot drift apart.

The shapes are those of R. Edwards and J. Magee (Technical Analysis of Stock Trends) and
T. Bulkowski (Encyclopedia of Chart Patterns), put into numbers by us; the numbers are in
FINDERS below. ref_chart_patterns.py checks them with its own code.

Everything is said of swings, highs and lows in turn, each known once as many bars as the
pivot length have passed. A shape is found at that bar, never earlier or later, so nothing
that is drawn goes away because of what comes after, except a shape that ends before it
broke out.
"""
import os

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "pine")
SOURCE = "R. Edwards and J. Magee, Technical Analysis of Stock Trends (1948); T. Bulkowski, Encyclopedia of Chart Patterns (2005)"

INPUTS = """legs = input.int(@LEGS, "Pivot length", minval = 2, maxval = 100, step = 1, tooltip = "A swing is the highest or lowest bar among this many on each side. Longer ones find larger patterns.")
slack = input.float(15, "Allowed difference, % of the height", minval = 1, maxval = 50, step = 1, tooltip = "How far tops or bottoms that should be level may be apart, and how much a line counted as flat may slope.") / 100
early = input.bool(true, "Show before the breakout")
goals = input.bool(true, "Show targets")
shown = input.int(10, "Patterns shown", minval = 1, maxval = 50, step = 1)
bullColor = input.color(#26a69a, "Bullish")
bearColor = input.color(#ef5350, "Bearish")
waitColor = input.color(#2962ff, "Before the breakout")"""

SWINGS = """// Swings: highs and lows in turn. One the same way as the last takes its place when it goes further.
var array<int> swX = array.new<int>()
var array<float> swY = array.new<float>()
var array<int> swD = array.new<int>()
int moved = na // the bar of a swing that lost its place now
addSwing(float y, int d) =>
    n = array.size(swX)
    int lost = na
    if n > 0 and array.get(swD, math.max(n - 1, 0)) == d
        if (y - array.last(swY)) * d > 0
            lost := array.last(swX)
            array.set(swX, n - 1, bar_index - legs)
            array.set(swY, n - 1, y)
        else
            lost := -1
    else
        array.push(swX, bar_index - legs)
        array.push(swY, y)
        array.push(swD, d)
        if n > 30
            array.shift(swX)
            array.shift(swY)
            array.shift(swD)
    lost
swingHigh = ta.pivothigh(high, legs, legs)
swingLow = ta.pivotlow(low, legs, legs)
bool turned = false
if not na(swingHigh)
    lost = addSwing(swingHigh, 1)
    turned := na(lost) or lost >= 0
    moved := lost
if not na(swingLow)
    lost = addSwing(swingLow, -1)
    turned := turned or na(lost) or lost >= 0
    moved := na(lost) or lost < 0 ? moved : lost
yAt(int k) => array.get(swY, array.size(swY) - 1 - k) // k = 0 is the last swing
xAt(int k) => array.get(swX, array.size(swX) - 1 - k)
ends(int n, int d) => array.size(swX) >= n and array.last(swD) == d"""

SHAPE = """type Shape
    int kind
    int way // 1 breaks out upwards, -1 downwards, 0 either way
    array<int> xs
    array<float> ys
    float upper // the line to break upwards, at the last swing; na for none
    float upperStep // what it gains with each bar
    int upperFrom // and the bar where it begins
    float lower
    float lowerStep
    int lowerFrom
    float size // from the breakout to the target
    float stop // beyond it the shape has failed
    int state = 0 // 0 waits for the breakout, 1 broke out, 2 reached the target, 3 failed, 4 ended before it broke out
    int dir = 0
    int at = 0 // the bar of the breakout
    float target = na
    bool drawn = false
    array<line> lines
    line goal
    label tag
var array<Shape> shapes = array.new<Shape>()
var array<Shape> live = array.new<Shape>() // those of them in state 0 or 1
lastX(int n) => array.copy(array.slice(swX, array.size(swX) - n, array.size(swX)))
lastY(int n) => array.copy(array.slice(swY, array.size(swY) - n, array.size(swY)))
// The finders look at tops with s = 1 and at bottoms, turned over, with s = -1. The break is on the other side.
under(int kind, int s, array<int> xs, array<float> ys, float level, float step, float size, float stop) =>
    from_ = array.get(xs, 1)
    if s > 0
        Shape.new(kind, -1, xs, ys, na, 0.0, from_, level, step, from_, size, stop, lines = array.new<line>())
    else
        Shape.new(kind, 1, xs, ys, s * level, s * step, from_, na, 0.0, from_, size, s * stop, lines = array.new<line>())"""

FINDERS = {
    "double": """// Two tops at one height after a rise from below the low between them.
findDouble(int kind, int s) =>
    Shape found = na
    if ends(4, s)
        a = s * yAt(3), b = s * yAt(2), c = s * yAt(1), d = s * yAt(0)
        height = math.min(b, d) - c
        if height > 0 and math.abs(b - d) <= slack * height and a < c
            found := under(kind, s, lastX(4), lastY(4), c, 0.0, math.max(b, d) - c, math.max(b, d))
    found""",
    "triple": """// Three tops at one height, and the two lows between them at one height too.
findTriple(int kind, int s) =>
    Shape found = na
    if ends(6, s)
        a = s * yAt(5), b = s * yAt(4), c = s * yAt(3), d = s * yAt(2), e = s * yAt(1), f = s * yAt(0)
        most = math.max(b, d, f), least = math.min(b, d, f), base = math.min(c, e)
        height = least - math.max(c, e)
        if height > 0 and most - least <= slack * height and math.abs(c - e) <= 2 * slack * height and a < base
            found := under(kind, s, lastX(6), lastY(6), base, 0.0, most - base, most)
    found""",
    "head": """// A top between two lower ones of like height; the neckline through the lows may slope.
findHead(int kind, int s) =>
    Shape found = na
    if ends(6, s)
        a = s * yAt(5), b = s * yAt(4), c = s * yAt(3), d = s * yAt(2), e = s * yAt(1), f = s * yAt(0)
        step = (e - c) / (xAt(1) - xAt(3))
        height = d - (e + step * (xAt(2) - xAt(1))), left = b - (e + step * (xAt(4) - xAt(1)))
        neck = e + step * (xAt(0) - xAt(1)), right = f - neck
        if height > 0 and math.min(left, right) >= 0.25 * height and math.max(left, right) <= 0.8 * height and math.abs(left - right) <= 2 * slack * height and math.abs(c - e) <= 2 * slack * height and a < math.min(c, e)
            found := under(kind, s, lastX(6), lastY(6), neck, step, height, f)
    found""",
    "cup": """// Two rims of like height with a round bottom between them, then a handle in the upper half. Round: the closes lie deeper than those of a V. The widest that fits is taken.
findCup(int kind, int s) =>
    Shape found = na
    if ends(5, -s)
        d = s * yAt(1), e = s * yAt(0), n = array.size(swX)
        c = s * yAt(2), low_ = 2, hidden = -1e300 // the bottom so far, and the highest top before the right rim
        k = 3
        while k < n - 1
            b = s * yAt(k), a = s * yAt(k + 1)
            rim = math.min(b, d), depth = rim - c, wide = xAt(1) - xAt(k)
            if depth > 0 and math.abs(b - d) <= 2 * slack * depth and hidden <= rim and b - a >= 0.5 * depth and d - e <= 0.5 * depth and xAt(0) - xAt(1) <= 0.5 * wide and math.min(xAt(low_) - xAt(k), xAt(1) - xAt(low_)) >= 0.2 * wide
                sum = 0.0
                for x = xAt(k) to xAt(1)
                    sum += rim - s * close[bar_index - x]
                if sum / (wide + 1) >= 0.55 * depth
                    found := under(kind, -s, array.from(xAt(k + 1), xAt(k), xAt(low_), xAt(1), xAt(0)), array.from(s * a, s * b, s * c, s * d, s * e), -d, 0.0, depth, -e)
            hidden := math.max(hidden, b)
            if a < c
                c := a, low_ := k + 1
            k += 2
    found""",
    "flag": """// A steep pole, then two swings between lines that run side by side (a flag) or meet (a pennant), against the pole or level, in its upper half.
findFlag(int flag, int pennant, int s) =>
    Shape found = na
    if ends(5, -s)
        a = s * yAt(4), b = s * yAt(3), c = s * yAt(2), d = s * yAt(1), e = s * yAt(0)
        pole = b - a, time = xAt(0) - xAt(3)
        up = (d - b) / (xAt(1) - xAt(3)), down = (e - c) / (xAt(0) - xAt(2))
        first = b - (c + down * (xAt(3) - xAt(2))), edge = d + up * (xAt(0) - xAt(1)), last = edge - e
        wide = math.max(first, last), floor = math.min(c, e)
        if first > 0 and last > 0 and b - floor <= 0.5 * pole and d <= b and time <= 3 * (xAt(3) - xAt(4))
            upper = up * time / wide, lower = down * time / wide
            kind = pennant > 0 and last <= 0.6 * first and lower > 0 ? pennant : flag > 0 and math.abs(upper - lower) <= 2 * slack ? flag : 0
            if kind > 0
                if s > 0
                    found := Shape.new(kind, 1, lastX(5), lastY(5), edge, up, xAt(3), e, down, xAt(2), pole, floor, lines = array.new<line>())
                else
                    found := Shape.new(kind, -1, lastX(5), lastY(5), -e, -down, xAt(2), -edge, -up, xAt(3), pole, -floor, lines = array.new<line>())
    found""",
    "lines": """// Five swings between two lines: a rectangle, a triangle or a wedge by how the lines slope over the height.
findLines(bool rectangles, bool rises, bool falls, bool meets, bool upWedges, bool downWedges) =>
    Shape found = na
    if array.size(swX) >= 5
        d = array.last(swD), time = xAt(0) - xAt(3) // since both lines have been touched
        near = (yAt(0) - yAt(4)) / (xAt(0) - xAt(4)), far = (yAt(1) - yAt(3)) / (xAt(1) - xAt(3)) // through the three on the side of the last, and the other two
        nearEnd = yAt(0), farEnd = yAt(1) + far * (xAt(0) - xAt(1))
        first = (nearEnd - near * time - yAt(3)) * d, last = (nearEnd - farEnd) * d
        wide = math.max(first, last)
        now = last + (near - far) * d * (bar_index - xAt(0))
        if first > 0 and last > 0 and now > 0 and math.abs(yAt(2) - (yAt(4) + near * (xAt(2) - xAt(4)))) <= slack * wide
            upStep = d > 0 ? near : far, lowStep = d > 0 ? far : near
            u = upStep * time / wide, l = lowStep * time / wide
            flatUp = math.abs(u) <= slack, flatLow = math.abs(l) <= slack
            closing = last <= 0.6 * first
            kind = flatUp and flatLow ? (rectangles ? 1 : 0) : flatUp and l > 0 ? (rises ? 2 : 0) : flatLow and u < 0 ? (falls ? 3 : 0) : not flatUp and not flatLow ? (u < 0 and l > 0 ? (meets ? 4 : 0) : closing and u > 0 and l > 0 ? (upWedges ? 5 : 0) : closing and u < 0 and l < 0 ? (downWedges ? 6 : 0) : 0) : 0
            if kind > 0
                way = kind == 5 ? -1 : kind == 6 ? 1 : 0
                stop = kind == 5 ? math.max(yAt(0), yAt(1), yAt(2), yAt(3), yAt(4)) : kind == 6 ? math.min(yAt(0), yAt(1), yAt(2), yAt(3), yAt(4)) : na
                found := Shape.new(10 + kind, way, lastX(5), lastY(5), d > 0 ? nearEnd : farEnd, upStep, d > 0 ? xAt(4) : xAt(3), d > 0 ? farEnd : nearEnd, lowStep, d > 0 ? xAt(3) : xAt(4), wide, stop, lines = array.new<line>())
    found""",
}

DRAW = """nameOf(int kind) =>
    switch kind
@NAMES
        => ""
erase(Shape s) =>
    for l in s.lines
        line.delete(l)
    array.clear(s.lines)
    line.delete(s.goal)
    label.delete(s.tag)
    s.drawn := false
colorOf(Shape s) => s.dir > 0 ? bullColor : s.dir < 0 ? bearColor : waitColor
side(Shape s, float level, float step, int from_, color c) =>
    last = array.last(s.xs)
    array.push(s.lines, line.new(from_, level + step * (from_ - last), bar_index, level + step * (bar_index - last), color = c, style = s.kind >= 7 and s.kind <= 16 ? line.style_solid : line.style_dashed, width = 2))
leg(Shape s, int x1, float y1, int x2, float y2, color c) => array.push(s.lines, line.new(x1, y1, x2, y2, color = c, width = 2))
// Half a cup: from its bottom to one rim, a quarter of an ellipse in five pieces.
quarter(Shape s, int x0, float y0, int x1, float y1, color c) =>
    x = x0, y = y0
    for i = 1 to 5
        t = i == 5 ? 1.0 : math.sin(math.pi * i / 10)
        toX = math.round(x0 + (x1 - x0) * t)
        toY = y0 + (y1 - y0) * (1 - math.sqrt(1 - t * t))
        leg(s, x, y, toX, toY, c)
        x := toX, y := toY
draw(Shape s) =>
    c = colorOf(s)
    n = array.size(s.xs)
    if not na(s.upper)
        side(s, s.upper, s.upperStep, s.upperFrom, c)
    if not na(s.lower)
        side(s, s.lower, s.lowerStep, s.lowerFrom, c)
    if s.kind <= 10 or s.kind >= 17
        for i = 1 to s.kind >= 7 and s.kind <= 10 ? 1 : n - 1 // of a flag only its pole
            if s.kind >= 17 and (i == 2 or i == 3)
                rim = i == 2 ? 1 : 3
                quarter(s, array.get(s.xs, 2), array.get(s.ys, 2), array.get(s.xs, rim), array.get(s.ys, rim), c)
            else
                leg(s, array.get(s.xs, i - 1), array.get(s.ys, i - 1), array.get(s.xs, i), array.get(s.ys, i), c)
    top = s.way <= 0
    y = top ? array.max(s.ys) : array.min(s.ys)
    x = array.get(s.xs, array.indexof(s.ys, y))
    s.tag := label.new(x, y, nameOf(s.kind), style = top ? label.style_label_down : label.style_label_up, color = color.new(c, 15), textcolor = color.white, size = size.small)
    s.drawn := true
    count = 0
    for i = array.size(shapes) - 1 to 0
        o = array.get(shapes, i)
        if o.drawn
            count += 1
            if count > shown
                erase(o)
caption(Shape s) =>
    c = colorOf(s)
    for l in s.lines
        line.set_color(l, c)
    label.set_color(s.tag, color.new(c, 15))
    label.set_text(s.tag, nameOf(s.kind) + (s.state == 3 ? "\\nFailed" : na(s.target) ? "" : (s.state == 1 ? "\\nTarget " : "\\nTarget reached ") + str.tostring(s.target, format.mintick)))"""

STEP = """int found = 0
int brokeUp = 0
int brokeDown = 0
int reached = 0
int failed = 0
if turned
    // A shape that has not broken out ends with the swing it was made of.
    array<int> gone = array.new<int>()
    if array.size(shapes) > 0
        for i = array.size(shapes) - 1 to 0
            o = array.get(shapes, i)
            if o.state == 0 and not na(moved) and array.last(o.xs) == moved
                array.push(gone, o.kind)
                erase(o)
                o.state := 4
            if o.state == 4 or o.state > 1 and not o.drawn and array.last(o.xs) < array.first(swX)
                array.remove(shapes, i)
@FIND
    if not na(next)
        used = false
        if array.size(shapes) > 0
            for i = array.size(shapes) - 1 to 0
                o = array.get(shapes, i)
                same = 0
                for x in o.xs
                    same += array.includes(next.xs, x) ? 1 : 0
                if same >= 3 and o.state == 0 // the new one goes on from it
                    array.push(gone, o.kind)
                    erase(o)
                    o.state := 4
                    array.remove(shapes, i)
                else if same >= 3 // most of it has had its breakout
                    used := true
        if not used
            array.push(shapes, next)
            array.push(live, next)
            found := array.includes(gone, next.kind) ? 0 : next.kind
            if early
                draw(next)
if array.size(live) > 0
    for i = array.size(live) - 1 to 0
        s = array.get(live, i)
        if s.state == 0
            last = array.last(s.xs)
            up = s.upper + s.upperStep * (bar_index - last)
            low_ = s.lower + s.lowerStep * (bar_index - last)
            if s.way >= 0 and close > up or s.way <= 0 and close < low_
                s.dir := s.way >= 0 and close > up ? 1 : -1
                s.state := 1
                s.at := bar_index
                s.target := (s.dir > 0 ? up : low_) + s.dir * s.size
                if close > 0 and s.target <= 0
                    s.target := na // no price falls that far
                if na(s.stop)
                    s.stop := s.dir > 0 ? low_ : up
                if s.dir > 0
                    brokeUp := s.kind
                else
                    brokeDown := s.kind
                if not s.drawn and not early
                    draw(s)
                if s.drawn
                    if goals and not na(s.target)
                        s.goal := line.new(bar_index, s.target, bar_index + 1, s.target, color = colorOf(s), style = line.style_dotted, width = 2)
                    caption(s)
                alert(nameOf(s.kind) + (s.dir > 0 ? ": breakout upwards, target " : ": breakout downwards, target ") + (na(s.target) ? "none" : str.tostring(s.target, format.mintick)), alert.freq_once_per_bar_close)
            else if s.way < 0 and close > s.stop or s.way > 0 and close < s.stop or bar_index - last > last - array.first(s.xs) or up <= low_
                erase(s)
                s.state := 4
                array.remove(live, i)
                continue
            if s.drawn
                if not na(s.upper)
                    line.set_xy2(array.first(s.lines), bar_index, up)
                if not na(s.lower)
                    line.set_xy2(array.get(s.lines, na(s.upper) ? 0 : 1), bar_index, low_)
        else if s.state == 1 and bar_index > s.at
            if s.dir > 0 ? high >= s.target : low <= s.target
                s.state := 2
                reached := s.kind
            else if s.dir > 0 ? close < s.stop : close > s.stop
                s.state := 3
                failed := s.kind
            if s.drawn
                line.set_x2(s.goal, bar_index)
                if s.state > 1
                    caption(s)
        if s.state > 1
            array.remove(live, i)"""

# kind: English | Chinese | the other names
KINDS = {
    1: ("Double Top", "双顶"), 2: ("Double Bottom", "双底"), 3: ("Triple Top", "三重顶"), 4: ("Triple Bottom", "三重底"),
    5: ("Head and Shoulders", "头肩顶"), 6: ("Inverse Head and Shoulders", "头肩底"),
    7: ("Bullish Flag", "看涨旗形"), 8: ("Bearish Flag", "看跌旗形"), 9: ("Bullish Pennant", "看涨三角旗"), 10: ("Bearish Pennant", "看跌三角旗"),
    11: ("Rectangle", "矩形"), 12: ("Ascending Triangle", "上升三角形"), 13: ("Descending Triangle", "下降三角形"), 14: ("Symmetrical Triangle", "对称三角形"),
    15: ("Rising Wedge", "上升楔形"), 16: ("Falling Wedge", "下降楔形"), 17: ("Cup and Handle", "杯柄形态"), 18: ("Inverted Cup and Handle", "倒杯柄形态"),
}

# id | name | Chinese | kinds | parts | pivot length | finder | formula | English sentence | Chinese sentence
SCRIPTS = [
    ("double_top", 1, "double", 5, "findDouble(1, 1)", "two highs within the allowed difference; breakout below the low between them, target as far below it as the highs are above",
     "Two tops at about one height after a rise, with the level that confirms them and the target.", "上涨后两个高度相近的顶部，标出确认的颈线与目标价。"),
    ("double_bottom", 2, "double", 5, "findDouble(2, -1)", "two lows within the allowed difference; breakout above the high between them, target as far above it as the lows are below",
     "Two bottoms at about one depth after a fall, with the level that confirms them and the target.", "下跌后两个深度相近的底部，标出确认的颈线与目标价。"),
    ("triple_top", 3, "triple", 5, "findTriple(3, 1)", "three highs within the allowed difference, two lows within twice of it; breakout below the lower low, target one height below it",
     "Three tops at about one height after a rise, with the level that confirms them and the target.", "上涨后三个高度相近的顶部，标出确认的颈线与目标价。"),
    ("triple_bottom", 4, "triple", 5, "findTriple(4, -1)", "three lows within the allowed difference, two highs within twice of it; breakout above the higher high, target one height above it",
     "Three bottoms at about one depth after a fall, with the level that confirms them and the target.", "下跌后三个深度相近的底部，标出确认的颈线与目标价。"),
    ("head_shoulders", 5, "head", 5, "findHead(5, 1)", "a high between two of 25 to 80 % of its height over the line through the two lows; breakout below that line, target the head's height below it",
     "A high between two lower ones after a rise, with the neckline and the target.", "上涨后中间高、两侧低的三个顶部，标出颈线与目标价。"),
    ("inverse_head_shoulders", 6, "head", 5, "findHead(6, -1)", "a low between two of 25 to 80 % of its depth under the line through the two highs; breakout above that line, target the head's depth above it",
     "A low between two higher ones after a fall, with the neckline and the target.", "下跌后中间低、两侧高的三个底部，标出颈线与目标价。"),
    ("bull_flag", 7, "flag", 3, "findFlag(7, 0, 1)", "after a rise two lines side by side, level or falling, in its upper half; breakout above, target the length of the rise",
     "A short channel against a steep rise, with its breakout and the target.", "急涨之后逆势的小通道，标出突破与目标价。"),
    ("bear_flag", 8, "flag", 3, "findFlag(8, 0, -1)", "after a fall two lines side by side, level or rising, in its lower half; breakout below, target the length of the fall",
     "A short channel against a steep fall, with its breakout and the target.", "急跌之后逆势的小通道，标出突破与目标价。"),
    ("bull_pennant", 9, "flag", 3, "findFlag(0, 9, 1)", "after a rise two lines that meet, in its upper half; breakout above, target the length of the rise",
     "A small triangle after a steep rise, with its breakout and the target.", "急涨之后的小三角形整理，标出突破与目标价。"),
    ("bear_pennant", 10, "flag", 3, "findFlag(0, 10, -1)", "after a fall two lines that meet, in its lower half; breakout below, target the length of the fall",
     "A small triangle after a steep fall, with its breakout and the target.", "急跌之后的小三角形整理，标出突破与目标价。"),
    ("rectangle", 11, "lines", 5, "findLines(true, false, false, false, false, false)", "five swings between two level lines; breakout beyond either, target one height further",
     "A range between two level lines, with its breakout either way and the target.", "上下两条水平线之间的区间，标出向上或向下的突破与目标价。"),
    ("rising_wedge", 15, "lines", 5, "findLines(false, false, false, false, true, false)", "five swings between two rising lines that come together; breakout below, target the widest height",
     "Two rising lines that come together, with the breakout downwards and the target.", "两条向上并逐渐收拢的线，标出向下突破与目标价。"),
    ("falling_wedge", 16, "lines", 5, "findLines(false, false, false, false, false, true)", "five swings between two falling lines that come together; breakout above, target the widest height",
     "Two falling lines that come together, with the breakout upwards and the target.", "两条向下并逐渐收拢的线，标出向上突破与目标价。"),
    ("cup_handle", 17, "cup", 5, "findCup(17, 1)", "two highs of like height with a round low and only lower highs between them, then a dip of at most half the depth; breakout above the right one, target the depth",
     "A round low between two rims and a small dip after it, with the breakout and the target.", "两侧杯沿之间的圆弧底加上短暂回落的柄，标出突破与目标价。"),
    ("inverse_cup_handle", 18, "cup", 5, "findCup(18, -1)", "two lows of like depth with a round high and only higher lows between them, then a rise of at most half the height; breakout below the right one, target the height",
     "A round high between two rims and a small rise after it, with the breakout and the target.", "两侧杯沿之间的圆弧顶加上短暂反弹的柄，标出跌破与目标价。"),
]
RULES = "; swings by the pivot length"


def header(ident, en, zh, short, aliases, den, dzh, formula):
    return "\n".join(("//@id " + ident, "//@name.en " + en, "//@name.zh " + zh, "//@short " + short, "//@category patterns", "//@aliases " + aliases,
                      "//@desc.en " + den, "//@desc.zh " + dzh, "//@formula " + formula, "//@source " + SOURCE, "//@version=6")) + "\n"


def script(en, short, kinds, parts, legs, extra, find):
    names = "\n".join('        %d => "%s"' % (k, KINDS[k][0]) for k in kinds)
    head = 'indicator("%s", "%s", overlay = true, max_lines_count = 500, max_labels_count = 500)' % (en, short)
    body = [head, INPUTS.replace("@LEGS", str(legs))] + extra + [SWINGS, SHAPE] + [FINDERS[p] for p in parts] + [DRAW.replace("@NAMES", names), STEP.replace("@FIND", find)]
    ways = {-1: False, 1: False}
    for k in kinds:
        for d in ((-1,) if k in (1, 3, 5, 8, 10, 15, 18) else (1,) if k in (2, 4, 6, 7, 9, 16, 17) else (-1, 1)):
            ways[d] = True
    what = en if len(kinds) == 1 else "Chart pattern"
    body += ['float target = na // of the newest breakout that is still open', 'for s in live', '    target := s.state == 1 ? s.target : target']
    events = [("found", "Pattern found", "found", "found")]
    events += [("brokeUp", "Breakout up", "breakout upwards", "breaking up")] if ways[1] else []
    events += [("brokeDown", "Breakout down", "breakout downwards", "breaking down")] if ways[-1] else []
    events += [("reached", "Target reached", "target reached", "at its target"), ("failed", "Pattern failed", "failed", "failed")]
    # The plots are the number of the pattern, or 1 where there is but one; their names differ from those of the alerts.
    if len(kinds) == 1:
        body += ['plot(%s > 0 ? 1 : 0, "%s", display = display.none)' % (v, p.capitalize()) for v, _, _, p in events]
    else:
        body += ['plot(%s, "Number %s", display = display.none)' % (v, p) for v, _, _, p in events]
    body += ['plot(target, "Target", display = display.data_window)']
    body += ['alertcondition(%s > 0, "%s", "%s: %s")' % (v, t, what, m) for v, t, m, _ in events]
    return "\n".join(body) + "\n"


def single(ident, kind, part, legs, find, formula, den, dzh):
    en, zh = KINDS[kind]
    aliases = "chart pattern %s 图表形态 技术形态 %s" % (en.lower(), zh)
    return header("chart_" + ident, en, zh, en, aliases, den, dzh, formula + RULES) + script(en, en, [kind], [part], legs, [], "    Shape next = " + find)


def triangle():
    extra = ['rises = input.bool(true, "Ascending", group = "Triangles")', 'falls = input.bool(true, "Descending", group = "Triangles")', 'meets = input.bool(true, "Symmetrical", group = "Triangles")']
    return header("chart_triangle", "Triangle", "三角形", "Triangle", "chart pattern triangle ascending descending symmetrical 图表形态 技术形态 三角形 上升三角形 下降三角形 对称三角形",
                  "Five swings between two lines that meet, one of them level or both sloping, with the breakout and the target.", "两条收拢直线之间的五个转折点（上升、下降、对称三角形），标出突破与目标价。",
                  "five swings between two lines that meet; breakout beyond either, target the widest height" + RULES) \
        + script("Triangle", "Triangle", [12, 13, 14], ["lines"], 5, extra, "    Shape next = findLines(false, rises, falls, meets, false, false)")


def together():
    groups = [("Double top and bottom", "double"), ("Triple top and bottom", "triple"), ("Head and shoulders", "head"), ("Cup and handle", "cup"), ("Flags", "flags"), ("Pennants", "pennants"),
              ("Rectangle", "rectangles"), ("Triangles", "triangles"), ("Wedges", "wedges")]
    extra = ['%sOn = input.bool(true, "%s", group = "Patterns")' % (v, t) for t, v in groups]
    # The first that fits is taken: the more swings a shape needs the more it says.
    order = [("tripleOn", "findTriple(3, 1)"), ("tripleOn", "findTriple(4, -1)"), ("headOn", "findHead(5, 1)"), ("headOn", "findHead(6, -1)"), ("cupOn", "findCup(17, 1)"), ("cupOn", "findCup(18, -1)"),
             ("(flagsOn or pennantsOn)", "findFlag(flagsOn ? 7 : 0, pennantsOn ? 9 : 0, 1)"), ("(flagsOn or pennantsOn)", "findFlag(flagsOn ? 8 : 0, pennantsOn ? 10 : 0, -1)"),
             ("(rectanglesOn or trianglesOn or wedgesOn)", "findLines(rectanglesOn, trianglesOn, trianglesOn, trianglesOn, wedgesOn, wedgesOn)"), ("doubleOn", "findDouble(1, 1)"), ("doubleOn", "findDouble(2, -1)")]
    find = ["    Shape next = na"]
    for on, call in order:
        find += ["    if na(next) and " + on, "        next := " + call]
    return header("chart_patterns_all", "All Chart Patterns", "全部图表形态", "Chart Patterns",
                  "chart patterns all recognition double top bottom head and shoulders triangle wedge flag pennant rectangle cup 图表形态 技术形态 自动识别 全部 双顶 双底 头肩 三角形 楔形 旗形 矩形 杯柄",
                  "Finds 18 chart patterns among the swings, says when they break out and draws their targets.", "在转折点中识别 18 种图表形态，提示突破并画出目标价。",
                  "the rules of the single pattern scripts; where several fit, the one of more swings") \
        + script("All Chart Patterns", "Chart Patterns", list(KINDS), list(FINDERS), 5, extra, "\n".join(find))


if __name__ == "__main__":
    texts = {"chart_" + s[0]: single(*s) for s in SCRIPTS}
    texts["chart_triangle"], texts["chart_patterns_all"] = triangle(), together()
    for ident, text in texts.items():
        with open(os.path.join(OUT, ident + ".pine"), "w") as f:
            f.write(text)
    print(len(texts), "scripts")

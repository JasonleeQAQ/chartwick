#!/usr/bin/env python3
"""Writes pine/pattern_*.pine and pine/patterns_all.pine from one table, so that the
single scripts and the one with all patterns cannot drift apart.

The rules are those of S. Nison (Japanese Candlestick Charting Techniques) and
G. L. Morris (Candlestick Charting Explained) put into numbers by us; the numbers
are the lines of COMMON. ref_patterns.py checks them with its own code.
"""
import os
import re

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "pine")
SOURCE = "S. Nison, Japanese Candlestick Charting Techniques (1991); G. L. Morris, Candlestick Charting Explained (2006)"

COMMON = """eps = close * 1e-9 // keeps equal prices equal in spite of rounding
body = math.abs(close - open)
top = math.max(open, close) // upper end of the body
foot = math.min(open, close) // lower end of the body
mid = (open + close) / 2
span = high - low
upper = high - top // upper shadow
lower = foot - low // lower shadow
white = close > open
black = close < open
usual = ta.sma(body, 10)[1] // mean body of the ten bars before
long = body > usual + eps
small = body <= usual + eps
doji = span > 0 and body <= span * 0.05 + eps
noUpper = upper <= span * 0.05 + eps
noLower = lower <= span * 0.05 + eps
fullBody = long and upper <= body * 0.05 + eps and lower <= body * 0.05 + eps
hammerLike = small and not doji and lower >= 2 * body - eps and upper <= span * 0.1 + eps
starLike = small and not doji and upper >= 2 * body - eps and lower <= span * 0.1 + eps"""

TREND = """trendRule = input.string("SMA50", "Trend filter", options = ["SMA50", "SMA50, SMA200", "None"], tooltip = "Reversal patterns count only after the move they turn: close against its 50-bar average, or that and the 50-bar against the 200-bar average, on the pattern's first bar.")
sma50 = ta.sma(close, 50)
sma200 = ta.sma(close, 200)
rising = trendRule == "None" or close > sma50 + eps and (trendRule == "SMA50" or sma50 > sma200 + eps)
falling = trendRule == "None" or close < sma50 - eps and (trendRule == "SMA50" or sma50 < sma200 - eps)"""

# id | letters | English | Chinese | way | bars | trend before | family switch | rule | English sentence | Chinese sentence
TABLE = """
abandoned_baby_bull | AB | Abandoned Baby – Bullish | 看涨弃婴 | 1 | 3 | falling | Abandoned baby | black[2] and long[2] and doji[1] and high[1] < low[2] - eps and white and low > high[1] + eps | A doji cut off by gaps on both sides between a long black and a white candle. | 长阴线与阳线之间，十字星两侧均有跳空。
abandoned_baby_bear | AB | Abandoned Baby – Bearish | 看跌弃婴 | -1 | 3 | rising | Abandoned baby | white[2] and long[2] and doji[1] and low[1] > high[2] + eps and black and high < low[1] - eps | A doji cut off by gaps on both sides between a long white and a black candle. | 长阳线与阴线之间，十字星两侧均有跳空。
dark_cloud_cover | DCC | Dark Cloud Cover – Bearish | 乌云盖顶 | -1 | 2 | rising | Dark cloud cover | white[1] and long[1] and black and open >= close[1] - eps and close < mid[1] - eps and close > open[1] + eps | A black candle that opens at or above the last close and ends in the lower half of a long white one. | 阴线开于前收或更高，收入前一根长阳线实体的下半部。
doji | D | Doji | 十字星 | 0 | 1 | any | Doji | doji and not noUpper and not noLower | Open and close are nearly equal, with a shadow on both sides. | 开收盘几乎相等，上下都有影线。
doji_star_bull | DS | Doji Star – Bullish | 看涨十字星线 | 1 | 2 | falling | Doji star | black[1] and long[1] and doji and top < foot[1] - eps | After a long black candle a doji whose body gaps below. | 长阴线之后，实体向下跳空的十字星。
doji_star_bear | DS | Doji Star – Bearish | 看跌十字星线 | -1 | 2 | rising | Doji star | white[1] and long[1] and doji and foot > top[1] + eps | After a long white candle a doji whose body gaps above. | 长阳线之后，实体向上跳空的十字星。
downside_tasuki_gap | DTG | Downside Tasuki Gap – Bearish | 向下跳空并列阴阳线 | -1 | 3 | falling | Tasuki gap | black[2] and long[2] and black[1] and top[1] < foot[2] - eps and white and open < open[1] - eps and open > close[1] + eps and close > open[1] + eps and close < close[2] - eps | Two black candles with a gap, then a white one that enters the gap without closing it. | 两根跳空阴线后，阳线进入缺口但未回补。
dragonfly_doji | DD | Dragonfly Doji – Bullish | 蜻蜓十字 | 1 | 1 | any | Dragonfly and gravestone doji | doji and noUpper and not noLower | A doji with a lower shadow only. | 只有下影线的十字星。
engulfing_bull | BE | Engulfing – Bullish | 看涨吞没 | 1 | 2 | falling | Engulfing | black[1] and white and long and open <= close[1] + eps and close >= open[1] - eps and body > body[1] + eps | A long white body that covers the black body before it. | 长阳线实体完全覆盖前一根阴线实体。
engulfing_bear | BE | Engulfing – Bearish | 看跌吞没 | -1 | 2 | rising | Engulfing | white[1] and black and long and open >= close[1] - eps and close <= open[1] + eps and body > body[1] + eps | A long black body that covers the white body before it. | 长阴线实体完全覆盖前一根阳线实体。
evening_doji_star | EDS | Evening Doji Star – Bearish | 十字黄昏星 | -1 | 3 | rising | Morning and evening star | white[2] and long[2] and doji[1] and foot[1] > top[2] + eps and black and long and close < mid[2] - eps | A long white candle, a doji above it, and a black candle that ends below the middle of the first. | 长阳线、其上方的十字星，再加一根收于首根中点以下的阴线。
evening_star | ES | Evening Star – Bearish | 黄昏星 | -1 | 3 | rising | Morning and evening star | white[2] and long[2] and small[1] and not doji[1] and foot[1] > top[2] + eps and black and long and close < mid[2] - eps | A long white candle, a small body above it, and a black candle that ends below the middle of the first. | 长阳线、其上方的小实体，再加一根收于首根中点以下的阴线。
falling_three_methods | FTM | Falling Three Methods – Bearish | 下降三法 | -1 | 5 | falling | Three methods | black[4] and long[4] and white[3] and small[3] and white[2] and small[2] and white[1] and small[1] and math.max(high[1], high[2], high[3]) < high[4] - eps and math.min(low[1], low[2], low[3]) > low[4] + eps and black and long and close < close[4] - eps | Three small white candles inside a long black one, then another long black one to a new low close. | 长阴线之后三根小阳线未出其范围，再以长阴线创新低收盘。
falling_window | FW | Falling Window – Bearish | 下降窗口 | -1 | 2 | falling | Window | high < low[1] - eps | A gap down in a falling market. | 下跌途中的向下跳空缺口。
gravestone_doji | GD | Gravestone Doji – Bearish | 墓碑十字 | -1 | 1 | any | Dragonfly and gravestone doji | doji and noLower and not noUpper | A doji with an upper shadow only. | 只有上影线的十字星。
hammer | H | Hammer – Bullish | 锤子线 | 1 | 1 | falling | Hammer and hanging man | hammerLike | After a fall, a small body at the top of a bar with a long lower shadow. | 下跌之后，小实体位于顶部且下影线很长。
hanging_man | HM | Hanging Man – Bearish | 上吊线 | -1 | 1 | rising | Hammer and hanging man | hammerLike | After a rise, a small body at the top of a bar with a long lower shadow. | 上涨之后，小实体位于顶部且下影线很长。
harami_bull | BH | Harami – Bullish | 看涨孕线 | 1 | 2 | falling | Harami | black[1] and long[1] and white and small and not doji and top <= top[1] + eps and foot >= foot[1] - eps | A small white body inside the long black body before it. | 小阳线实体处于前一根长阴线实体之内。
harami_bear | BH | Harami – Bearish | 看跌孕线 | -1 | 2 | rising | Harami | white[1] and long[1] and black and small and not doji and top <= top[1] + eps and foot >= foot[1] - eps | A small black body inside the long white body before it. | 小阴线实体处于前一根长阳线实体之内。
harami_cross_bull | HC | Harami Cross – Bullish | 看涨十字孕线 | 1 | 2 | falling | Harami | black[1] and long[1] and doji and top <= top[1] + eps and foot >= foot[1] - eps | A doji inside the long black body before it. | 十字星处于前一根长阴线实体之内。
harami_cross_bear | HC | Harami Cross – Bearish | 看跌十字孕线 | -1 | 2 | rising | Harami | white[1] and long[1] and doji and top <= top[1] + eps and foot >= foot[1] - eps | A doji inside the long white body before it. | 十字星处于前一根长阳线实体之内。
inverted_hammer | IH | Inverted Hammer – Bullish | 倒锤子线 | 1 | 1 | falling | Inverted hammer and shooting star | starLike | After a fall, a small body at the bottom of a bar with a long upper shadow. | 下跌之后，小实体位于底部且上影线很长。
kicking_bull | K | Kicking – Bullish | 看涨反冲 | 1 | 2 | any | Kicking | black[1] and fullBody[1] and white and fullBody and low > high[1] + eps | A long black candle without shadows, then a gap up to a long white one without shadows. | 光头光脚长阴线后，跳空高开走出光头光脚长阳线。
kicking_bear | K | Kicking – Bearish | 看跌反冲 | -1 | 2 | any | Kicking | white[1] and fullBody[1] and black and fullBody and high < low[1] - eps | A long white candle without shadows, then a gap down to a long black one without shadows. | 光头光脚长阳线后，跳空低开走出光头光脚长阴线。
long_lower_shadow | LLS | Long Lower Shadow – Bullish | 长下影线 | 1 | 1 | any | Long shadows | span > 0 and lower >= span * 0.75 - eps | At least three quarters of the bar is its lower shadow. | 下影线至少占整根 K 线的四分之三。
long_upper_shadow | LUS | Long Upper Shadow – Bearish | 长上影线 | -1 | 1 | any | Long shadows | span > 0 and upper >= span * 0.75 - eps | At least three quarters of the bar is its upper shadow. | 上影线至少占整根 K 线的四分之三。
marubozu_black | MB | Marubozu Black – Bearish | 光头光脚阴线 | -1 | 1 | any | Marubozu | black and fullBody | A long black body with next to no shadows. | 几乎没有影线的长阴线。
marubozu_white | MW | Marubozu White – Bullish | 光头光脚阳线 | 1 | 1 | any | Marubozu | white and fullBody | A long white body with next to no shadows. | 几乎没有影线的长阳线。
morning_doji_star | MDS | Morning Doji Star – Bullish | 十字晨星 | 1 | 3 | falling | Morning and evening star | black[2] and long[2] and doji[1] and top[1] < foot[2] - eps and white and long and close > mid[2] + eps | A long black candle, a doji below it, and a white candle that ends above the middle of the first. | 长阴线、其下方的十字星，再加一根收于首根中点以上的阳线。
morning_star | MS | Morning Star – Bullish | 晨星 | 1 | 3 | falling | Morning and evening star | black[2] and long[2] and small[1] and not doji[1] and top[1] < foot[2] - eps and white and long and close > mid[2] + eps | A long black candle, a small body below it, and a white candle that ends above the middle of the first. | 长阴线、其下方的小实体，再加一根收于首根中点以上的阳线。
on_neck | ON | On Neck – Bearish | 颈上线 | -1 | 2 | falling | On neck | black[1] and long[1] and white and small and open < low[1] - eps and math.abs(close - low[1]) <= usual * 0.05 + eps | After a long black candle a small white one opens lower and ends at the low before it. | 长阴线之后，小阳线低开并收在前低附近。
piercing | P | Piercing – Bullish | 刺透形态 | 1 | 2 | falling | Piercing | black[1] and long[1] and white and open <= close[1] + eps and close > mid[1] + eps and close < open[1] - eps | A white candle that opens at or below the last close and ends in the upper half of a long black one. | 阳线开于前收或更低，收入前一根长阴线实体的上半部。
rising_three_methods | RTM | Rising Three Methods – Bullish | 上升三法 | 1 | 5 | rising | Three methods | white[4] and long[4] and black[3] and small[3] and black[2] and small[2] and black[1] and small[1] and math.max(high[1], high[2], high[3]) < high[4] - eps and math.min(low[1], low[2], low[3]) > low[4] + eps and white and long and close > close[4] + eps | Three small black candles inside a long white one, then another long white one to a new high close. | 长阳线之后三根小阴线未出其范围，再以长阳线创新高收盘。
rising_window | RW | Rising Window – Bullish | 上升窗口 | 1 | 2 | rising | Window | low > high[1] + eps | A gap up in a rising market. | 上涨途中的向上跳空缺口。
shooting_star | SS | Shooting Star – Bearish | 流星线 | -1 | 1 | rising | Inverted hammer and shooting star | starLike | After a rise, a small body at the bottom of a bar with a long upper shadow. | 上涨之后，小实体位于底部且上影线很长。
spinning_top_black | STB | Spinning Top Black | 黑色陀螺线 | 0 | 1 | any | Spinning top | black and small and not doji and upper > body + eps and lower > body + eps | A small black body with longer shadows on both sides. | 小阴线实体，上下影线均长于实体。
spinning_top_white | STW | Spinning Top White | 白色陀螺线 | 0 | 1 | any | Spinning top | white and small and not doji and upper > body + eps and lower > body + eps | A small white body with longer shadows on both sides. | 小阳线实体，上下影线均长于实体。
three_black_crows | 3BC | Three Black Crows – Bearish | 三乌鸦 | -1 | 3 | rising | Three crows and soldiers | black[2] and long[2] and black[1] and long[1] and black and long and close[1] < close[2] - eps and close < close[1] - eps and open[1] <= open[2] + eps and open[1] >= close[2] - eps and open <= open[1] + eps and open >= close[1] - eps and lower[2] <= span[2] * 0.2 + eps and lower[1] <= span[1] * 0.2 + eps and lower <= span * 0.2 + eps | Three long black candles, each opening inside the body before it and ending near its low, ever lower. | 三根长阴线，每根开于前一实体内、收于最低附近并逐级走低。
three_white_soldiers | 3WS | Three White Soldiers – Bullish | 三白兵 | 1 | 3 | falling | Three crows and soldiers | white[2] and long[2] and white[1] and long[1] and white and long and close[1] > close[2] + eps and close > close[1] + eps and open[1] >= open[2] - eps and open[1] <= close[2] + eps and open >= open[1] - eps and open <= close[1] + eps and upper[2] <= span[2] * 0.2 + eps and upper[1] <= span[1] * 0.2 + eps and upper <= span * 0.2 + eps | Three long white candles, each opening inside the body before it and ending near its high, ever higher. | 三根长阳线，每根开于前一实体内、收于最高附近并逐级走高。
tri_star_bull | 3S | Tri-Star – Bullish | 看涨三星 | 1 | 3 | falling | Tri-star | doji[2] and doji[1] and doji and top[1] < foot[2] - eps and top[1] < foot - eps | Three doji in a row, the middle body below the other two. | 连续三根十字星，中间一根实体低于两侧。
tri_star_bear | 3S | Tri-Star – Bearish | 看跌三星 | -1 | 3 | rising | Tri-star | doji[2] and doji[1] and doji and foot[1] > top[2] + eps and foot[1] > top + eps | Three doji in a row, the middle body above the other two. | 连续三根十字星，中间一根实体高于两侧。
tweezer_bottom | TB | Tweezer Bottom – Bullish | 镊子底 | 1 | 2 | falling | Tweezer | black[1] and long[1] and white and math.abs(low - low[1]) <= usual * 0.05 + eps | A long black and a white candle with the same low. | 长阴线与随后的阳线低点相同。
tweezer_top | TT | Tweezer Top – Bearish | 镊子顶 | -1 | 2 | rising | Tweezer | white[1] and long[1] and black and math.abs(high - high[1]) <= usual * 0.05 + eps | A long white and a black candle with the same high. | 长阳线与随后的阴线高点相同。
upside_tasuki_gap | UTG | Upside Tasuki Gap – Bullish | 向上跳空并列阴阳线 | 1 | 3 | rising | Tasuki gap | white[2] and long[2] and white[1] and foot[1] > top[2] + eps and black and open > open[1] + eps and open < close[1] - eps and close < open[1] - eps and close > close[2] + eps | Two white candles with a gap, then a black one that enters the gap without closing it. | 两根跳空阳线后，阴线进入缺口但未回补。
"""
ROWS = [[x.strip() for x in line.split("|")] for line in TABLE.strip().split("\n")]


def rule(r):
    trend, n = r[6], int(r[5])
    if trend == "any":
        return r[8]
    return "%s%s and %s" % (trend, "[%d]" % (n - 1) if n > 1 else "", r[8])


def prelude(code):
    """The lines of COMMON that the code uses, directly or through one another."""
    lines, keep = COMMON.split("\n"), set()
    while True:
        text = code + "\n" + "\n".join(l.split("=", 1)[1].split("//")[0] for l in lines if l in keep)
        more = {l for l in lines if re.search(r"\b%s\b" % l.split(" ")[0], text)}
        if more <= keep:
            return "\n".join(l for l in lines if l in keep)
        keep |= more


def header(ident, en, zh, short, aliases, den, dzh, formula):
    return "\n".join(("//@id " + ident, "//@name.en " + en, "//@name.zh " + zh, "//@short " + short, "//@category patterns",
                      "//@aliases " + aliases, "//@desc.en " + den, "//@desc.zh " + dzh, "//@formula " + formula, "//@source " + SOURCE,
                      "//@version=6")) + "\n"


def single(r):
    ident, letters, en, zh, way, n, trend, _, _, den, dzh = r
    way, n = int(way), int(n)
    color = {1: "#26a69a", -1: "#ef5350", 0: "#787b86"}[way]
    found = "found = " + rule(r)
    code = ['indicator("%s", "%s", overlay = true, max_labels_count = 500)' % (en, en.split(" – ")[0])]
    code += ["@TREND"] if trend != "any" else []
    code += ['labelColor = input.color(%s, "Color")' % color, 'shade = input.bool(true, "Shade the bars of the pattern")', found, "if found"]
    side = "low, " if way >= 0 else "high, "
    code += ['    label.new(bar_index, %s"%s", style = label.style_label_%s, color = labelColor, textcolor = color.white, size = size.small, tooltip = "%s\\n%s")'
             % (side, letters, "up" if way >= 0 else "down", en, den)]
    for k in range(n):
        code.append('bgcolor(shade and found ? color.new(labelColor, 85) : na, offset = %d, title = "Shade%s")' % (-k, " %d" % (k + 1) if n > 1 else ""))
    code += ['plot(found ? 1 : 0, "Found", display = display.none)', 'alertcondition(found, "%s", "Candlestick pattern: %s")' % (en, en)]
    text = "\n".join(code)
    need = prelude(text + (TREND if trend != "any" else ""))
    head, rest = text.split("\n", 1)
    rest = rest.replace("@TREND", TREND.replace("; ", "; "))
    formula = r[8].replace(" + eps", "").replace(" - eps", "")
    formula += {"rising": "; uptrend before", "falling": "; downtrend before", "any": ""}[trend]
    return header("pattern_" + ident, en, zh, en.split(" – ")[0], "candlestick pattern %s K线形态 蜡烛图 %s" % (en.split(" – ")[0].lower(), zh), den, dzh, formula) \
        + head + "\n" + need + "\n" + rest + "\n"


def together():
    families = list(dict.fromkeys(r[7] for r in ROWS))
    name = {f: "on%d" % (k + 1) for k, f in enumerate(families)}
    code = ['indicator("All Candlestick Patterns", "Patterns", overlay = true, max_labels_count = 500)', COMMON, TREND]
    code += ['show%s = input.bool(true, "Show %s patterns")' % (w, w.lower()) for w in ("Bullish", "Bearish", "Neutral")]
    code += ['%s = input.bool(true, "%s", group = "Patterns")' % (name[f], f) for f in families]
    for w, way in (("bull", 1), ("bear", -1), ("flat", 0)):
        code += ["int %sCount = 0" % w, 'string %sText = ""' % w, 'string %sNames = ""' % w]
    for r in ROWS:
        w = {1: "bull", -1: "bear", 0: "flat"}[int(r[4])]
        code += ["if %s and %s" % (name[r[7]], rule(r)), "    %sCount += 1" % w, '    %sText += (%sText == "" ? "" : "\\n") + "%s"' % (w, w, r[1]),
                 '    %sNames += (%sNames == "" ? "" : "\\n") + "%s"' % (w, w, r[2])]
    for w, on, color, at, style in (("bull", "Bullish", "#26a69a", "low", "up"), ("bear", "Bearish", "#ef5350", "high", "down"), ("flat", "Neutral", "#787b86", "high", "down")):
        cond = "show%s and %sCount > 0" % (on, w)
        if w == "flat":
            cond += " and not (showBearish and bearCount > 0)"
        code += ["if " + cond, "    label.new(bar_index, %s, %sText, style = label.style_label_%s, color = color.new(%s, 20), textcolor = color.white, size = size.tiny, tooltip = %sNames)"
                 % (at, w, style, color, w)]
    code += ['plot(%sCount, "%s patterns", display = display.data_window)' % (w, n) for w, n in (("bull", "Bullish"), ("bear", "Bearish"), ("flat", "Neutral"))]
    code += ['alertcondition(bullCount > 0, "Bullish pattern", "A bullish candlestick pattern")', 'alertcondition(bearCount > 0, "Bearish pattern", "A bearish candlestick pattern")']
    return header("patterns_all", "All Candlestick Patterns", "全部 K 线形态", "Patterns", "candlestick patterns all recognition K线形态 蜡烛图 全部形态 识别 吞没 锤子 十字星",
                  "Marks %d candlestick patterns in one go, each with its letters; hover a label for the names." % len(ROWS),
                  "一次标出 %d 种 K 线形态的缩写，悬停标签可看名称。" % len(ROWS),
                  "the rules of the single pattern scripts") + "\n".join(code) + "\n"


if __name__ == "__main__":
    for row in ROWS:
        with open(os.path.join(OUT, "pattern_%s.pine" % row[0]), "w") as f:
            f.write(single(row))
    with open(os.path.join(OUT, "patterns_all.pine"), "w") as f:
        f.write(together())
    print(len(ROWS) + 1, "scripts")

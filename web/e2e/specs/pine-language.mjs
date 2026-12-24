import { openPine, run } from '../checks-panels.mjs';
import { ready, until } from '../lib.mjs';

export const serverArgs = ['-tick', '0'];

const LIBRARY = `//@version=6
library("Times")
export by(float x, float n) => x * n
`;

/** Each line ends in the console, so what the language gave can be read there. */
const LANGUAGE = `//@version=6
indicator("Language", overlay = true, dynamic_requests = true)
import me/Times/1 as t
enum Side
    up = "Going up"
    down
type Pt
    float x
    float y = 4
method len(Pt p) => math.sqrt(p.x * p.x + p.y * p.y)
kind(int x) => "int"
kind(string x) => "string"
both(float a, float b) => [a + b, a * b]
side = input.enum(Side.up, "Side")
varip ticks = 0
ticks += 1
var hits = 0
once bar_index >= 3
    hits += 1
if barstate.islast
    log.info("library {0}", t.by(3, 4))
    log.info("type {0}", Pt.new(3).len())
    log.info("enum " + str.tostring(side))
    log.info("overload " + kind(1) + " " + kind("a"))
    [s, p] = both(2, 3)
    log.info("tuple {0} {1}", s, p)
    m = map.new<string, float>()
    m.put("a", 7)
    log.info("map {0}", m.get("a"))
    q = matrix.new<float>(2, 2, 1)
    log.info("matrix {0}", matrix.sum(q, q).get(1, 1))
    log.info("once {0}", hits)
    int even = 0
    for [i, v] in array.from(1, 2, 3, 4)
        even += v % 2 == 0 ? 1 : 0
    while even < 5
        even += 1
    log.info("loops {0}", even)
    log.info("""lines
one and two""")
    log.info("place " + syminfo.ticker + " " + timeframe.period + " " + str.format_time(timestamp("UTC", 2026, 1, 2), "yyyy-MM-dd", "UTC"))
ha = request.security(ticker.heikinashi(syminfo.tickerid), timeframe.period, close)
week = request.security(syminfo.tickerid, "W", high[1], lookahead = barmerge.lookahead_on)
other = request.security("US:AAPL", timeframe.period, close)
paid = request.dividends(syminfo.tickerid, lookahead = barmerge.lookahead_on)
earned = request.earnings(syminfo.tickerid, lookahead = barmerge.lookahead_on)
split = request.splits(syminfo.tickerid, splits.numerator, lookahead = barmerge.lookahead_on)
if barstate.islast
    log.info("requests {0} {1} {2}", not na(ha) and ha != close, not na(week), not na(other))
    log.info("events {0} {1} {2}", paid, earned > 0, split)
plot(week, "Week", style = plot.style_stepline_diamond, color = color.blue)
plot(ha, "Average bar", color = color.gray)
alertcondition(close > open, "Up bar", "It went up")
if close > open and barstate.isrealtime
    alert("up", alert.freq_once_per_bar)
`;

const DRAWING = `//@version=6
indicator("Drawing")
top = plot(high - low, "Range", style = plot.style_areabr, color = color.new(color.teal, 60))
zero = plot(0, "Zero", color = color.gray)
mid = plot(ta.sma(high - low, 10), "Middle", color = color.orange)
fill(mid, zero, ta.highest(high - low, 50), 0, color.new(color.orange, 40), color.new(color.orange, 100), title = "Gradient")
plotarrow(ta.change(close), "Arrows", colorup = color.lime, colordown = color.red, minheight = 6, maxheight = 24, force_overlay = true)
plotcandle(open - close[1], high - close[1], low - close[1], close - close[1], "Moves", color = close > open ? color.green : color.red, wickcolor = color.gray, force_overlay = false)
plotbar(open + 4, high + 4, low + 4, close + 4, "Above", color = color.purple, force_overlay = true)
hline(1, "One", linestyle = hline.style_dashed)
if barstate.islast
    a = line.new(bar_index - 60, high[60] + 6, bar_index, high + 6, color = color.aqua, extend = extend.right, force_overlay = true)
    b = line.new(bar_index - 60, high[60] + 9, bar_index, high + 9, color = color.aqua, style = line.style_dashed, force_overlay = true)
    linefill.new(a, b, color.new(color.aqua, 80))
    label.new(bar_index - 30, close[30], "circle", style = label.style_circle, color = color.navy, textcolor = color.white, force_overlay = true)
    t = table.new(position.bottom_left, 1, 1, bgcolor = color.maroon, force_overlay = true)
    table.cell(t, 0, 0, "On the bars", text_color = color.white, width = 12, height = 8)
`;

/** Scripts as they were written for versions 4 and 1, and one that imports a public library. */
const VERSION4 = `//@version=4
study("Channel of version 4", overlay=true, resolution="")
length = input(title="Length", type=input.integer, defval=20, minval=1)
src = input(close, title="Source")
top = highest(high, length)[1]
bottom = lowest(low, length)[1]
side = 0
side := src > top ? 1 : src < bottom ? -1 : nz(side[1])
middle = avg(max(top, bottom), min(top, bottom))
upper = plot(top, "Top", color=color.teal, transp=30)
lower = plot(bottom, "Bottom", color=color.red, transp=30)
plot(middle, color=side == 1 ? color.green : color.maroon, style=plot.style_linebr, linewidth=2)
fill(upper, lower, color=side == 1 ? color.green : color.red)
plotshape(side == 1 and side[1] == -1, title="Up", style=shape.labelup, location=location.belowbar, color=color.green, text=tostring("Up"), textcolor=color.white, transp=0)
if change(side) != 0 and barstate.islast[1]
    label.new(bar_index, high, tostring(side), style=label.style_labeldown)
alertcondition(side != side[1], title="Side", message="It has turned")
`;
const VERSION1 = `study("Average of version 1", overlay=true)
n = input(5, minval=1)
day = security(tickerid, "D", close[1])
slow = nz(slow[1], close) + (close - nz(slow[1], close)) / n
better = iff(close > slow, 1, 0)
plot(slow, color=better ? green : red, linewidth=3)
plot(day, color=gray, style=circles, transp=60)
bgcolor(better ? green : na, transp=92)
`;
const IMPORTS = `//@version=5
indicator("With a library")
import TradingView/ta/8
[up, down] = ta.aroon(14)
plot(up, "Up", color.green)
plot(down, "Down", color.red)
plot(ta.uo(7, 14, 28), "UO", color.orange)
plot(ta.rsi(close, 14), "RSI", color.purple)
// On every bar: in the branch below they would know the last bar alone.
same = ta.dema(close, 9) == 2 * ta.ema(close, 9) - ta.ema(ta.ema(close, 9), 9)
if barstate.islast
    log.info("same {0}", same)
`;

/** What the language can do, checked by what scripts say and draw in the page. */
export default async function (t) {
  const page = await t.open();
  await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:TEST'));
  await ready(page);
  await run(page, 'indicator.removeAll');
  await openPine(page);
  await page.waitForSelector('.pine-text .cm-content');
  await page.evaluate(() => window.__chartwick.panels.setSize('bottom', 420));
  const go = async (source, name) => {
    await page.evaluate(([s, n]) => window.__chartwick.pine().reset(s, n), [source, name]);
    await run(page, 'pine.run');
    await page.waitForSelector('.pine-status.ok, .pine-status.error');
    const text = await page.locator('.pine-status-text').textContent();
    t.ok(text.startsWith('On the chart'), `${name}: ${text}`);
  };

  await t.step('language, libraries and requests', async () => {
    const made = await page.evaluate(async (source) => (await fetch('/api/scripts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Times', source }) })).ok, LIBRARY);
    t.ok(made, 'the library is not saved');
    await page.evaluate(() => window.__chartwick.pine().drawer('console'));
    await go(LANGUAGE, 'Language');
    const said = await page.evaluate(() => window.__chartwick.pine().logText());
    const wanted = ['library 12', 'type 5', 'enum Going up', 'overload int string', 'tuple 5 6', 'map 7', 'matrix 2', 'once 1', 'loops 5', 'lines\none and two', 'place TEST 1D 2026-01-02', 'requests true true true', 'events 0.25 true 4'];
    for (const w of wanted) t.ok(said.includes(w), `not in the console: ${w}\n${said}`);
    await t.shot(page, 'language');
  });

  await t.step('drawing: arrows, candles, bars, gradient, linefill, over the bars from a pane', async () => {
    await run(page, 'indicator.removeAll');
    await go(DRAWING, 'Drawing');
    await page.evaluate(() => window.__chartwick.panels.close('bottom'));
    await page.waitForTimeout(500);
    await t.shot(page, 'drawing');
    await run(page, 'app.theme');
    await page.waitForTimeout(300);
    await t.shot(page, 'drawing-light');
    await run(page, 'app.theme');
  });

  await t.step('scripts of older versions as they were pasted, and a public library', async () => {
    await run(page, 'indicator.removeAll');
    await openPine(page);
    await page.evaluate(() => window.__chartwick.pine().drawer('console'));
    for (const [source, name] of [[VERSION4, 'Version 4'], [VERSION1, 'Version 1'], [IMPORTS, 'Library']]) {
      await go(source, name);
      t.ok((await page.locator('.pine-row.warning, .pine-row.error').count()) === 0, `${name} has problems`);
    }
    const said = await page.evaluate(() => window.__chartwick.pine().logText());
    t.ok(said.includes('same true'), `the library's average is another one\n${said}`);
    await page.evaluate(() => window.__chartwick.panels.close('bottom'));
    await page.waitForTimeout(500);
    await t.shot(page, 'old-versions');
  });

  await t.step('what is wrong with a script, in the language of the page', async () => {
    t.expected.push(/422|400/);
    for (const [lang, sma, unknown, index] of [
      ['en-US', "ta.sma's argument length must be a number", 'Chartwick does not know the function ta.nope', 'Array index 7 is out of range (the array has 2 elements)'],
      ['zh-CN', 'ta.sma 的参数 length 要是数值', 'Chartwick 不认识函数 ta.nope', '数组下标 7 超出范围（数组有 2 个元素）'],
    ]) {
      const p = await t.open({ lang });
      await openPine(p);
      await p.waitForSelector('.pine-text .cm-content');
      const put = async (lines) => {
        await p.evaluate((s) => window.__chartwick.pine().reset(s, 'Wrong'), `//@version=6\nindicator("Wrong")\n${lines}\n`);
        await p.evaluate(() => window.__chartwick.pine().drawer('problems'));
        await run(p, 'pine.run');
      };
      const problem = async (kind, text, at) => {
        const row = p.locator(`.pine-row.${kind}`);
        await until(p, ([k, want]) => document.querySelector(`.pine-row.${k} .msg`)?.textContent === want, [kind, text]);
        const where = await row.locator('.where').textContent();
        t.ok(where === at, `${text}: at ${where}, not ${at}`);
      };
      await put('plot(ta.nope(close))');
      await problem('error', unknown, '3:6');
      t.ok((await p.locator('.pine-status-text').textContent()).includes(unknown), 'the status says something else');
      await put('plot(ta.sma(close, color.red))');
      await problem('warning', sma, '3:20');
      await put('a = array.from(1, 2)\nplot(array.get(a, 7))');
      await problem('error', index, '4:6');
      await t.shot(p, `wrong-${lang}`);
      await p.context().close();
    }
  });
}

import { openPine, run } from '../checks-panels.mjs';
import { PHONE, ready, until } from '../lib.mjs';

export const serverArgs = ['-tick', '0'];

/** [what, the text with the cursor at |, keys or =text to type, the text after] */
const TYPED = [
  ['brackets close', 'x = |', ['=(a[1'], 'x = (a[1|])'],
  ['a closing bracket goes over the one that is there', 'x = |', ['=(a[1])'], 'x = (a[1])|'],
  ['behind a text in brackets', 'x = |', ['=f("a")'], 'x = f("a")|'],
  ['Backspace takes both', 'x = |', ['=(', 'Backspace'], 'x = |'],
  ['quotes close', 'x = |', ['="a"', "= + 'b"], "x = \"a\" + 'b|'"],
  ['no brackets before a word', 'x = |close', ['=('], 'x = (|close'],
  ['three quotes', 'x = |', ['="""a'], 'x = """a|"""'],
  ['round what is selected', 'x = |close', ['Control+Shift+ArrowRight', '=('], 'x = (close|)'],
  ['quotes round it', 'x = |close', ['Control+Shift+ArrowRight', '="'], 'x = "close|"'],
  ['not in a comment', '// |', ["=(don't \"x"], "// (don't \"x|"],
  ['no brackets in a text', 'x = "|"', ['=(a'], 'x = "(a|"'],
  ['an apostrophe in a word', 'x = "|"', ["=don't"], 'x = "don\'t|"'],
  ['Enter within an expression', 'x = a and | b // c', ['Enter'], 'x = (a and\n    |b) // c'],
  ['Enter once more', 'x = a and | b or c', ['Enter', 'ArrowRight', 'Enter'], 'x = (a and\n    b\n    |or c)'],
  ['and back', 'x = a and | b', ['Enter', 'Control+z'], 'x = a and | b'],
  ['Enter in the brackets of a call', 'plot(close,| "a")', ['Enter'], 'plot(close,\n    |"a")'],
  ['Enter between brackets', 'plot(|)', ['Enter'], 'plot(\n    |\n)'],
  ['Enter behind the last bracket', 'if a\n    x := (b\n        + c)|', ['Enter'], 'if a\n    x := (b\n        + c)\n    |'],
  ['Enter behind a line', 'x = a + b|', ['Enter'], 'x = a + b\n|'],
  ['Enter in a text over lines', '    x = """a|"""', ['Enter'], '    x = """a\n|"""'],
];

const OWN = `//@version=6
indicator("Own names")
//@function Half of a value, and whether that is more than one.
//@param x What to halve
//@returns The half, and the answer
half(x, float y = 1) =>
    z = x / 2 * y
    [z, z > 1]
[mid, big] = half(close)
//@variable The levels so far
var levels = array.new<float>()
type pivot
    float price
    int at
plot(big ? mid : na)
`;

/** Two groups of three lengths: with a title each, and with one for the line. */
const LINES = `//@version=6
indicator("Lines of inputs")
kind = input.string("EMA", "Average", options = ["EMA", "SMA"])
a1 = input.int(12, "Fast", inline = "0", group = "First")
a2 = input.int(26, "Slow", inline = "0", group = "First")
a3 = input.int(9, "Signal", inline = "0", group = "First", tooltip = "Of the first")
b1 = input.int(24, "Lengths", inline = "0", group = "Second")
b2 = input.int(52, "", inline = "0", group = "Second", tooltip = "Not shown")
b3 = input.int(18, "", inline = "0", group = "Second", tooltip = "Of all three")
b4 = input.int(18, "Alone", group = "Second")
c1 = input.bool(true, "Line", inline = "c", group = "Third")
c2 = input.color(color.red, "", inline = "c", group = "Third")
c3 = input.int(2, "", inline = "c", group = "Third")
plot(ta.sma(close, a1 + a2 + a3 + b1 + b2 + b3 + b4 + c3), color = c2)
`;

/** What the editor does by itself while one types, and what it tells of the script's own names. */
export default async function (t) {
  const page = await t.open();
  await ready(page);
  await openPine(page);
  await page.waitForSelector('.pine-text .cm-content');
  await page.evaluate(() => window.__chartwick.panels.setSize('bottom', 420));
  const write = (p, source, name) => p.evaluate(([s, n]) => window.__chartwick.pine().reset(s, n), [source, name]);

  await t.step('brackets, quotes and Enter while typing', async () => {
    const wrong = [];
    for (const [name, text, keys, want] of TYPED) {
      const at = text.indexOf('|');
      const line = text.slice(0, at).split('\n').length;
      await page.evaluate(([s, l, c]) => { const e = window.__chartwick.pine(); e.reset(s, 'Keys'); e.goTo(l, c); }, [text.replace('|', ''), line, at - text.lastIndexOf('\n', at - 1)]);
      await page.locator('.pine-text .cm-content').focus();
      for (const k of keys) await (k.startsWith('=') ? page.keyboard.type(k.slice(1)) : page.keyboard.press(k));
      const now = await page.evaluate(() => {
        const { state } = document.querySelector('.pine-text .cm-content').cmTile.view;
        const { head } = state.selection.main;
        return `${state.doc.sliceString(0, head)}|${state.doc.sliceString(head)}`;
      });
      if (now !== want) wrong.push(`${name}: ${JSON.stringify(now)}, not ${JSON.stringify(want)}`);
    }
    t.equal(wrong.join('\n'), '', 'typing');
  });

  await t.step('types and comments of own names: under the pointer, in hints, in suggestions', async () => {
    // The types come with the check of the text.
    const checked = page.waitForResponse((r) => r.url().endsWith('/api/pine/compile'));
    await write(page, OWN, 'Own names');
    await checked;
    const words = page.locator('.pine-text .cm-line');
    const over = async (line, text, want) => {
      await page.mouse.move(5, 5);
      await until(page, () => !document.querySelector('.cm-tooltip .pine-info'));
      const at = await words.nth(line - 1).evaluate((el, w) => {
        const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const i = n.data.indexOf(w);
          if (i < 0) continue;
          const r = document.createRange();
          r.setStart(n, i);
          r.setEnd(n, i + w.length);
          const b = r.getBoundingClientRect();
          return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
        }
        return null;
      }, text);
      await page.mouse.move(at.x, at.y);
      await page.waitForSelector('.cm-tooltip .pine-info');
      const told = await page.locator('.cm-tooltip .pine-info > *').allTextContents();
      t.equal(told.join(' | '), want, `over ${text}`);
    };
    await over(9, 'half', 'half(float x, float y = 1) → [float, bool] | Half of a value, and whether that is more than one. | → The half, and the answer | Function of this script, defined in line 6');
    await t.shot(page, 'hover-function');
    await over(15, 'mid', 'float mid | Variable of this script, defined in line 9');
    await over(7, 'x', 'float x | What to halve | Variable of this script, defined in line 6');
    await over(11, 'levels', 'array<float> levels | The levels so far | Variable of this script, defined in line 11');
    await over(12, 'pivot', 'type pivot\n    float price\n    int at | Type of this script, defined in line 12');
    await t.shot(page, 'hover-type');
    // They go along with the lines while one writes.
    await page.evaluate(() => window.__chartwick.pine().goTo(1, 1));
    await page.locator('.pine-text .cm-content').focus();
    await page.keyboard.press('Control+ArrowDown');
    await page.keyboard.type('half(');
    await page.waitForSelector('.pine-hints .now:text-is("float x")');
    t.ok((await page.locator('.pine-hints').textContent()).includes('What to halve'), 'the hint does not tell of the parameter');
    await page.keyboard.press('Escape');
    await page.keyboard.type('lev');
    await page.waitForSelector('.cm-tooltip-autocomplete li:has-text("levels"):has-text("array<float>")');
    await t.shot(page, 'suggestion');
    await page.keyboard.press('Escape');
  });

  await t.step('inputs on one line: the warning, and how they stand in the settings', async () => {
    await write(page, LINES, 'Lines of inputs');
    await page.click('.pine-problems');
    await page.waitForSelector('.pine-row.warning:has-text("inline")');
    t.equal(await page.locator('.pine-row.warning').count(), 1, 'warnings');
    await t.shot(page, 'warning');
    await page.evaluate(() => { const e = window.__chartwick.pine(); e.drawer(null); return e.run(); });
    await until(page, () => window.__chartwick.chart().plugin('indicators').list().some((i) => window.__chartwick.chart().plugin('indicators').result(i.key)));
    const last = (p) => p.evaluate(() => window.__chartwick.chart().plugin('indicators').list().at(-1).key);
    let key = await last(page);
    const look = async (p, name) => {
      await run(p, 'indicator.settings', { ids: [key] });
      await p.waitForSelector('.dialog .form-row');
      await t.shot(p, name);
      return p.evaluate(() => Array.from(document.querySelectorAll('.dialog .form-row'), (r) => {
        const boxes = Array.from(r.querySelector('.form-controls').children, (c) => c.getBoundingClientRect());
        return { name: r.querySelector('.form-label').textContent, tip: r.querySelector('.form-label-wrap')?.dataset.tip, left: Math.round(boxes[0].left), right: Math.round(boxes.at(-1).right), lines: new Set(boxes.map((b) => Math.round(b.top + b.height / 2))).size };
      }));
    };
    const rows = await look(page, 'settings');
    t.equal(JSON.stringify(rows.map((r) => r.name).slice(0, 5)), JSON.stringify(['Average', 'Fast', 'Lengths', 'Alone', 'Line']), 'rows');
    // But for the line with a name before every field, of which the warning tells.
    t.equal(new Set(rows.filter((r) => r.name !== 'Fast').map((r) => r.left)).size, 1, `the first fields stand at ${rows.map((r) => r.left)}`);
    t.ok(rows.every((r) => r.lines === 1), 'a row is broken');
    t.equal(rows.find((r) => r.name === 'Lengths').tip, 'Of all three', 'tooltip of a line');
    t.equal((await page.locator('.dialog .form-inline-label').allTextContents()).join(), 'Slow,Signal', 'names within the lines');
    t.equal(await page.locator('.dialog .form-row:has-text("Lengths") input').nth(2).getAttribute('aria-label'), 'Lengths 3', 'name of a field without one');
    await page.locator('.dialog .settings-tabs >> text=Style').click();
    const style = await page.locator(".dialog [data-tab='style'] .form-row").evaluateAll((all) =>
      all.map((r) => {
        const boxes = [...r.querySelector('.form-controls').children].map((e) => e.getBoundingClientRect());
        const middles = boxes.map((b) => b.top + b.height / 2);
        return { gap: Math.round(r.getBoundingClientRect().right - Math.max(...boxes.map((b) => b.right))), broken: Math.max(...middles) - Math.min(...middles) > 4 };
      }),
    );
    t.ok(style.length > 4 && style.every((r) => Math.abs(r.gap) <= 1 && !r.broken), `the other tabs stand as before, on one line at the right: ${JSON.stringify(style)}`);
    await t.shot(page, 'settings-style');
    await page.keyboard.press('Escape');
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await ready(phone);
    await openPine(phone);
    await write(phone, LINES, 'Lines of inputs');
    await phone.evaluate(() => window.__chartwick.pine().run());
    await until(phone, () => window.__chartwick.chart().plugin('indicators').list().some((i) => window.__chartwick.chart().plugin('indicators').result(i.key)));
    key = await last(phone);
    const small = await look(phone, 'settings-phone');
    t.ok(small.every((r) => r.right <= PHONE.width), `wider than the screen: ${small.map((r) => r.right)}`);
  });
}

import { ready, until } from '../lib.mjs';
import { at, click, drag, draw, drawings, plot, run, selected } from './drawing.mjs';

const keys = async (page, combo) => page.keyboard.press(combo);
const settle = (page, ms = 120) => page.waitForTimeout(ms);
const near = (a, b, tol) => Math.abs(a - b) <= tol;
/** Where the grips of a drawing are, on the screen. */
const grips = (page, id) =>
  page.evaluate((i) => {
    const c = window.__chartwick.chart();
    const m = c.plugin('drawings');
    const d = m.get(i);
    const ctx = m.context(d.pane);
    const r = c.panes.rect(d.pane);
    const root = c.root.getBoundingClientRect();
    return d.points.map((p) => [root.left + r.left + ctx.x(p.t), root.top + r.top + ctx.y(p.p)]);
  }, id);
const dragPx = async (page, [x0, y0], [x1, y1], mods = []) => {
  await page.mouse.move(x0, y0, { steps: 2 });
  for (const k of mods) await page.keyboard.down(k);
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps: 8 });
  await page.mouse.up();
  for (const k of mods) await page.keyboard.up(k);
};

export default async function (t) {
  const page = await t.open();
  const r = await plot(page);

  await t.step('move a grip, undo, redo', async () => {
    await draw(page, r, 'trendline', [0.2, 0.3, 0.4, 0.6]);
    const [before] = await drawings(page);
    const [, p1] = await grips(page, before.id);
    await dragPx(page, p1, [p1[0] + 80, p1[1] + 60]);
    const [after] = await drawings(page);
    t.ok(after.points[1].t > before.points[1].t && after.points[1].p < before.points[1].p, 'the second point moved right and down');
    t.equal(after.points[0], before.points[0], 'the first one stayed');
    await keys(page, 'Control+z');
    t.equal((await drawings(page))[0].points, before.points, 'undone');
    await keys(page, 'Control+y');
    t.equal((await drawings(page))[0].points, after.points, 'done again');
  });

  await t.step('drag the body, one axis with Shift, nudge with the arrows', async () => {
    const [d] = await drawings(page);
    const [a, b] = await grips(page, d.id);
    const middle = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    await dragPx(page, middle, [middle[0] + 60, middle[1] + 5], ['Shift']);
    const [moved] = await drawings(page);
    t.ok(moved.points[0].t > d.points[0].t, 'it moved in time');
    t.equal(moved.points.map((p) => p.p), d.points.map((p) => p.p), 'and not in price');
    const view = await page.evaluate(() => window.__chartwick.chart().lwc.timeScale().getVisibleLogicalRange());
    await keys(page, 'ArrowLeft');
    await keys(page, 'ArrowUp');
    const [nudged] = await drawings(page);
    t.ok(nudged.points[0].t < moved.points[0].t && nudged.points[0].p > moved.points[0].p, 'one bar to the left and a step up');
    t.equal(await page.evaluate(() => window.__chartwick.chart().lwc.timeScale().getVisibleLogicalRange()), view, 'the chart did not scroll');
  });

  await t.step('select several, move them together, remove them, get them back', async () => {
    await draw(page, r, 'rectangle', [0.65, 0.3, 0.75, 0.45]);
    await draw(page, r, 'ellipse', [0.65, 0.6, 0.75, 0.7]);
    const list = await drawings(page);
    t.equal(list.length, 3, 'three drawings');
    await page.keyboard.press('Escape');
    t.equal(await selected(page), [], 'nothing is selected');
    // A box around the two at the right, from an empty place
    await drag(page, r, [0.6, 0.25], [0.82, 0.8], ['Control']);
    t.equal((await selected(page)).length, 2, 'the box takes two');
    await settle(page);
    await t.shot(page, 'multi');
    const [c1] = await grips(page, list[0].id);
    await page.keyboard.down('Control');
    await page.mouse.click(c1[0], c1[1]);
    await page.keyboard.up('Control');
    t.equal((await selected(page)).length, 3, 'Ctrl+click adds one');
    const edge = await grips(page, list[1].id);
    // On its upper edge, between the corner and the grip in the middle
    const from = [edge[0][0] * 0.75 + edge[1][0] * 0.25, edge[0][1]];
    await dragPx(page, from, [from[0] + 40, from[1] - 30]);
    const moved = await drawings(page);
    for (const d of list) t.ok(moved.find((x) => x.id === d.id).points[0].t > d.points[0].t, `${d.tool} moved`);
    await keys(page, 'Delete');
    t.equal((await drawings(page)).length, 0, 'all removed');
    await keys(page, 'Control+z');
    t.equal((await drawings(page)).length, 3, 'one undo brings all back');
  });

  await t.step('clone with Ctrl+drag, copy and paste, also on another symbol', async () => {
    const rectangle = (await drawings(page)).find((d) => d.tool === 'rectangle');
    await page.keyboard.press('Escape');
    const g = await grips(page, rectangle.id);
    const from = [(g[0][0] + g[1][0]) / 2, g[0][1]];
    await dragPx(page, from, [from[0] - 120, from[1] + 60], ['Control']);
    let list = await drawings(page);
    t.equal(list.length, 4, 'a fourth one');
    t.equal(list.find((d) => d.id === rectangle.id).points, rectangle.points, 'the original stays');
    await keys(page, 'Control+c');
    await keys(page, 'Control+v');
    list = await drawings(page);
    t.equal(list.length, 5, 'pasted');
    const home = await page.evaluate(() => window.__chartwick.chart().symbol);
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('BTCUSD'));
    await page.waitForFunction(() => window.__chartwick.chart().symbol === 'BTCUSD' && window.__chartwick.chart().data.length > 0);
    await settle(page, 400);
    t.equal((await drawings(page)).length, 0, 'the other symbol has none');
    await keys(page, 'Control+v');
    // Its bars may still be on their way; the paste waits for them.
    await until(page, () => window.__chartwick.chart().plugin('drawings').list().length > 0);
    const [there] = await drawings(page);
    t.equal(there.tool, 'rectangle', 'pasted on the other symbol');
    const rect = await page.evaluate(() => {
      const m = window.__chartwick.chart().plugin('drawings');
      const ctx = m.context('main');
      return m.list()[0].points.map((p) => ctx.y(p.p) / ctx.h);
    });
    t.ok(rect.every((y) => y > 0 && y < 1), 'in sight there');
    await keys(page, 'Control+z');
    await page.evaluate((x) => window.__chartwick.workspace.setSymbol(x), home);
    await page.waitForFunction((x) => window.__chartwick.chart().symbol === x && window.__chartwick.chart().data.length > 0 && window.__chartwick.chart().plugin('drawings').list().length === 5, home);
  });

  await t.step('Ctrl+A selects all drawings in sight, and no text of the page', async () => {
    await page.evaluate(() => document.activeElement?.blur());
    await keys(page, 'Control+a');
    t.equal((await selected(page)).length, (await drawings(page)).filter((d) => !d.hidden).length, 'selected');
    t.equal(await page.evaluate(() => getSelection().toString()), '', 'marked text');
    await keys(page, 'Escape');
  });

  await t.step('they are there after a reload and on another interval', async () => {
    const before = await drawings(page);
    await settle(page, 1200);
    await page.reload();
    await ready(page);
    await page.waitForFunction((n) => window.__chartwick.chart().plugin('drawings').list().length === n, before.length);
    t.equal((await drawings(page)).map((d) => [d.id, d.points]), before.map((d) => [d.id, d.points]), 'the same drawings');
    await page.evaluate(() => window.__chartwick.workspace.setInterval('1W'));
    await page.waitForFunction(() => window.__chartwick.chart().tf === '1W' && window.__chartwick.chart().data.length > 0);
    await settle(page, 500);
    t.equal((await drawings(page)).length, before.length, 'also on 1W');
    await t.shot(page, 'weekly');
    await page.evaluate(() => window.__chartwick.workspace.setInterval('1D'));
    await page.waitForFunction(() => window.__chartwick.chart().tf === '1D' && window.__chartwick.chart().data.length > 0);
    await run(page, 'drawing.removeAll');
  });

  await t.step('magnet, ruler, eraser, middle click, keep drawing', async () => {
    const m = await plot(page);
    await run(page, 'drawing.magnet.strong');
    await draw(page, m, 'trendline', [0.3, 0.3, 0.5, 0.6]);
    const ok = await page.evaluate(() => {
      const c = window.__chartwick.chart();
      return c.plugin('drawings').list()[0].points.every((p) => {
        const b = c.data.bars[c.data.indexAt(p.t)];
        return [b.open, b.high, b.low, b.close].includes(p.p);
      });
    });
    t.ok(ok, 'both points are on a price of their bar');
    await run(page, 'drawing.magnet.strong');
    await page.keyboard.press('Escape');
    await page.keyboard.down('Shift');
    await click(page, m, 0.6, 0.7);
    await page.keyboard.up('Shift');
    await click(page, m, 0.75, 0.4);
    await settle(page);
    await t.shot(page, 'ruler');
    t.equal((await drawings(page)).length, 1, 'the ruler is not stored');
    await click(page, m, 0.9, 0.9);
    await run(page, 'drawing.keep');
    for (const x of [0.55, 0.65, 0.75]) await click(page, m, x, 0.2).then(() => 0, () => 0);
    await run(page, 'drawing.tool.hline');
    for (const y of [0.2, 0.25, 0.3]) await click(page, m, 0.6, y);
    t.equal((await drawings(page)).length, 4, 'three lines without choosing the tool again');
    await run(page, 'drawing.keep');
    await run(page, 'drawing.eraser');
    await click(page, m, 0.8, 0.2);
    await page.keyboard.press('Escape');
    t.equal((await drawings(page)).length, 3, 'one erased');
    await page.mouse.click(...at(m, 0.8, 0.25), { button: 'middle' });
    t.equal((await drawings(page)).length, 2, 'one more with the middle button');
    await run(page, 'drawing.removeAll');
  });
}

import { at, click, drag, draw, drawings, plot, run, selected, still } from './drawing.mjs';

const label = (page, text) => page.locator('.context-menu .menu-item, .menu .menu-item').filter({ has: page.locator('.menu-label', { hasText: new RegExp(`^${text}$`) }) });
const shown = (page) => page.evaluate(() => window.__chartwick.chart().plugin('drawings').drawings('main').length);
const isOn = (page, id) => page.evaluate((x) => window.__chartwick.commands.get(x).checked({}), id);
const indicators = (page) => page.evaluate(() => window.__chartwick.chart().plugin('indicators').list().map((i) => i.visible));

/** Magnet strengths, locks, hiding and removing by kind, the circle, rows of other objects in the tree. */
export default async function (t) {
  const page = await t.open();
  await still(page);
  const r = await plot(page);

  await t.step('weak magnet, and Ctrl turns it round', async () => {
    /** A place on the high of a bar, moved down or up by some pixels, and that bar's prices */
    const spot = (off) =>
      page.evaluate((dy) => {
        const c = window.__chartwick.chart();
        const ctx = c.plugin('drawings').context('main');
        const range = c.lwc.timeScale().getVisibleLogicalRange();
        const b = c.data.bars[Math.round((range.from + range.to) / 2)];
        const box = c.root.getBoundingClientRect();
        const pane = c.panes.rect('main');
        return { x: box.left + pane.left + ctx.x(b.time), y: box.top + pane.top + ctx.y(b.high) - dy, high: b.high };
      }, off);
    const place = async (off, ctrl) => {
      const s = await spot(off);
      await run(page, 'drawing.removeAll');
      await run(page, 'drawing.tool.hline');
      await page.mouse.move(s.x, s.y, { steps: 3 });
      if (ctrl) await page.keyboard.down('Control');
      await page.mouse.click(s.x, s.y);
      if (ctrl) await page.keyboard.up('Control');
      const [d] = await drawings(page);
      return d.points[0].p === s.high;
    };
    t.equal(await place(8, false), false, 'no magnet: where the pointer is');
    t.equal(await place(8, true), true, 'Ctrl switches it on for the moment');
    await run(page, 'drawing.magnet.weak');
    t.equal(await place(8, false), true, 'close to the high: the high');
    t.equal(await place(60, false), false, 'far from it: where the pointer is');
    t.equal(await place(8, true), false, 'Ctrl switches it off for the moment');
    await run(page, 'drawing.magnet.strong');
    t.equal(await place(60, false), true, 'the strong one reaches that far');
    await run(page, 'drawing.magnet.strong');
    t.equal(await isOn(page, 'drawing.magnet.strong'), false, 'off again');
    await run(page, 'drawing.removeAll');
  });

  await t.step('one locked, all locked, locked ones are kept', async () => {
    await draw(page, r, 'trendline', [0.2, 0.3, 0.4, 0.6]);
    await draw(page, r, 'trendline', [0.5, 0.3, 0.7, 0.6]);
    await page.keyboard.press('Escape');
    const [a, b] = await drawings(page);
    const moved = async (i) => {
      const before = (await drawings(page))[i].points;
      const [x, y] = await page.evaluate((k) => {
        const m = window.__chartwick.chart().plugin('drawings');
        const ctx = m.context('main');
        const [p, q] = m.list()[k].points;
        return [(ctx.x(p.t) + ctx.x(q.t)) / 2 / ctx.w, (ctx.y(p.p) + ctx.y(q.p)) / 2 / ctx.h];
      }, i);
      t.ok(x > 0.05 && x < 0.9 && y > 0.05 && y < 0.9, `in sight (${x}, ${y})`);
      await drag(page, r, [x, y], [x + 0.03, y + 0.05]);
      const after = (await drawings(page))[i].points;
      await page.keyboard.press('Escape');
      const yes = JSON.stringify(before) !== JSON.stringify(after);
      if (yes) await run(page, 'edit.undo');
      await run(page, 'chart.reset');
      await still(page);
      return yes;
    };
    await run(page, 'drawing.lock', { ids: [a.id] });
    t.equal(await moved(0), false, 'the locked one stays');
    t.equal(await moved(1), true, 'the other one moves');
    await run(page, 'drawing.lockAll');
    t.equal(await moved(1), false, 'with all locked it stays too');
    await run(page, 'drawing.lockAll');
    await run(page, 'drawing.keepLocked');
    t.equal(await page.evaluate((id) => window.__chartwick.commands.enabled('drawing.remove', { ids: [id] }), a.id), false, 'nothing to remove');
    await run(page, 'drawing.removeAll');
    t.equal((await drawings(page)).map((d) => d.id), [a.id], 'only the locked one is left');
    await run(page, 'edit.undo');
    t.equal((await drawings(page)).map((d) => d.id), [a.id, b.id], 'one undo');
    await run(page, 'drawing.keepLocked');
    await run(page, 'drawing.removeAll');
    t.equal((await drawings(page)).length, 0, 'without the rule the locked one goes too');
  });

  await t.step('a circle with Shift', async () => {
    await run(page, 'drawing.tool.ellipse');
    const n = await page.evaluate(() => window.__chartwick.chart().plugin('drawings').toolInfo('ellipse').points);
    await click(page, r, 0.35, 0.5);
    await page.keyboard.down('Shift');
    await click(page, r, 0.55, 0.52);
    if (n === 3) await click(page, r, 0.45, 0.6);
    await page.keyboard.up('Shift');
    const round = await page.evaluate(() => {
      const m = window.__chartwick.chart().plugin('drawings');
      const ctx = m.context('main');
      const p = m.list()[0].points.map((q) => ({ x: ctx.x(q.t), y: ctx.y(q.p) }));
      if (p.length < 3) return { wide: Math.abs(p[1].x - p[0].x), high: Math.abs(p[1].y - p[0].y), spacing: ctx.spacing };
      const mid = { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 };
      return { wide: Math.hypot(p[1].x - p[0].x, p[1].y - p[0].y) / 2, high: Math.hypot(p[2].x - mid.x, p[2].y - mid.y), spacing: ctx.spacing };
    });
    t.ok(Math.abs(round.wide - round.high) <= round.spacing, `round (${JSON.stringify(round)})`);
    await t.shot(page, 'circle');
    await run(page, 'drawing.removeAll');
  });

  await t.step('hide and remove: drawings, indicators, both', async () => {
    await run(page, 'indicator.add', { id: 'lib:rsi', name: 'RSI' });
    await page.waitForFunction(() => window.__chartwick.chart().plugin('indicators').list().length === 1);
    await still(page);
    const p = await plot(page);
    await draw(page, p, 'trendline', [0.2, 0.3, 0.4, 0.6]);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+Alt+h');
    t.equal([await shown(page), await indicators(page)], [0, [true]], 'the key hides the drawings only');
    await page.keyboard.press('Control+Alt+h');
    t.equal(await shown(page), 1, 'and shows them again');
    await run(page, 'indicator.hideAll');
    await run(page, 'drawing.hideBoth');
    t.equal([await shown(page), await indicators(page)], [0, [false]], 'both hidden, although the indicator already was');
    t.equal(await isOn(page, 'drawing.hideBoth'), true, 'ticked');
    await run(page, 'drawing.hideBoth');
    t.equal([await shown(page), await indicators(page)], [1, [true]], 'both back');

    const entries = async () => {
      await page.locator('[data-draw="remove"]').click();
      await page.waitForSelector('.menu .menu-item');
      return page.locator('.menu .menu-label').allTextContents();
    };
    t.equal((await entries())[0], 'Remove 1 drawing', 'with the number');
    await t.shot(page, 'remove-menu');
    await label(page, 'Remove drawings and indicators').click();
    t.equal([(await drawings(page)).length, (await indicators(page)).length], [0, 0], 'both removed');
    await run(page, 'edit.undo');
    await page.waitForFunction(() => window.__chartwick.chart().plugin('indicators').list().length === 1);
    t.equal((await drawings(page)).length, 1, 'one undo for both');
    await entries();
    await label(page, 'Remove 1 drawing').click();
    t.equal([(await drawings(page)).length, (await indicators(page)).length], [0, 1], 'only the drawing');
  });

  await t.step('rows of the symbol and of an indicator in the tree', async () => {
    await run(page, 'panel.objects');
    await page.waitForSelector('.dock-right .tree-row:visible');
    const rows = await page.locator('.tree-row').evaluateAll((els) => els.map((e) => e.dataset.object));
    t.equal(rows.length, 2, 'the symbol and the indicator');
    const open = async (id) => {
      await page.locator(`.tree-row[data-object="${id}"]`).click({ button: 'right' });
      await page.waitForSelector('.context-menu .menu-item');
      const names = await page.locator('.context-menu .menu-label').allTextContents();
      console.log(`    ${id === 'main' ? 'symbol' : 'indicator'}: ${names.join(' | ')}`);
      return names;
    };
    t.ok((await open('main')).length > 2, 'the menu of the symbol');
    await t.shot(page, 'tree-symbol');
    await page.keyboard.press('Escape');
    const key = rows.find((x) => x !== 'main');
    t.ok((await open(key)).includes('Remove indicator'), 'the menu of the indicator');
    await t.shot(page, 'tree-indicator');
    await label(page, 'Remove indicator').click();
    t.equal((await indicators(page)).length, 0, 'removed from its row');
    await run(page, 'edit.undo');
    await page.waitForFunction(() => window.__chartwick.chart().plugin('indicators').list().length === 1);
    await run(page, 'indicator.removeAll');
    await run(page, 'panel.objects');
  });
  t.equal(await selected(page), [], 'nothing left selected');
  await page.mouse.move(...at(r, 0.5, 0.5));
}

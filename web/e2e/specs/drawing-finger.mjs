/** Every family of drawings with a finger on a phone: aimed at, set, a grip and the body moved, its bar and its menu. */
import { PHONE } from '../lib.mjs';
import { closeMenus, longPress } from '../menus.mjs';
import { drawings, plot, run, still } from './drawing.mjs';

const KINDS = process.env.KINDS?.split(',') ?? ['trendline', 'hline', 'vline', 'channel', 'regression', 'pitchfork', 'fib', 'fibext', 'gannbox', 'elliott5', 'xabcd', 'headshoulders', 'long', 'forecast', 'daterange', 'pricerange', 'rectangle', 'circle', 'path', 'brush', 'text', 'note', 'table', 'avwap', 'vpfixed'];

export default async function (t) {
  const page = await t.open({ viewport: PHONE, touch: true });
  await still(page);
  const cdp = await page.context().newCDPSession(page);
  const send = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const swipe = async (from, to, steps = 6) => {
    await send('touchStart', from.x, from.y);
    for (let i = 1; i <= steps; i++) await send('touchMove', from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
    await send('touchEnd');
  };
  const r = await plot(page);
  const cross = () =>
    page.evaluate(() => {
      const c = window.__chartwick.chart();
      const a = c.plugin('drawings').interact.aim;
      const p = a && c.panes.rect(a.pane);
      const root = c.root.getBoundingClientRect();
      return a && { x: root.left + p.left + a.x, y: root.top + p.top + a.y };
    });
  /** Drags the cross to a place, from anywhere on the chart, and taps. */
  const aimAt = async (x, y) => {
    const now = await cross();
    const [fx, fy] = [Math.min(r.x + r.w - 60, Math.max(r.x + 60, r.x + r.w / 2 - (x - now.x) / 2)), r.y + r.h / 2 - (y - now.y) / 2];
    await swipe({ x: fx, y: fy }, { x: fx + x - now.x, y: fy + y - now.y });
    const is = await cross();
    if (Math.abs(is.x - x) > 1.5 || Math.abs(is.y - y) > 1.5) throw new Error(`the cross is at ${is.x}, ${is.y} instead of ${x}, ${y}`);
    await page.touchscreen.tap(r.x + r.w / 2, r.y + r.h / 2);
  };
  const grips = () =>
    page.evaluate(() => {
      const c = window.__chartwick.chart();
      const m = c.plugin('drawings');
      const d = m.list()[0];
      const p = c.panes.rect(d.pane);
      const root = c.root.getBoundingClientRect();
      return m.layer(d.pane).grips(d).map((h) => ({ id: h.id, x: root.left + p.left + h.x, y: root.top + p.top + h.y }));
    });
  const spots = [[0.2, 0.62], [0.55, 0.38], [0.6, 0.6], [0.68, 0.45], [0.74, 0.66], [0.8, 0.5], [0.86, 0.6]];

  for (const id of KINDS) {
    await t.step(`with a finger: ${id}`, async () => {
      const info = await page.evaluate((tool) => window.__chartwick.chart().plugin('drawings').toolInfo(tool), id);
      await run(page, `drawing.tool.${id}`);
      if (info.points === 'freehand') await swipe({ x: r.x + r.w * 0.2, y: r.y + r.h * 0.6 }, { x: r.x + r.w * 0.7, y: r.y + r.h * 0.4 }, 14);
      else {
        const n = info.points === 'path' ? 3 : info.points;
        for (let i = 0; i < n; i++) await aimAt(r.x + r.w * spots[i][0], r.y + r.h * spots[i][1]);
        if (info.points === 'path') await page.locator('.aimbar button').filter({ hasText: 'Done' }).tap();
      }
      if (info.text === 'body') {
        await page.waitForSelector('.draw-text-editor');
        await page.waitForFunction(() => document.activeElement?.classList.contains('draw-text-editor'));
        await page.keyboard.type('Note');
        await page.keyboard.press('Control+Enter');
      }
      const list = await drawings(page);
      t.equal(list.map((d) => d.tool), [id], 'it is drawn');
      const bar = await page.waitForSelector('.quickbar', { state: 'visible' }).then((e) => e.boundingBox());
      t.ok(bar.x >= 0 && bar.x + bar.width <= PHONE.width, `its bar is on the screen (${bar.x}, ${bar.width})`);
      t.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'nothing goes over the edge');
      if (['trendline', 'long', 'elliott5', 'vpfixed'].includes(id)) await t.shot(page, id);

      const before = await grips();
      const g = before.find((h) => h.x > r.x + 20 && h.x < r.x + r.w - 60 && h.y > r.y + 60 && h.y < r.y + r.h - 60);
      if (g) {
        await swipe(g, { x: g.x + 30, y: g.y + 30 });
        const [now] = await drawings(page);
        t.ok(JSON.stringify([now.points, now.style, now.data]) !== JSON.stringify([list[0].points, list[0].style, list[0].data]), 'a grip follows the finger');
        await run(page, 'edit.undo');
        t.equal((await drawings(page))[0].points, list[0].points, 'one undo');
      }
      // Its menu, by a press that is held on a line of it.
      const at = await page.evaluate(() => {
        const c = window.__chartwick.chart();
        const m = c.plugin('drawings');
        const d = m.list()[0];
        const layer = m.layer(d.pane);
        const p = c.panes.rect(d.pane);
        const root = c.root.getBoundingClientRect();
        for (const soft of [false, true])
          for (let y = 70; y < p.height - 40; y += 4)
            for (let x = 12; x < p.width - 60; x += 4) {
              const hit = layer.hit({ x, y }, true);
              const q = { x: root.left + p.left + x, y: root.top + p.top + y };
              if (hit && (soft || !hit.fill) && !document.elementFromPoint(q.x, q.y)?.closest('.legend, .quickbar, button')) return q;
            }
        return null;
      });
      t.ok(at, 'there is a place to press');
      await longPress(page, at);
      const title = await page.locator('.menu-sheet').first().textContent();
      t.ok(/Settings/.test(title) && /Remove/.test(title), 'its menu');
      await closeMenus(page);
      await run(page, 'drawing.removeAll');
      // Its message stands above the bar of the next drawing, where that one's grips may be.
      await page.locator('.toast').first().waitFor();
      await page.waitForFunction(() => { document.querySelectorAll('.toast .icon-btn').forEach((b) => b.click()); return !document.querySelector('.toast'); });
    });
  }
}

import { run } from '../chart.mjs';
import { ready, TABLET } from '../lib.mjs';
import { drawn, longPress, menuOpen, touch } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const SIZES = [[820, 1180], [1180, 820], [834, 1194], [810, 1080], [861, 1100], [941, 1100], [768, 1024], [1024, 768], [744, 1133], [712, 1000], [701, 1000]];

/** What sticks out of the screen, or lies on something else of its bar. */
const wrong = (page) => page.evaluate(() => {
  const bad = [];
  if (document.documentElement.scrollWidth > innerWidth) bad.push(`the page is ${document.documentElement.scrollWidth} wide`);
  for (const bar of document.querySelectorAll('.topbar, .rail, .statusbar, .left-bar')) {
    if (!bar.offsetParent && getComputedStyle(bar).position !== 'fixed') continue;
    const box = bar.getBoundingClientRect();
    // The small arrow of a tool group lies on its button.
    const kids = Array.from(bar.querySelectorAll('button:not(.draw-more), input')).filter((e) => e.offsetParent && getComputedStyle(e).visibility !== 'hidden').map((e) => [e, e.getBoundingClientRect()]);
    const scrolls = bar.scrollHeight > bar.clientHeight + 1 || Array.from(bar.children).some((x) => x.scrollHeight > x.clientHeight + 1 && getComputedStyle(x).overflowY !== 'visible');
    for (const [e, r] of kids) {
      const name = `${bar.className.split(' ')[0]} › ${e.getAttribute('aria-label') ?? e.textContent}`;
      if (r.right > innerWidth + 1 || r.left < -1 || (!scrolls && (r.bottom > box.bottom + 1 || r.right > box.right + 1))) bad.push(`${name} sticks out`);
    }
    for (let i = 1; i < kids.length; i++) {
      const [a, b] = [kids[i - 1][1], kids[i][1]];
      if (a.right > b.left + 1 && b.right > a.left + 1 && a.bottom > b.top + 1 && b.bottom > a.top + 1 && !kids[i - 1][0].contains(kids[i][0])) bad.push(`${kids[i][0].getAttribute('aria-label')} lies on its neighbour`);
    }
  }
  return bad;
});

/** A tablet: one hand's width less than a desktop, and only fingers. */
export default async function (t) {
  const page = await t.open({ viewport: TABLET, touch: true });
  const size = async (w, h) => { await page.setViewportSize({ width: w, height: h }); await drawn(page); await page.waitForTimeout(150); };

  await t.step('bars and chart fit in every size, both ways up', async () => {
    await page.evaluate(async () => {
      for (const value of [20000, 20100, 20200]) {
        await fetch('/api/alerts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol: 'TVC:SPX', tf: '1h', trigger: 'once', conditions: [{ left: { type: 'price' }, op: 'crossing', right: { type: 'value', value } }], notify: { popup: true } }) });
      }
    });
    await page.waitForFunction(() => window.__chartwick.chart().plugin('alert-lines').layer('main'));
    let pills = 0;
    for (const [w, h] of SIZES) {
      await size(w, h);
      t.equal(await wrong(page), [], `${w}×${h}`);
      t.ok(await page.evaluate(() => { const q = document.querySelector('.intervals'); return q.scrollWidth <= q.clientWidth; }), `${w}×${h}: an interval is cut off`);
      // "3 alerts further up" is painted on the chart, the legend lies over it.
      const pill = await page.evaluate(() => {
        const c = window.__chartwick.chart();
        const [root, r, box] = [c.root.getBoundingClientRect(), c.panes.rect('main'), c.plugin('alert-lines').layer('main').edges.above];
        if (!box) return null;
        const at = { left: root.left + r.left + box.x, top: root.top + r.top + box.y };
        const under = Array.from(c.root.querySelectorAll('.legend-value, .legend-title, .legend-meta')).map((e) => e.getBoundingClientRect()).filter((e) => e.width > 0 && e.right > at.left && e.left < at.left + box.w && e.bottom > at.top && e.top < at.top + box.h);
        return { w: box.w, under: under.length };
      });
      if (pill) pills++;
      t.ok(!pill || (pill.w > 20 && pill.under === 0), `${w}×${h}: the alerts further up lie on the legend: ${JSON.stringify(pill)}`);
      const c = await page.locator('.chart-root').first().boundingBox();
      t.ok(c.width > w * 0.75 && c.height > h * 0.7, `${w}×${h}: the chart is ${Math.round(c.width)}×${Math.round(c.height)}`);
      await t.shot(page, `${w}x${h}`);
    }
    t.ok(pills >= 3, `the alerts further up were there in ${pills} sizes only`);
    await size(820, 1180);
  });

  await t.step('panels lie over the chart and go by a tap beside them', async () => {
    const before = await page.locator('.chart-root').first().boundingBox();
    const ids = await page.locator('.rail [data-panel-button]:visible').evaluateAll((l) => l.map((e) => e.dataset.panelButton));
    t.ok(ids.length >= 4, `buttons: ${ids}`);
    for (const id of ids) {
      await page.tap(`.rail [data-panel-button="${id}"]:visible`);
      await page.waitForFunction((x) => document.querySelector(`.dock [data-panel="${x}"]:not([hidden])`)?.offsetParent, id).catch(() => { throw new Error(`${id} does not open`); });
      const p = await page.locator(`.dock [data-panel="${id}"]`).first().boundingBox();
      t.ok(p.width >= 240 && p.x >= 0 && p.x + p.width <= 820, `${id}: ${JSON.stringify(p)}`);
      t.equal(await wrong(page), [], id);
      const now = await page.locator('.chart-root').first().boundingBox();
      if (now.height === before.height) t.equal(now.width, before.width, `${id}: the chart keeps its width`);
      await t.shot(page, `panel-${id}`);
      await page.tap(`.rail [data-panel-button="${id}"]:visible`);
    }
  });

  await t.step('one finger moves the chart, two make it larger, a long press opens the menu', async () => {
    const range = () => page.evaluate(() => { const r = window.__chartwick.chart().lwc.timeScale().getVisibleLogicalRange(); return [r.from, r.to]; });
    const box = await page.locator('.chart-root canvas').first().boundingBox();
    const mid = { x: box.x + box.width / 2, y: box.y + box.height * 0.4 };
    const from = await range();
    await touch(page, mid, 30, async (send) => { for (let i = 1; i <= 10; i++) await send('touchMove', [{ x: mid.x + i * 15, y: mid.y, id: 1 }]); });
    await page.waitForTimeout(400);
    t.ok((await range())[0] < from[0] - 3, `moved ${from} → ${await range()}`);
    const wide = await range();
    const cdp = await page.context().newCDPSession(page);
    const two = (d) => [{ x: mid.x - d, y: mid.y, id: 1 }, { x: mid.x + d, y: mid.y, id: 2 }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: two(60) });
    for (let d = 70; d <= 180; d += 10) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: two(d) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(300);
    const near = await range();
    t.ok(near[1] - near[0] < (wide[1] - wide[0]) * 0.7, `pinched ${wide} → ${near}`);
    await longPress(page, mid);
    t.ok(await menuOpen(page), 'the menu');
    await t.shot(page, 'menu');
    await page.keyboard.press('Escape');
    await run(page, 'chart.reset');
  });

  await t.step('a drawing with the finger, and its dialog', async () => {
    await page.evaluate(() => window.__chartwick.commands.run('drawing.tool.trendline'));
    const box = await page.locator('.chart-root canvas').first().boundingBox();
    const at = [box.x + box.width * 0.5, box.y + box.height * 0.5];
    await page.touchscreen.tap(...at);
    // The cross is dragged to where the second point goes.
    await touch(page, { x: at[0], y: at[1] }, 30, async (send) => { for (let i = 1; i <= 10; i++) await send('touchMove', [{ x: at[0] - i * 15, y: at[1] - i * 12, id: 1 }]); });
    await page.touchscreen.tap(...at);
    await page.waitForFunction(() => window.__chartwick.chart().plugin('drawings').list().length === 1);
    await drawn(page);
    t.equal(await wrong(page), [], 'with the bar of the drawing');
    await t.shot(page, 'drawing');
    for (const id of ['chart.settings', 'alert.create', 'indicator.add', 'app.keys', 'layout.list']) {
      await run(page, id);
      const el = page.locator('.dialog, .popover').last();
      await el.waitFor();
      const b = await el.boundingBox();
      t.ok(b.x >= 0 && b.y >= 0 && b.x + b.width <= 820 && b.y + b.height <= 1180, `${id}: ${JSON.stringify(b)}`);
      await t.shot(page, id.replace('.', '-'));
      await page.keyboard.press('Escape');
      await el.waitFor({ state: 'detached' });
    }
  });

  await t.step('turned over with a panel open, light, in Chinese', async () => {
    const zh = await t.open({ viewport: { width: 1024, height: 768 }, touch: true, lang: 'zh-CN', theme: 'light' });
    await zh.evaluate(() => window.__chartwick.panels.open('watchlist'));
    t.equal(await wrong(zh), [], 'across');
    await t.shot(zh, 'zh-across');
    await zh.setViewportSize({ width: 768, height: 1024 });
    await ready(zh);
    await zh.waitForTimeout(200);
    t.equal(await wrong(zh), [], 'upright');
    const p = await zh.locator('.dock-right').boundingBox();
    t.ok(p.x > 0 && p.x + p.width <= 768, `the panel: ${JSON.stringify(p)}`);
    await t.shot(zh, 'zh-upright');
    await zh.locator('.dock-scrim').tap({ position: { x: 30, y: 300 } }).catch(() => undefined);
  });
}

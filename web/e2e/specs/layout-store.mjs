import { run } from '../chart.mjs';
import { ready, until } from '../lib.mjs';
import { drawn, spot } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const allReady = (page, n) =>
  page.waitForFunction((want) => { const w = window.__chartwick?.workspace; return w && w.count === want && w.all().length === want && w.all().every((c) => c.data.length > 0); }, n, { timeout: 30_000 });
const cells = (page) => page.evaluate(() => window.__chartwick.workspace.all().map((c) => [c.symbol, c.tf]));
const boxes = (page) => page.locator('.grid .cell').evaluateAll((l) => l.map((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }));

/** Several charts together, and what is kept of a layout. The arrangements and the cell menu are in `layouts`. */
export default async function (t) {
  const page = await t.open();
  await page.evaluate(() => { window.__chartwick.workspace.setSymbol('US:TEST'); window.__chartwick.workspace.setInterval('1h'); });
  await ready(page);

  await t.step('new charts bring the indicators of the first one, not its look', async () => {
    await run(page, 'indicator.add', { id: 'lib:ema', name: 'EMA' });
    await run(page, 'chart.grid.vertical');
    await page.click('[data-open="arrangements"]');
    await page.click('.arrangement[data-grid="4"]');
    await allReady(page, 4);
    const got = await page.evaluate(() => window.__chartwick.workspace.all().map((c) => [c.symbol, c.tf, c.plugin('indicators').list().map((i) => i.id).join(), c.settings.get().canvas.vertGrid]));
    t.equal(got, [['US:TEST', '1h', 'lib:ema', false], ...Array(3).fill(['US:TEST', '1h', 'lib:ema', true])], 'charts');
    await run(page, 'chart.template.toAll');
    t.equal(await page.evaluate(() => window.__chartwick.workspace.all().map((c) => c.mainSeries() && c.lwc.options().grid.vertLines.visible)), [false, false, false, false], 'the same look for all');
    await run(page, 'edit.undo');
    t.equal(await page.evaluate(() => window.__chartwick.workspace.all().map((c) => c.lwc.options().grid.vertLines.visible)), [false, true, true, true], 'undone in one step');
  });

  await t.step('lines between the charts: drag, arrow keys, double click', async () => {
    const at = await boxes(page);
    const line = async (i) => { const s = await page.locator('.grid .splitter').nth(i).boundingBox(); return s.width > s.height ? { x: s.x + s.width / 4, y: s.y + s.height / 2 } : { x: s.x + s.width / 2, y: s.y + s.height / 4 }; };
    const drag = async (i, dx, dy) => { const p = await line(i); await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move(p.x + dx, p.y + dy, { steps: 6 }); await page.mouse.up(); };
    const n = await page.locator('.grid .splitter').count();
    for (let i = 0; i < n; i++) await drag(i, 90, 70);
    const now = await boxes(page);
    t.ok(now.some((b, i) => Math.abs(b.w - at[i].w) > 60) && now.some((b, i) => Math.abs(b.h - at[i].h) > 50), `dragged: ${JSON.stringify([at, now])}`);
    await page.waitForTimeout(1200);
    await page.reload();
    await allReady(page, 4);
    t.ok((await boxes(page)).every((b, i) => Math.abs(b.w - now[i].w) < 3 && Math.abs(b.h - now[i].h) < 3), 'sizes after a reload');
    await page.locator('.grid .splitter').first().focus();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowUp');
    const keyed = await boxes(page);
    t.ok(keyed.some((b, i) => Math.abs(b.w - now[i].w) > 10 || Math.abs(b.h - now[i].h) > 10), 'arrow keys');
    for (let i = 0; i < n; i++) { const p = await line(i); await page.mouse.dblclick(p.x, p.y); await drawn(page); }
    t.ok((await boxes(page)).every((b, i) => Math.abs(b.w - at[i].w) < 3 && Math.abs(b.h - at[i].h) < 3), 'even again after double clicks');
    // What stands on the bars has gone with them.
    await page.evaluate(() => window.__chartwick.workspace.all().forEach((c) => window.__chartwick.commands.run('chart.pageLeft', { chart: c })));
    await drawn(page);
    const low = await page.evaluate(() => window.__chartwick.workspace.all().map((c) => {
      const r = c.panes.rects().at(-1);
      const b = c.root.querySelector('.nav-latest:not([hidden])')?.getBoundingClientRect();
      return b ? Math.round(c.root.getBoundingClientRect().top + r.top + r.height - b.bottom) : null;
    }));
    t.ok(low.every((x) => x !== null && x === low[0] && x >= 0), `the buttons to the newest bar stand ${low} px above the time axis`);
    await page.evaluate(() => window.__chartwick.workspace.all().forEach((c) => window.__chartwick.commands.run('chart.latest', { chart: c })));
  });

  const sync = async (k) => {
    await page.click('[data-open="arrangements"]');
    await page.click(`.arrangements [data-sync="${k}"]`);
    await page.keyboard.press('Escape');
  };
  const views = () => page.evaluate(() => window.__chartwick.workspace.all().map((c) => { const v = c.visibleTimeRange(); return [v.from, v.to]; }));

  await t.step('the same dates in all charts, also with another interval', async () => {
    await page.evaluate(() => { const w = window.__chartwick.workspace; w.setActive(1); w.setInterval('4h'); });
    await allReady(page, 4);
    await sync('range');
    const [b] = await boxes(page);
    const p = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    await page.mouse.move(p.x, p.y);
    await page.mouse.wheel(0, 400);
    await page.mouse.down();
    await page.mouse.move(p.x + 120, p.y, { steps: 8 });
    await page.mouse.up();
    // Charts that have fewer bars load the missing ones first.
    let v = [];
    const same = () => { const wide = v[0][1] - v[0][0]; return v.every((x) => Math.abs(x[0] - v[0][0]) < wide * 0.06 && Math.abs(x[1] - v[0][1]) < wide * 0.06); };
    for (let i = 0; i < 20; i++) {
      await page.waitForTimeout(400);
      v = await views();
      if (same()) break;
    }
    t.ok(same(), `from and to: ${JSON.stringify(v)}`);
    await t.shot(page, 'same-dates');
    await sync('range');
    await page.mouse.move(p.x, p.y);
    await page.mouse.wheel(0, 600);
    await page.waitForTimeout(400);
    const w = await views();
    t.ok(Math.abs(w[1][0] - v[1][0]) < 5 && w[0][0] !== v[0][0], 'switched off, only one chart moves');
  });

  await t.step('drawings: in one chart, in all of the layout, in all layouts', async () => {
    const count = (p = page) => p.evaluate(() => window.__chartwick.workspace.all().map((c) => c.plugin('drawings').list().length));
    const line = async (cell) => {
      await page.evaluate((i) => window.__chartwick.workspace.setActive(i), cell);
      const p = await spot(page, 'chart.empty');
      await page.mouse.move(p.x, p.y);
      await page.keyboard.press('Alt+h');
      await page.waitForTimeout(150);
    };
    await line(0);
    t.equal(await count(), [1, 0, 0, 0], 'only where it was drawn');
    await sync('drawings');
    await line(1);
    t.equal(await count(), [2, 1, 1, 1], 'in every chart of the symbol');
    await page.evaluate(() => { const w = window.__chartwick.workspace; w.setActive(3); w.setSymbol('US:AAPL'); });
    await allReady(page, 4);
    t.equal(await count(), [2, 1, 1, 0], 'another symbol has its own');
    await page.evaluate(() => { const w = window.__chartwick.workspace; w.setActive(1); const c = window.__chartwick.chart(); window.__chartwick.commands.run('drawing.sync', { chart: c, ids: [c.plugin('drawings').list()[0].id], mode: 'global' }); });
    await page.waitForTimeout(1200);
    await run(page, 'layout.new');
    await page.fill('.dialog input', 'Other');
    await page.keyboard.press('Enter');
    await allReady(page, 1);
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:TEST'));
    await ready(page);
    await page.waitForFunction(() => window.__chartwick.chart().plugin('drawings').list().length === 1);
    await t.shot(page, 'drawing-in-another-layout');
    // Back to one layout only: the others lose it.
    await page.evaluate(() => { const c = window.__chartwick.chart(); window.__chartwick.commands.run('drawing.sync', { chart: c, ids: [c.plugin('drawings').list()[0].id], mode: 'layout' }); });
    await page.waitForTimeout(1200);
    await run(page, 'layout.open', { id: 'default' });
    await allReady(page, 4);
    await page.waitForTimeout(300);
    t.equal(await count(), [1, 0, 0, 0], 'the first layout after the drawing went to the other');
  });

  await t.step('the list: by the key, found by its name, sorted, with a star', async () => {
    for (const name of ['Banks', 'Chips']) {
      await run(page, 'layout.saveAs');
      await page.fill('.dialog input', name);
      await page.keyboard.press('Enter');
      await page.waitForFunction((x) => window.__chartwick.workspace.name === x, name);
      await allReady(page, 4);
      await page.waitForTimeout(1100);
    }
    await page.mouse.move(600, 300);
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('.');
    const names = () => page.locator('.layout-row .menu-label').allTextContents();
    await page.waitForSelector('.layout-row');
    t.equal(await names(), ['Banks', 'Chips', 'Default', 'Other'], 'by name');
    await page.click('.layout-sort');
    t.equal((await names())[0], 'Chips', 'newest first');
    await page.click('.layout-row:has-text("Other") .layout-star');
    t.equal((await names())[0], 'Other', 'with a star it is at the top');
    await t.shot(page, 'list');
    await page.fill('.layout-search', 'nothing such');
    t.equal(await names(), [], 'no match');
    await page.fill('.layout-search', 'ban');
    t.equal(await names(), ['Banks'], 'found by a part of the name');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__chartwick.workspace.name === 'Banks');
    await allReady(page, 4);
  });

  await t.step('two tabs, each with a layout of its own', async () => {
    const before = await cells(page);
    const link = await page.evaluate(async () => { window.__chartwick.commands.run('layout.copyLink', { id: window.__chartwick.workspace.list().find((l) => l.name === 'Other').id }); await new Promise((r) => setTimeout(r, 200)); return navigator.clipboard.readText(); });
    const other = await page.context().newPage();
    await other.goto(link);
    await allReady(other, 1);
    t.equal(await other.evaluate(() => window.__chartwick.workspace.name), 'Other', 'the layout of the link');
    await other.evaluate(() => window.__chartwick.workspace.setSymbol('US:MSFT'));
    await allReady(other, 1);
    await other.waitForTimeout(1300);
    t.equal(await cells(page), before, 'the first tab');
    t.equal(await page.evaluate(() => window.__chartwick.workspace.name), 'Banks', 'the layout of the first tab');
    // The same layout in both: a change goes over.
    await run(other, 'layout.open', { id: await page.evaluate(() => window.__chartwick.workspace.id) });
    await allReady(other, 4);
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:NVDA'));
    await other.waitForFunction(() => window.__chartwick.workspace.all().some((c) => c.symbol === 'US:NVDA'), undefined, { timeout: 15_000 });
    await other.reload();
    await allReady(other, 4);
    // Opening a layout and choosing a symbol both save the state, each in its own tab: what each has done is there.
    await t.settled();
    const state = await until(page, async () => { const s = await (await fetch('/api/state')).json(); return s.prefs.recentSymbols?.[0] === 'US:NVDA' && s; });
    const id = await page.evaluate(() => window.__chartwick.workspace.id);
    t.equal([state.activeLayout, state.prefs.layoutRecent[0]], [id, id], 'the layout that the other tab opened');
    const want = JSON.stringify([state.activeLayout, state.prefs.layoutRecent, state.prefs.recentSymbols]);
    for (const p of [page, other]) {
      await until(p, (x) => { const { activeLayout, prefs } = window.__chartwick.store.get(); return JSON.stringify([activeLayout, prefs.layoutRecent, prefs.recentSymbols]) === x; }, want);
    }
    await other.close();
  });
}

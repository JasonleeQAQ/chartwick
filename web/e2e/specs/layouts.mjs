import { chartChecks } from '../checks.mjs';
import { DESKTOP, PHONE, ready, TABLET } from '../lib.mjs';
import { clickEvery, rightClick, spot } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const run = (page, id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
const shown = (page) => page.evaluate(() => window.__chartwick.workspace.all().map((c) => [c.symbol, c.tf]));
/** Every cell has a chart with bars. */
const allReady = (page, n) =>
  page.waitForFunction((want) => { const w = window.__chartwick?.workspace; return w && w.count === want && w.all().length === want && w.all().every((c) => c.data.length > 0); }, n, { timeout: 30_000 });
const cellBox = (page, i) => page.locator('.grid .cell').nth(i).boundingBox();
const stored = (page) => page.evaluate(async () => (await (await fetch(`/api/docs/layout/${window.__chartwick.workspace.id}`)).json()));

/** Several charts: arrangements, splitters, syncs, cell menu, storing, a second tab, the phone. */
export default async function (t) {
  const page = await t.open();

  await t.step('arrangements by their pictures', async () => {
    for (const [id, n] of [['2v', 2], ['3l', 3], ['4', 4], ['8', 8], ['16', 16]]) {
      await page.click('[data-open="arrangements"]');
      await page.click(`.arrangement[data-grid="${id}"]`);
      await allReady(page, n);
      const areas = await page.locator('.grid .cell').evaluateAll((l) => l.map((e) => { const r = e.getBoundingClientRect(); return r.width > 20 && r.height > 20; }));
      t.ok(areas.length === n && areas.every(Boolean), `${id}: ${areas.length} cells`);
      if (n === 4 || n === 16) {
        await page.waitForTimeout(500);
        const buttons = await page.locator('.paper-quick-box').evaluateAll((l) => l.filter((e) => e.offsetWidth > 0).length);
        t.equal(buttons, n === 4 ? 4 : 0, `buy and sell buttons in ${n} cells`);
        await t.shot(page, `grid-${id}`);
      }
    }
  });

  await t.step('every arrangement of the menu: as many cells as it says, side by side', async () => {
    await page.click('[data-open="arrangements"]');
    await page.locator('.arrangement-row').first().waitFor();
    const all = await page.locator('.arrangement-row').evaluateAll((rows) => rows.flatMap((r) => [...r.querySelectorAll('.arrangement')].map((b) => [b.dataset.grid, Number(r.previousElementSibling.textContent)])));
    await page.keyboard.press('Escape');
    t.ok(all.length >= 35 && all.every(([id, n]) => id && n > 0), `arrangements: ${JSON.stringify(all)}`);
    for (const [id, n] of all) {
      await page.click('[data-open="arrangements"]');
      await page.click(`.arrangement[data-grid="${id}"]`);
      await page.waitForFunction((want) => document.querySelectorAll('.grid .cell').length === want, n, { timeout: 5000 });
      const { cells, area } = await page.evaluate(() => {
        const box = (e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
        return { cells: [...document.querySelectorAll('.grid .cell')].map(box), area: box(document.querySelector('.grid')) };
      });
      const apart = (a, b) => a.x + a.w <= b.x + 1 || b.x + b.w <= a.x + 1 || a.y + a.h <= b.y + 1 || b.y + b.h <= a.y + 1;
      t.ok(cells.every((a, i) => cells.every((b, j) => i === j || apart(a, b))), `${id}: cells lie on each other`);
      const share = cells.reduce((sum, c) => sum + c.w * c.h, 0) / (area.w * area.h);
      t.ok(share > 0.9 && share <= 1.001, `${id}: the cells take ${share.toFixed(3)} of the area`);
    }
    t.save('arrangements.txt', all.map(([id, n]) => `${n}: ${id}`).join('\n'));
    await run(page, 'layout.grid', { id: '16' });
    await allReady(page, 16);
  });

  await t.step('smaller again: the active chart stays', async () => {
    await page.evaluate(() => window.__chartwick.workspace.setActive(9));
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:MSFT'));
    await run(page, 'layout.grid', { id: '4' });
    await allReady(page, 4);
    t.equal(await page.evaluate(() => window.__chartwick.chart().symbol), 'US:MSFT', 'active symbol');
  });

  await t.step('a click makes a cell active; symbol and interval go there', async () => {
    const b = await cellBox(page, 1);
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    t.ok(await page.locator('.grid .cell').nth(1).evaluate((e) => e.classList.contains('active')), 'the clicked cell is not active');
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:AAPL'));
    await page.click('.intervals [data-tf="1h"], .intervals button:has-text("1h")');
    await allReady(page, 4);
    t.equal((await shown(page))[1], ['US:AAPL', '1h'], 'second cell');
  });

  await t.step('syncs', async () => {
    const sync = async (k) => {
      await page.click('[data-open="arrangements"]');
      await page.click(`.arrangements [data-sync="${k}"]`);
      await page.keyboard.press('Escape');
    };
    await sync('interval');
    await page.waitForFunction(() => window.__chartwick.workspace.all().every((c) => c.tf === '1h'));
    const before = (await shown(page)).map(([s]) => s);
    t.ok(new Set(before).size > 1, 'different symbols before');
    await sync('symbol');
    await page.waitForFunction(() => window.__chartwick.workspace.all().every((c) => c.symbol === 'US:AAPL'));
    await run(page, 'edit.undo');
    await page.waitForFunction((l) => window.__chartwick.workspace.all().every((c, i) => c.symbol === l[i]), before);
    t.ok(!(await page.evaluate(() => window.__chartwick.workspace.sync.symbol)), 'undone with the switch, or the next symbol would go everywhere again');
    await run(page, 'edit.redo');
    await page.waitForFunction(() => window.__chartwick.workspace.sync.symbol && window.__chartwick.workspace.all().every((c) => c.symbol === 'US:AAPL'));
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:TEST'));
    await page.waitForFunction(() => window.__chartwick.workspace.all().every((c) => c.symbol === 'US:TEST'));
    await run(page, 'edit.undo');
    await page.waitForFunction(() => window.__chartwick.workspace.all().every((c) => c.symbol === 'US:AAPL'));
    await allReady(page, 4);
    await sync('symbol');
    await sync('time');
    if (!(await page.evaluate(() => window.__chartwick.workspace.sync.crosshair))) await sync('crosshair');
    const b = await cellBox(page, 0);
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + 180, b.y + b.height / 2, { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(500);
    const views = await page.evaluate(() => window.__chartwick.workspace.all().map((c) => { const v = c.visibleTimeRange(); return [v.from, v.to]; }));
    const span = views[0][1] - views[0][0];
    for (const v of views) t.ok(Math.abs(v[1] - views[0][1]) < span * 0.1, `the charts show different times: ${JSON.stringify(views)}`);
    await page.mouse.move(b.x + b.width / 3, b.y + b.height / 2);
    await page.waitForTimeout(100);
    const times = await page.evaluate(() => window.__chartwick.workspace.all().map((c) => c.crosshair?.time ?? null));
    t.ok(times[0] !== null && times.every((x) => x === times[0]), `the crosshair is not in all charts: ${times}`);
    await t.shot(page, 'synced');
    await sync('time');
    await sync('interval');
  });

  await t.step('splitters', async () => {
    const before = await cellBox(page, 0);
    const s = await page.locator('.grid .splitter').first().boundingBox();
    await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2);
    await page.mouse.down();
    const vertical = s.height > s.width;
    await page.mouse.move(s.x + (vertical ? 120 : 0) + s.width / 2, s.y + (vertical ? 0 : 90) + s.height / 2, { steps: 6 });
    await page.mouse.up();
    const after = await cellBox(page, 0);
    t.ok(after.width - before.width > 60 || after.height - before.height > 50, 'the splitter does not resize');
    await t.shot(page, 'split');
  });

  await t.step('the cell part of the chart menu', async () => {
    const seen = { clicked: [], disabled: [], failures: [] };
    const again = async (p) => {
      await run(p, 'layout.grid', { id: '4' });
      await allReady(p, 4);
    };
    const checks = Object.fromEntries(Object.entries(chartChecks).map(([id, c]) => [id, /^layout\.(single|closeCell)$/.test(id) ? { ...c, after: again } : c]));
    await run(page, 'indicator.add', { id: 'lib:ema', name: 'EMA' });
    await page.waitForFunction(() => window.__chartwick.chart().plugin('indicators').list().every((i) => window.__chartwick.chart().plugin('indicators').result(i.key)));
    const open = async () => rightClick(page, await spot(page, 'chart.empty'));
    await open();
    await t.shot(page, 'menu-cell');
    await page.keyboard.press('Escape');
    await clickEvery(t, page, 'indicator of 4', async () => rightClick(page, await spot(page, 'indicator')), checks, seen, ['indicator.toLayout']);
    await clickEvery(t, page, 'chart.empty of 4', open, checks, seen);
    t.save('clicked.txt', seen.clicked.join('\n'));
    if (seen.failures.length > 0) throw new Error(`${seen.failures.length} entries failed`);
  });

  await t.step('save as, rename, duplicate, open, delete', async () => {
    const button = () => page.click('.layout-btn');
    const name = async (text) => {
      await page.fill('.dialog input', text);
      await page.keyboard.press('Enter');
      await page.waitForSelector('.dialog', { state: 'detached' });
    };
    await button();
    await page.click('.layout-list [data-item="layout.saveAs"]');
    await name('Four charts');
    await page.waitForFunction(() => document.querySelector('.layout-btn').textContent.includes('Four charts'));
    await button();
    await page.click('.layout-list [data-item="layout.rename"]');
    await name('Four charts, renamed');
    await button();
    await page.click('.layout-list [data-item="layout.new"]');
    await name('One chart');
    await allReady(page, 1);
    await button();
    await t.shot(page, 'layout-list');
    await page.click('.layout-row:has-text("Four charts, renamed") .menu-item');
    await allReady(page, 4);
    await button();
    await page.click('.layout-row:has-text("One chart") .icon-btn.danger');
    await page.click('.dialog .btn.danger');
    await page.waitForFunction(() => window.__chartwick.workspace.list().every((l) => l.name !== 'One chart'));
    await page.keyboard.press('Escape');
  });

  await t.step('a reload brings the same charts back', async () => {
    await page.evaluate(() => window.__chartwick.workspace.setActive(2));
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('BITSTAMP:BTCUSD'));
    await allReady(page, 4);
    const before = await shown(page);
    await page.waitForTimeout(1500);
    await page.reload();
    await allReady(page, 4);
    t.equal(await shown(page), before, 'charts after the reload');
    t.ok(JSON.stringify(await stored(page)).includes('Four charts, renamed'), 'the layout is not on the server');
  });

  await t.step('a second tab follows', async () => {
    const other = await page.context().newPage();
    await other.goto(t.server.url);
    await allReady(other, 4);
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:MSFT'));
    await other.waitForFunction(() => window.__chartwick.chart().symbol === 'US:MSFT', undefined, { timeout: 15_000 });
    // An undo here takes back the interval of here, not the symbol chosen there since.
    await page.evaluate(() => window.__chartwick.workspace.setInterval('4h'));
    await other.waitForFunction(() => window.__chartwick.chart().tf === '4h', undefined, { timeout: 15_000 });
    await other.evaluate(() => window.__chartwick.workspace.setSymbol('US:NVDA'));
    await page.waitForFunction(() => window.__chartwick.chart().symbol === 'US:NVDA', undefined, { timeout: 15_000 });
    await run(page, 'edit.undo');
    await page.waitForFunction(() => window.__chartwick.chart().tf !== '4h');
    t.equal(await page.evaluate(() => window.__chartwick.chart().symbol), 'US:NVDA', 'the symbol after the undo');
    await run(other, 'chart.type.line');
    await page.waitForFunction(() => window.__chartwick.chart().type === 'line', undefined, { timeout: 15_000 });
    await other.close();
  });

  await t.step('one cell at a time on the phone', async () => {
    await page.context().close();
    const p = await t.open({ viewport: PHONE, touch: true });
    await p.waitForSelector('.cell-pager:not([hidden])');
    const visible = () => p.locator('.grid .cell').evaluateAll((l) => l.filter((e) => e.offsetWidth > 0).length);
    t.equal(await visible(), 1, 'cells on the phone');
    const first = await p.evaluate(() => window.__chartwick.workspace.indexOf(window.__chartwick.chart()));
    await p.locator('.cell-pager .icon-btn').last().tap();
    await p.waitForFunction((i) => window.__chartwick.chart() && window.__chartwick.workspace.indexOf(window.__chartwick.chart()) !== i, first);
    await ready(p);
    await p.waitForTimeout(500);
    await t.shot(p, 'phone');
    await p.context().close();
    const tab = await t.open({ viewport: TABLET, touch: true, theme: 'light' });
    await allReady(tab, 4);
    await tab.waitForTimeout(500);
    await t.shot(tab, 'tablet-light');
    t.ok(DESKTOP.width > TABLET.width);
    // The steps before it are still about a chart that is there: it comes back first.
    await tab.evaluate(() => window.__chartwick.workspace.setSymbol('US:TEST'));
    t.ok(await tab.evaluate(() => window.__chartwick.workspace.undo.canUndo), 'a step to take back');
    await run(tab, 'layout.closeCell');
    await allReady(tab, 3);
    await run(tab, 'edit.undo');
    await allReady(tab, 4);
    t.ok(await tab.evaluate(() => window.__chartwick.workspace.undo.canUndo), 'the step before the chart was closed');
  });
}

import { checks, plain, run } from '../checks-panels.mjs';
import { PHONE, until } from '../lib.mjs';
import { clickEvery, longPress } from '../menus.mjs';

// A Wednesday, 8:00 in New York: the open is an hour and a half away.
const NOW = Date.UTC(2026, 11, 16, 13, 0);
export const serverArgs = ['-tick', '0', '-now', String(NOW / 1000)];

const calm = (page) => page.waitForFunction(() => document.querySelector('.mk-grid:not(.busy) .mk-row'));
const item = (text) => `.menu-item:has(.menu-label:text-is("${text}"))`;
const api = (page, path) => page.evaluate(async (p) => (await fetch(`/api/markets/${p}`)).json(), path);
/** From the top down, whatever their order in the document is */
const cells = (page, col) => page.evaluate((c) => Array.from(document.querySelectorAll('.mk-row')).sort((a, b) => a.getAttribute('aria-rowindex') - b.getAttribute('aria-rowindex')).map((r) => r.querySelector(`[data-col="${c}"]`).textContent), col);
const screenNow = () => window.__chartwick.store.get().prefs['markets.screen'] ?? null;
const shows = (page, list) => until(page, (want) => JSON.stringify(Array.from(document.querySelectorAll('.mk-row')).sort((a, b) => a.getAttribute('aria-rowindex') - b.getAttribute('aria-rowindex')).map((r) => r.dataset.symbol).slice(0, want.length)) === JSON.stringify(want), list.slice(0, 8), { timeout: 15_000 });
const filled = (page, market) => until(page, async (m) => { const r = await (await fetch(`/api/markets/${m}?limit=1&cols=extPct`)).json(); return r.state === 'ok' && r.extended?.session === 'pre' && !r.extended.reading; }, market, { timeout: 60_000 });

/** Prices before the open in the table, the movers and the heatmap */
export default async function (t) {
  const page = await t.open();
  await run(page, 'markets.screener');
  await filled(page, 'stocks');

  await t.step('the columns, sorted by the change before the open', async () => {
    await page.click('[data-pill="columns"]');
    await page.click(item('Before and after the hours'));
    await page.waitForSelector('.mk-head [data-col="extPct"]');
    await page.click('.mk-head [data-col="extPct"] .mk-sort');
    const want = await api(page, 'stocks?cols=extPct&sort=extPct&dir=desc&limit=10');
    await shows(page, want.rows.map((r) => r.symbol));
    const { ext } = want.rows[0];
    t.equal((await cells(page, 'extPct'))[0], `+${ext.pct.toFixed(2)}%`, 'the change');
    t.ok((await cells(page, 'extVolume'))[0] !== '—', 'the volume beside it');
    t.ok(/Last trade .+ shares in this session/.test(await page.locator('.mk-row[aria-rowindex="2"] [data-col="extPct"]').getAttribute('data-tip')), 'when it was traded');
    await page.waitForSelector('.mk-status:has-text("before the open,")');
    await t.shot(page, 'columns');
  });

  await t.step('a condition, and the ready-made screens', async () => {
    await run(page, 'markets.condition', { column: 'extPct' });
    await page.click('.mk-choices .btn:has-text("≥ 1%")');
    await page.waitForSelector('[data-cond="extPct"]:has-text("Ext chg % ≥ 1%")');
    const some = await api(page, 'stocks?cols=extPct&f=extPct:1:&sort=extPct&dir=desc&limit=10');
    t.ok(some.total > 0 && some.total < some.count, `${some.total} of ${some.count}`);
    await shows(page, some.rows.map((r) => r.symbol));
    for (const [preset, query] of [['extGainers', 'f=extPct:0:&sort=extPct&dir=desc'], ['extLosers', 'f=extPct::0&sort=extPct&dir=asc'], ['extActive', 'sort=extVolume&dir=desc']]) {
      await run(page, 'markets.screen', { preset });
      await shows(page, (await api(page, `stocks?cols=extPct&${query}&limit=10`)).rows.map((r) => r.symbol));
    }
    await run(page, 'markets.reset');
  });

  await t.step('three lists of the movers, and all of one in the screener', async () => {
    await run(page, 'markets.view', { tab: 'movers' });
    const want = await api(page, 'lists?market=stocks&n=10&cols=extPct');
    for (const id of ['extGainers', 'extLosers', 'extActive']) {
      const rows = want.tops.find((x) => x.id === id).rows.map((r) => r.symbol);
      await until(page, ([list, first]) => document.querySelector(`[data-list="${list}"] .mv-row`)?.dataset.symbol === first, [id, rows[0]], { timeout: 15_000 });
    }
    await page.locator('[data-list="extGainers"]').scrollIntoViewIfNeeded();
    await t.shot(page, 'movers');
    await page.click('[data-list="extLosers"] .mv-title');
    await page.waitForSelector('.mk-head [data-col="extPct"]');
    await calm(page);
    await run(page, 'markets.reset');
  });

  await t.step('the heatmap coloured by it', async () => {
    await run(page, 'markets.view', { tab: 'heatmap' });
    await page.waitForSelector('.heat-canvas');
    const [asked] = await Promise.all([page.waitForResponse((r) => r.url().includes('cols=extPct') && r.url().includes('index=500')), run(page, 'markets.heat', { color: 'extPct' })]);
    t.ok((await asked.json()).rows.some((r) => r.ext), 'with the prices');
    await page.waitForFunction(() => !document.querySelector('.busy .heat-canvas, .heat-canvas.busy'));
    await t.shot(page, 'heatmap');
    await run(page, 'markets.heat', { color: 'pct' });
  });

  await t.step('the same of funds', async () => {
    await run(page, 'markets.funds');
    await filled(page, 'funds');
    await run(page, 'markets.columnSet', { set: 'extended' });
    await page.waitForSelector('.mk-head [data-col="extPct"]');
    await calm(page);
    t.ok((await cells(page, 'extPct')).some((x) => /%/.test(x)), 'values');
    await run(page, 'markets.screener');
    await calm(page);
  });

  await t.step('in the regular hours the page says why there are none', async () => {
    await run(page, 'markets.columnSet', { set: 'extended' });
    await calm(page);
    await page.route('**/api/markets/stocks?*', async (route) => {
      const r = await route.fetch();
      const body = await r.json();
      body.rows.forEach((x) => delete x.ext);
      if (body.extended) body.extended = { session: '' };
      await route.fulfill({ response: r, json: body });
    });
    await page.click('.mk-top [data-tip="Load again"]');
    await page.waitForSelector('.mk-notice:has-text("It is regular trading time")');
    t.ok((await cells(page, 'extPct')).every((x) => x === '—'), 'empty');
    await t.shot(page, 'regular');
    await page.unroute('**/api/markets/stocks?*');
  });

  const seen = { clicked: [], disabled: [], failures: [] };
  const own = { ...checks, 'markets.columnSet': plain(screenNow, { after: async (p) => { await run(p, 'markets.columnSet', { set: 'overview' }); await calm(p); } }) };
  const mine = (x) => x.id === 'markets.columnSet' && /Before and after|盘前盘后/.test(x.label);
  await t.step('every entry: the set in the menu of a column', async () => {
    await run(page, 'markets.columnSet', { set: 'overview' });
    await clickEvery(t, page, 'markets.header', async () => {
      await page.locator('.mk-head [data-col="price"]').click({ button: 'right' });
      await page.waitForSelector('.menu-pop');
    }, own, seen, mine);
  });
  await page.context().close();

  await t.step('on a phone, in Chinese, light, by long press', async () => {
    const zh = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await run(zh, 'markets.screener');
    // The page before was closed at once, so the server may not have its last columns.
    await run(zh, 'markets.columnSet', { set: 'overview' });
    await calm(zh);
    await clickEvery(t, zh, 'markets.header, long press', async () => {
      const b = await zh.locator('.mk-head [data-col="price"]').boundingBox();
      await longPress(zh, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
    }, own, seen, mine);
    await run(zh, 'markets.columnSet', { set: 'extended' });
    await zh.waitForSelector('.mk-head [data-col="extPct"]:has-text("盘前后涨跌幅")');
    await calm(zh);
    t.ok(await zh.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'not wider than the screen');
    await t.shot(zh, 'phone');
  });
  console.log(`    ${seen.clicked.length} entries clicked`);
  t.equal(seen.failures, [], 'entries that failed');
}

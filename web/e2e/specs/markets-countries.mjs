import { checks, plain, run } from '../checks-panels.mjs';
import { PHONE, until } from '../lib.mjs';
import { clickEvery, closeMenus, longPress } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const calm = (page) => page.waitForFunction(() => document.querySelector('.mk-grid:not(.busy) .mk-row'));
const item = (text) => `.menu-item:has(.menu-label:text-is("${text}"))`;
const api = (page, path) => page.evaluate(async (p) => (await fetch(`/api/markets/${p}`)).json(), path);
const screenNow = () => window.__chartwick.store.get().prefs['markets.screen'] ?? null;
const codes = () => Array.from(document.querySelectorAll('.mk-row'), (r) => r.dataset.symbol);
/** From the top down, whatever their order in the document is */
const cells = (page, col) => page.evaluate((c) => Array.from(document.querySelectorAll('.mk-row')).sort((a, b) => a.getAttribute('aria-rowindex') - b.getAttribute('aria-rowindex')).map((r) => r.querySelector(`[data-col="${c}"]`).textContent), col);
/** The page shows what the server says to this question. */
const same = async (t, page, query, what) => {
  const want = await api(page, `stocks?${query}&limit=10`);
  t.ok(want.total > 0 && want.total < want.count, `${what}: ${want.total} of ${want.count}`);
  await until(page, (list) => JSON.stringify(Array.from(document.querySelectorAll('.mk-row')).sort((a, b) => a.getAttribute('aria-rowindex') - b.getAttribute('aria-rowindex')).map((r) => r.dataset.symbol).slice(0, list.length)) === JSON.stringify(list), want.rows.map((r) => r.symbol).slice(0, 10), { timeout: 15_000 });
  return want;
};

/** Stocks by the country of their headquarters, the Nasdaq-100 and beta */
export default async function (t) {
  const page = await t.open();
  await run(page, 'markets.screener');
  await until(page, async () => (await (await fetch('/api/markets/stocks?limit=1')).json()).state === 'ok', undefined, { timeout: 60_000 });
  await page.click('.mk-top [data-tip="Load again"]');
  await calm(page);

  await t.step('a condition of countries, and their column', async () => {
    await page.click('[data-pill="add"]');
    await page.click(item('Country'));
    await page.waitForSelector(item('United States'));
    await t.shot(page, 'menu');
    await page.click(item('Canada'));
    await page.click(item('Israel'));
    await closeMenus(page);
    await page.waitForSelector('[data-cond="country"]:has-text("Country: Canada, Israel")');
    await run(page, 'markets.column', { column: 'country' });
    await same(t, page, 'country=CA,IL&sort=cap&dir=desc', 'two countries');
    const shown = await cells(page, 'country');
    t.ok(shown.length > 0 && shown.every((x) => x === 'Canada' || x === 'Israel'), shown.slice(0, 5).join());
    t.ok(/headquarters/.test(await page.locator('.mk-head [data-col="country"] .mk-sort').getAttribute('data-tip')), 'says what it is');
    await t.shot(page, 'countries');
    await page.click('.mk-head [data-col="country"] .mk-sort');
    await same(t, page, 'country=CA,IL&sort=country&dir=asc', 'in order');
    await page.click('[data-cond="country"] .mk-pill-x');
    await page.waitForSelector('[data-cond="country"]', { state: 'detached' });
    await run(page, 'markets.reset');
  });

  await t.step('the Nasdaq-100, in the table and as a heatmap', async () => {
    await run(page, 'markets.screen', { preset: 'largest' });
    await page.click('[data-pill="index"]');
    await page.click(item('Nasdaq-100'));
    await closeMenus(page);
    await page.waitForSelector('[data-pill="index"]:has-text("Nasdaq-100")');
    const want = await same(t, page, 'index=ndx&sort=cap&dir=desc', 'members');
    t.ok(want.total > 80 && want.total < 110, `${want.total} members`);
    await run(page, 'markets.reset');
    await run(page, 'markets.view', { tab: 'heatmap' });
    await page.waitForSelector('.heat-canvas');
    const [asked] = await Promise.all([page.waitForRequest((r) => r.url().includes('index=ndx')), run(page, 'markets.heat', { set: 'ndx' })]);
    t.ok(asked.url().includes('/api/markets/stocks'), asked.url());
    await page.waitForFunction(() => !document.querySelector('.busy .heat-canvas, .heat-canvas.busy'));
    await t.shot(page, 'heatmap');
    await run(page, 'markets.toScreener', {});
    t.equal((await page.evaluate(screenNow)).index, ['ndx'], 'the screener shows the same');
    await run(page, 'markets.heat', { set: '500' });
    await run(page, 'markets.reset');
  });

  await t.step('beta as a column and a condition', async () => {
    // The days of all stocks are read once.
    await until(page, async () => { const { technical: x } = await (await fetch('/api/markets/stocks?limit=1&cols=beta')).json(); return x?.stocks > 1000 && !x.left; }, undefined, { timeout: 300_000 });
    await run(page, 'markets.column', { column: 'beta' });
    await run(page, 'markets.condition', { column: 'beta' });
    t.ok(await page.locator('.mk-choices .btn:has-text("≥ 1.5")').count(), 'ready-made ranges');
    // The stocks of the offline server move by themselves: their betas are about 0.
    await page.locator('.mk-cond .mk-fields input').first().fill('0');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-cond="beta"]:has-text("Beta ≥ 0")');
    await same(t, page, 'f=beta:0:&sort=cap&dir=desc&cols=beta', 'high beta');
    const shown = (await cells(page, 'beta')).map(Number);
    t.ok(shown.length > 0 && shown.every((x) => x >= 0), shown.slice(0, 5).join());
    await t.shot(page, 'beta');
    await run(page, 'markets.reset');
  });

  const movers = async (p) => { await run(p, 'markets.view', { tab: 'movers' }); await p.waitForSelector('.mv-row'); };
  await t.step('the movers of one country, and all of them in the screener', async () => {
    await movers(page);
    await page.click('[data-pill="country"]');
    await page.click(item('Canada'));
    const want = await api(page, 'lists?market=stocks&n=10&country=CA');
    t.ok(want.tops[0].rows.length > 0 && want.tops[0].rows.every((r) => r.country === 'CA'), 'of Canada');
    await until(page, (s) => document.querySelector('[data-list="gainers"] .mv-row')?.dataset.symbol === s, want.tops[0].rows[0].symbol, { timeout: 15_000 });
    await t.shot(page, 'movers');
    await run(page, 'markets.showAll', { preset: 'gainers' });
    await page.waitForSelector('[data-cond="country"]:has-text("Country: Canada")');
    await run(page, 'markets.reset');
    await movers(page);
    await page.click('[data-pill="country"]');
    await page.click(item('All countries'));
    await page.waitForSelector('[data-pill="country"]:has-text("All countries")');
    await run(page, 'markets.view', { tab: 'screener' });
    await calm(page);
  });

  const seen = { clicked: [], disabled: [], failures: [] };
  const back = async (p) => { await run(p, 'markets.reset'); await calm(p); };
  const own = { ...checks, 'markets.country': plain(screenNow, { after: back }) };
  const mine = (x) => x.id === 'markets.country';
  await t.step('every entry: only the country of a row', async () => {
    await clickEvery(t, page, 'markets.stock', async () => {
      await page.locator('.mk-row').first().click({ button: 'right', position: { x: 30, y: 10 } });
      await page.waitForSelector('.menu-pop');
    }, own, seen, mine);
    const [symbol] = await page.evaluate(codes);
    t.ok(symbol, 'the table is back');
  });
  await page.context().close();

  await t.step('on a phone, in Chinese, light, by long press', async () => {
    const zh = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await run(zh, 'markets.screener');
    await calm(zh);
    await clickEvery(t, zh, 'markets.stock, long press', async () => {
      const b = await zh.locator('.mk-row').first().boundingBox();
      await longPress(zh, { x: b.x + 40, y: b.y + b.height / 2 });
    }, own, seen, mine);
    await zh.locator('[data-pill="add"]').scrollIntoViewIfNeeded();
    await zh.tap('[data-pill="add"]');
    await zh.tap(item('国家和地区'));
    await zh.waitForSelector(item('美国'));
    await t.shot(zh, 'phone-menu');
    await closeMenus(zh);
    await run(zh, 'markets.view', { tab: 'movers' });
    await zh.waitForSelector('.mv-row');
    await zh.waitForSelector('[data-pill="country"]:has-text("全部国家和地区")');
    t.ok(await zh.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'not wider than the screen');
    await t.shot(zh, 'phone-movers');
  });
  console.log(`    ${seen.clicked.length} entries clicked`);
  t.equal(seen.failures, [], 'entries that failed');
}

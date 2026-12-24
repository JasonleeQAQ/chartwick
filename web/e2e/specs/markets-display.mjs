import { checks, run } from '../checks-panels.mjs';
import { PHONE, until } from '../lib.mjs';
import { clickEvery, closeMenus, longPress } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const calm = (page) => page.waitForFunction(() => document.querySelector('.mk-grid:not(.busy) .mk-row'));
const first = '.mk-row[aria-rowindex="2"]';
const cell = (page, col) => page.locator(`${first} [data-col="${col}"]`).textContent();
const head = (page, col) => page.locator(`.mk-head [data-col="${col}"]`).textContent().then((s) => s.trim());
const item = (text) => `.menu-item:has(.menu-label:text-is("${text}"))`;
/** '3.46T' as a number */
const size = (text) => parseFloat(text.replace(/,/g, '')) * ({ K: 1e3, M: 1e6, B: 1e9, T: 1e12 }[text.at(-1)] ?? 1);
const near = (a, b) => Math.abs(a / b - 1) < 0.006;

/** What is shown of a row in the screener, and all amounts in one currency */
export default async function (t) {
  const page = await t.open();
  await run(page, 'markets.screener');
  await until(page, async () => (await (await fetch('/api/markets/stocks?limit=1')).json()).state === 'ok', undefined, { timeout: 60_000 });
  await page.click('.mk-top [data-tip="Load again"]');
  await calm(page);

  await t.step('logo, name, kind and currency are turned on and off', async () => {
    await page.click('[data-pill="display"]');
    await t.shot(page, 'menu');
    await page.click(item('Kind'));
    await page.click(item('Currency of the price'));
    await page.waitForSelector(`${first} .mk-kind:has-text("Stock · USD")`);
    t.ok(await page.locator('.menu-pop').count(), 'the menu stays');
    await t.shot(page, 'all');
    await page.click(item('Logo'));
    await page.click(item('Name'));
    await closeMenus(page);
    await page.waitForFunction(() => !document.querySelector('.mk-row .mk-name') && !document.querySelector('.mk-row .logo'));
    t.ok(await page.locator(`${first} .mk-code`).count(), 'the code always stays');
    await t.shot(page, 'code-only');
    await run(page, 'markets.display', { part: 'logo' });
    await run(page, 'markets.display', { part: 'name' });
  });

  await t.step('one currency for all amounts, the day of the rate beside it', async () => {
    const before = { price: await cell(page, 'price'), cap: await cell(page, 'cap'), pct: await cell(page, 'pct'), volume: await cell(page, 'volume') };
    await page.click('[data-pill="display"]');
    await page.hover(item('Amounts in'));
    await page.click(item('Japanese yen (JPY)'));
    await page.waitForSelector('.mk-bar [data-part="rate"]:not([hidden])');
    const { c, t: at } = await page.evaluate(async () => (await fetch('/api/bars?symbol=FX:USDJPY&tf=1D&limit=2')).json());
    const day = await page.evaluate((x) => new Date(`${new Date(x).toISOString().slice(0, 10)}T12:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric', year: new Date(x).getUTCFullYear() === new Date().getFullYear() ? undefined : 'numeric' }), at.at(-1));
    t.equal(await page.textContent('.mk-bar [data-part="rate"]'), `1 USD = ${c.at(-1).toPrecision(5)} JPY, ${day}`, 'the rate of the chart of that pair');
    t.equal([await head(page, 'price'), await head(page, 'cap'), await head(page, 'pct')], ['Price JP¥', 'Market cap JP¥', 'Chg %'], 'the heads');
    t.ok(near(size(await cell(page, 'cap')), size(before.cap) * c.at(-1)), `${before.cap} is ${await cell(page, 'cap')}`);
    t.ok(near(size(await cell(page, 'price')), size(before.price) * c.at(-1)), `${before.price} is ${await cell(page, 'price')}`);
    t.equal([await cell(page, 'pct'), await cell(page, 'volume')], [before.pct, before.volume], 'what is no amount stays');
    await page.waitForSelector(`${first} .mk-kind:has-text("Stock · JPY")`);
    await run(page, 'markets.screen', { preset: 'largest' });
    await run(page, 'markets.condition', { column: 'cap' });
    await page.waitForSelector('.mk-cond');
    await page.click('.mk-choices .btn >> nth=0');
    await page.waitForSelector('[data-cond="cap"]:has-text("Market cap $")');
    await calm(page);
    await t.shot(page, 'yen');
    await run(page, 'markets.reset');
  });

  await t.step('the file has the same currency', async () => {
    const [file] = await Promise.all([page.waitForEvent('download'), run(page, 'markets.export')]);
    const text = await (await import('node:fs/promises')).readFile(await file.path(), 'utf8');
    t.ok(text.split('\r\n')[0].includes('Market cap JP¥'), text.split('\r\n')[0]);
  });

  await t.step('without a rate the amounts stay in dollars, and that is said', async () => {
    await page.route('**/api/bars?symbol=FX%3AUSDCHF*', (r) => r.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"no"}' }));
    t.expected.push(/502/);
    await run(page, 'markets.money', { money: 'CHF' });
    await until(page, () => /No rate for CHF/.test(document.querySelector('.mk-bar [data-part="rate"]').textContent), undefined, { timeout: 15_000 });
    t.equal(await head(page, 'cap'), 'Market cap $', 'dollars');
    await run(page, 'markets.money', { money: 'EUR' });
    await page.waitForSelector('.mk-head [data-col="cap"]:has-text("€")');
  });

  await t.step('small charts and the other markets', async () => {
    await run(page, 'markets.charts');
    await page.waitForSelector('.mk-tile .mk-bars');
    t.ok(/Stock · EUR/.test(await page.locator('.mk-tile .mk-name').first().textContent()), 'on a tile');
    await t.shot(page, 'tiles');
    await run(page, 'markets.charts');
    for (const [id, want] of [['funds', 'ETF · EUR'], ['coins', 'Crypto · EUR'], ['pools', 'DEX pool · EUR']]) {
      await run(page, `markets.${id}`);
      await calm(page);
      await page.waitForSelector(`.mk-row .mk-kind:has-text("${want}")`);
      await t.shot(page, id);
    }
    await run(page, 'markets.screener');
    await calm(page);
  });

  const seen = { clicked: [], disabled: [], failures: [] };
  const own = (x) => x.id === 'markets.display' || x.id === 'markets.money';
  await t.step('every entry, in the menu of a column', () =>
    clickEvery(t, page, 'markets.header', async () => {
      await page.locator('.mk-head [data-col="cap"]').click({ button: 'right' });
      await page.waitForSelector('.menu-pop');
    }, checks, seen, own));
  await page.context().close();

  await t.step('on a phone, in Chinese, light, by long press', async () => {
    const zh = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await run(zh, 'markets.screener');
    await calm(zh);
    await zh.waitForSelector('.mk-bar [data-part="rate"]:not([hidden])');
    t.ok(await zh.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'not wider than the screen');
    await t.shot(zh, 'phone');
    await zh.tap('[data-pill="display"]');
    await t.shot(zh, 'phone-menu');
    await closeMenus(zh);
    await clickEvery(t, zh, 'markets.header, long press', async () => {
      // Another currency has just written the head anew.
      const b = await until(zh, () => { const r = document.querySelector('.mk-head [data-col="price"]')?.getBoundingClientRect(); return r?.width && { x: r.x, y: r.y, width: r.width, height: r.height }; });
      await longPress(zh, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
    }, checks, seen, own);
  });
  console.log(`    ${seen.clicked.length} entries clicked`);
  t.equal(seen.failures, [], 'entries that failed');
}

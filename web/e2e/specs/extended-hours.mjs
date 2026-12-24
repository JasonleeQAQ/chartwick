import { run } from '../chart.mjs';
import { PHONE, until } from '../lib.mjs';
import { clickItem, drawn, readMenu } from '../menus.mjs';
import { use } from '../watchlist-lib.mjs';

// Wednesday, 17:10 in New York: regular trading is over, late trading goes on.
const NOW = Date.UTC(2026, 11, 16, 22, 10);
export const serverArgs = ['-tick', '0', '-now', String(NOW / 1000)];

/** Prices outside the regular hours beside the quote, and alerts that count them in or do not. */
export default async function (t) {
  const post = (path, body) => fetch(`${t.server.url}/__fixture/${path}`, { method: 'POST', body: JSON.stringify(body) });
  const page = await t.open();
  await page.clock.setFixedTime(new Date(NOW));
  const cell = (symbol, cls, p = page) => p.locator(`.wl-row[data-symbol="${symbol}"] > .${cls}`);
  const list = async (p) => {
    await use(p, 'A:AAPL,MSFT');
    await p.evaluate(() => window.__chartwick.store.update((s) => { s.watchlists[0].sections[0].symbols.push({ symbol: 'TVC:SPX', display: 'SPX' }, { symbol: 'BITSTAMP:BTCUSD', display: 'BTCUSD' }); }));
  };
  await list(page);

  await t.step('a column with the price after the close and its change, for stocks only', async () => {
    const header = async () => {
      await page.click('.wl-cols', { button: 'right', position: { x: 60, y: 8 } });
      await page.waitForSelector('.menu-pop');
    };
    const item = (await readMenu(page, header)).find((x) => x.id === 'watchlist.column' && x.label === 'Pre/post');
    t.ok(item, 'not in the menu');
    await clickItem(page, header, item);
    await until(page, () => /\d/.test(document.querySelector('.wl-row[data-symbol="US:AAPL"] > .wl-ext')?.textContent ?? ''));
    const [price, chg] = (await cell('US:AAPL', 'wl-ext').textContent()).split(' ');
    const last = Number((await cell('US:AAPL', 'wl-price').textContent()).replace(',', ''));
    t.ok(Math.abs((Number(price) / last - 1) * 100 - Number(chg.replace('−', '-').replace('%', ''))) < 0.02, `${price} is not ${chg} from ${last}`);
    t.equal(await cell('US:AAPL', 'wl-ext').getAttribute('data-tip'), 'After hours', 'which hours');
    t.equal([await cell('TVC:SPX', 'wl-ext').textContent(), await cell('BITSTAMP:BTCUSD', 'wl-ext').textContent()], ['—', '—'], 'an index and a coin');
    await page.click('.wl-order[data-order="ext"]');
    await drawn(page);
    t.ok(await page.locator('.wl-order[data-order="ext"]').isVisible(), 'cannot be ordered by');
    t.ok(await page.evaluate(() => document.querySelector('.wl-cols').scrollLeft === document.querySelector('.wl-scroll').scrollLeft), 'the heads left the columns');
    await page.evaluate(() => window.__chartwick.commands.run('watchlist.order.reset'));
    await page.locator('.wl-scroll').evaluate((e) => (e.scrollLeft = 200));
    await drawn(page);
    t.ok(await page.evaluate(() => document.querySelector('.wl-sec-name').getBoundingClientRect().left >= document.querySelector('.wl-scroll').getBoundingClientRect().left), 'the name of the section is out of sight');
    await t.shot(page, 'column');
  });

  await page.locator('.wl-scroll').evaluate((e) => (e.scrollLeft = 0));
  await t.step('a line under the price beside the row', async () => {
    await page.hover('.wl-row[data-symbol="US:AAPL"] .wl-code');
    await page.waitForSelector('.wl-card');
    t.ok(/After hours\s*\d/.test(await page.locator('.wl-card').textContent()), 'no such line');
    await t.shot(page, 'card');
    await page.mouse.move(5, 5);
  });

  await t.step('a price after the close moves that alone, and fires only the alert that counts it in', async () => {
    const send = (method, body) =>
      page.evaluate(([m, b]) => fetch('/api/alerts', { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }).then((r) => r.json()), [method, body]);
    const before = await cell('US:AAPL', 'wl-price').textContent();
    const at = Number(before.replace(',', '')) + 40;
    for (const session of ['', 'eth']) {
      await send('POST', { name: session || 'usual', symbol: 'US:AAPL', session, trigger: 'once', conditions: [{ left: { type: 'price' }, op: 'crossing', right: { type: 'value', value: at } }] });
    }
    await page.waitForTimeout(600);
    await post('price', { symbol: 'US:AAPL', price: at + 1.5 });
    await until(page, () => fetch('/api/alerts').then((r) => r.json()).then((r) => (r.alerts ?? r).some((a) => a.triggerCount > 0)));
    await page.waitForTimeout(700);
    const all = await send('GET');
    t.equal((all.alerts ?? all).filter((a) => a.name).map((a) => [a.name, a.triggerCount ?? 0]).sort(), [['eth', 1], ['usual', 0]], 'fired');
    t.ok((await cell('US:AAPL', 'wl-ext').textContent()).startsWith((at + 1.5).toFixed(2)), 'the new price is not shown');
    t.equal(await cell('US:AAPL', 'wl-price').textContent(), before, 'the regular price moved');
  });

  await t.step('in the details of the symbol, with its menu', async () => {
    await page.evaluate(() => { window.__chartwick.workspace.setSymbol('US:AAPL'); window.__chartwick.panels.open('details'); });
    const line = page.locator('[data-panel="details"] .dt-ext:not(.dt-future)');
    await line.waitFor();
    const now = (await cell('US:AAPL', 'wl-ext').textContent()).split(' ')[0];
    t.ok(/^After hours/.test(await line.textContent()) && (await line.textContent()).includes(now), `${await line.textContent()}, the list has ${now}`);
    await line.click({ button: 'right' });
    await page.waitForSelector('.menu-pop');
    t.ok((await page.locator('.menu-item[data-item="alert.create"]').textContent()).includes(now), 'an alert at that price');
    await t.shot(page, 'details');
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__chartwick.panels.open('watchlist'));
  });

  await t.step('it goes when those hours are over', async () => {
    await page.clock.setFixedTime(new Date(NOW + 3 * 3_600_000));
    await post('clock', { advance: 3 * 3600 });
    await page.evaluate(() => window.__chartwick.commands.run('watchlist.column', { column: 'vol' }));
    await until(page, () => document.querySelector('.wl-row[data-symbol="US:AAPL"] > .wl-ext').textContent === '—');
  });

  await t.step('cards on a phone, before the open, in Chinese', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await phone.clock.setFixedTime(new Date(NOW + 15 * 3_600_000)); // 8:10
    await post('clock', { advance: 12 * 3600 });
    await phone.evaluate(() => window.__chartwick.panels.open('watchlist'));
    await phone.waitForSelector('.wl-row');
    await until(phone, () => /\d/.test(document.querySelector('.wl-row[data-symbol="US:MSFT"] > .wl-ext')?.textContent ?? ''));
    t.equal(await cell('US:MSFT', 'wl-ext', phone).getAttribute('data-tip'), '盘前', 'which hours');
    await t.shot(phone, 'phone');
    await run(phone, 'watchlist.table');
    await drawn(phone);
    await t.shot(phone, 'phone-cards');
  });
}

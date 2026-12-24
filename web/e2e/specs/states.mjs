import { start, view } from '../chart.mjs';
import { ready } from '../lib.mjs';

export const serverArgs = ['-tick', '0'];

/** What the page says and does when the connection or the data fails. */
export default async function (t) {
  // The failures are provoked, and the browser reports each of them.
  t.expected.push(/Failed to load resource/, /WebSocket/, /ERR_INTERNET_DISCONNECTED/);
  const page = await t.open();
  // The socket goes through here, so that it can be cut.
  let up = true;
  const open = new Set();
  await page.routeWebSocket(/\/ws/, (ws) => {
    if (!up) return void ws.close();
    ws.connectToServer();
    open.add(ws);
  });
  await page.reload();
  await ready(page);
  await start(page, 'US:TEST', '1m');
  const status = () => page.locator('.connection').textContent();

  await t.step('the connection is lost and comes back, with the prices of the meantime', async () => {
    await page.waitForFunction(() => /Live/.test(document.querySelector('.connection')?.textContent ?? ''));
    up = false;
    for (const ws of open) await ws.close();
    await page.waitForFunction(() => !/Live/.test(document.querySelector('.connection').textContent), undefined, { timeout: 60_000 });
    t.ok(/Offline|Reconnecting/.test(await status()), await status());
    await t.shot(page, 'offline');
    const r = await fetch(`${t.server.url}/__fixture/price`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol: 'US:TEST', price: 66.6 }) });
    t.ok(r.ok, `the fixture's price: ${r.status}`);
    t.ok(await page.evaluate(() => window.__chartwick.chart().data.last.close !== 66.6), 'the price came without a connection');
    up = true;
    await page.waitForFunction(() => /Live/.test(document.querySelector('.connection').textContent), undefined, { timeout: 60_000 });
    await page.waitForFunction(() => Math.abs(window.__chartwick.chart().data.last.close - 66.6) < 0.011, undefined, { timeout: 20_000 });
    await t.shot(page, 'back');
  });

  await t.step('an answer from before the last price, that comes after it, does not take it back', async () => {
    const last = () => page.evaluate(() => window.__chartwick.chart().data.last.close);
    const price = async (x) => {
      const r = await fetch(`${t.server.url}/__fixture/price`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol: 'US:TEST', price: x }) });
      t.ok(r.ok, `the fixture's price: ${r.status}`);
    };
    const old = await page.evaluate(async () => (await fetch('/api/bars?symbol=US%3ATEST&tf=1m&limit=500')).text());
    const newest = (url) => url.pathname === '/api/bars' && url.searchParams.get('symbol') === 'US:TEST' && url.searchParams.get('tf') === '1m' && !url.searchParams.has('before');
    let answered;
    const answer = new Promise((ok) => (answered = ok));
    await page.route(newest, async (r) => {
      const live = await page.waitForFunction(() => Math.abs(window.__chartwick.chart().data.last.close - 67.7) < 0.011).catch(() => null);
      await r.fulfill({ status: 200, contentType: 'application/json', body: old });
      answered(live !== null);
    });
    for (const ws of open) await ws.close();
    await page.waitForFunction(() => !/Live/.test(document.querySelector('.connection').textContent), undefined, { timeout: 60_000 });
    await price(67.7);
    t.ok(await answer, 'the live bar never came');
    await page.waitForTimeout(300);
    t.ok(Math.abs((await last()) - 67.7) < 0.011, `the last price is ${await last()}`);
    await page.unroute(newest);
    await price(66.6);
    await page.waitForFunction(() => Math.abs(window.__chartwick.chart().data.last.close - 66.6) < 0.011);
  });

  await t.step('bars that cannot be had: the reason in the chart, and another try', async () => {
    let refuse = true;
    await page.route('**/api/bars*', (r) => (refuse ? r.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"the source is away"}' }) : r.continue()));
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:AAPL'));
    await page.waitForSelector('.chart-error-card');
    const card = page.locator('.chart-error-card');
    t.ok((await card.innerText()).includes('AAPL'), await card.innerText());
    await t.shot(page, 'no-bars');
    await card.locator('.chart-error-retry').click();
    await page.waitForTimeout(400);
    t.equal(await card.count(), 1, 'the card stays while it fails again');
    refuse = false;
    await card.locator('.chart-error-retry').click();
    await ready(page);
    await page.waitForFunction(() => !document.querySelector('.cell-notice:not([hidden]) .chart-error-card'));
    t.ok((await view(page)).n > 100, 'bars after another try');
    await page.unroute('**/api/bars*');
  });

  await t.step('another symbol whose bars take a while: nothing of the old one can be read or used as its price', async () => {
    const chart = page.locator('.shell .chart-root');
    const box = await chart.boundingBox();
    const at = { x: box.x + box.width * 0.5, y: box.y + box.height * 0.4 };
    const look = () => page.evaluate(() => {
      const c = window.__chartwick.chart();
      const seen = (q) => Array.from(c.root.querySelectorAll(q)).some((e) => e.offsetParent && getComputedStyle(e).visibility !== 'hidden' && e.textContent.trim());
      return { symbol: c.symbol, bars: c.data.length, numbers: seen('.legend-values'), prices: seen('.paper-quick b'), cross: c.crosshair !== null, here: c.pointer.here()?.price ?? null, last: c.lastClose ?? null, axis: c.lwc.priceScale('right').width(), drawings: c.plugin('drawings').list().length };
    });
    let slow = 1500;
    await page.route('**/api/bars*', async (r) => { await new Promise((ok) => setTimeout(ok, slow)); await r.continue().catch(() => undefined); });
    await page.mouse.move(at.x, at.y);
    await page.mouse.move(at.x + 3, at.y + 3);
    const before = await look();
    t.ok(before.bars > 100 && before.numbers && before.here !== null && before.cross, JSON.stringify(before));
    const orders = () => page.evaluate(async () => JSON.stringify(await (await fetch('/api/paper/accounts')).json()));
    const had = await orders();
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:NVDA'));
    // From the first moment it is no price to work with, on the screen it is gone after a fifth of a second.
    const first = await look();
    t.equal([first.symbol, first.cross, first.here, first.last], ['US:NVDA', false, null, null], 'at once');
    await page.waitForSelector('.chart-root.stale');
    await page.mouse.move(at.x + 40, at.y + 20);
    const during = await look();
    t.equal([during.bars, during.numbers, during.prices, during.cross, during.here, during.axis], [0, false, false, false, null, before.axis], 'while it loads');
    await t.shot(page, 'other-symbol-loading');
    await page.keyboard.press('Alt+h');
    await page.locator('.paper-quick.buy').click({ timeout: 800 }).catch(() => undefined);
    await page.mouse.click(at.x + 40, at.y + 20, { button: 'right' });
    await page.waitForSelector('.context-menu');
    t.ok(!/\d+\.\d\d/.test(await page.locator('.context-menu').innerText()), 'a price in the menu');
    await page.keyboard.press('Escape');
    t.equal([(await look()).drawings, await orders()], [first.drawings, had], 'a line or an order at a price of before');
    await ready(page);
    await page.waitForFunction(() => !document.querySelector('.chart-root.late, .chart-root.stale'));
    const after = await look();
    t.ok(after.bars > 100 && after.numbers && after.last !== null, JSON.stringify(after));
    await t.shot(page, 'other-symbol-there');

    // Another interval: the scale is right, so it stays; the old bars stand back.
    await page.evaluate(() => window.__chartwick.workspace.setInterval('5m'));
    await page.waitForSelector('.chart-root.late:not(.stale)');
    await page.waitForTimeout(150);
    const pane = () => page.evaluate(() => Number(getComputedStyle(document.querySelector('.shell .chart-root .tv-lightweight-charts td:nth-child(2)')).opacity));
    const same = await look();
    t.ok(same.bars > 100 && !same.numbers && same.last !== null && (await pane()) < 0.5, JSON.stringify(same));
    await t.shot(page, 'other-interval-loading');
    await ready(page);
    await page.waitForFunction(() => !document.querySelector('.chart-root.late'));

    // An answer that comes at once: nothing blinks in between. On a busy machine it may take longer than the fifth of a
    // second after which the old bars have to go: then it is no such answer, and the next one is looked at.
    slow = 0;
    const change = (symbol) => page.evaluate(async (s) => {
      const c = window.__chartwick.chart();
      const blinks = [];
      const watch = new MutationObserver((l) => l.forEach((m) => blinks.push(m.target.className)));
      watch.observe(c.root, { attributes: true, attributeFilter: ['class'] });
      const began = performance.now();
      const there = new Promise((ok) => { const off = c.events.on('status', (x) => x.state === 'ready' && (off(), ok())); });
      window.__chartwick.workspace.setSymbol(s);
      await there;
      const ms = performance.now() - began;
      await new Promise((ok) => setTimeout(ok, 50));
      watch.disconnect();
      return { ms, blinks: blinks.filter((x) => /late|stale/.test(x)) };
    }, symbol);
    const seen = [];
    for (let i = 0; i < 10 && !seen.some((x) => x.ms < 190); i++) seen.push(await change(i % 2 ? 'US:NVDA' : 'US:TEST'));
    const quick = seen.at(-1);
    t.ok(quick.ms < 190, `no answer came at once: ${JSON.stringify(seen)}`);
    t.equal(quick.blinks, [], `it blinks, though the bars came after ${Math.round(quick.ms)} ms`);
    if ((await look()).symbol !== 'US:TEST') await change('US:TEST');
    await page.unroute('**/api/bars*');
    await page.evaluate(() => window.__chartwick.workspace.setInterval('1m'));
    await ready(page);
  });

  await t.step('bars shorter than the source has: says so and offers the finest', async () => {
    await page.route('**/api/bars*tf=3m*', (r) => r.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"no 3m bars, the finest are 5m","finest":"5m"}' }));
    await page.evaluate(() => window.__chartwick.workspace.setInterval('3m'));
    const card = page.locator('.chart-error-card');
    await page.waitForSelector('.chart-error-card:has-text("no bars of 3 minutes")');
    t.ok((await card.innerText()).includes('the finest it has are 5 minutes'), await card.innerText());
    await t.shot(page, 'no-minutes');
    await card.locator('button:has-text("Show 5 minutes")').click();
    await page.waitForFunction(() => window.__chartwick.chart().tf === '5m' && !document.querySelector('.cell-notice:not([hidden]) .chart-error-card'));
    await ready(page);
    await page.unroute('**/api/bars*tf=3m*');
    await page.evaluate(() => window.__chartwick.workspace.setInterval('1m'));
    await ready(page);
  });

  await t.step('older bars that fail are asked for again', async () => {
    let refused = 0;
    let refuse = true;
    // A request that got no answer is sent again at once, twice in the seconds after a break: all of them fail.
    await page.route('**/api/bars*before=*', (r) => (refuse ? (refused++, r.abort()) : r.continue()));
    const n = (await view(page)).n;
    await page.evaluate(() => { const ts = window.__chartwick.chart().lwc.timeScale(); ts.setVisibleLogicalRange({ from: 5, to: 100 }); });
    await page.waitForTimeout(1000);
    t.equal([(await view(page)).n, refused > 1], [n, true], 'bars after the failure');
    refuse = false;
    await page.waitForTimeout(5200);
    await page.evaluate(() => { const ts = window.__chartwick.chart().lwc.timeScale(); ts.setVisibleLogicalRange({ from: 2, to: 97 }); });
    await page.waitForFunction((x) => window.__chartwick.chart().data.length > x, n);
    await page.unroute('**/api/bars*before=*');
  });
}

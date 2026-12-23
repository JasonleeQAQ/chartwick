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
    // A request that got no answer is sent once more at once: both fail.
    await page.route('**/api/bars*before=*', (r) => (refused++ < 2 ? r.abort() : r.continue()));
    const n = (await view(page)).n;
    await page.evaluate(() => { const ts = window.__chartwick.chart().lwc.timeScale(); ts.setVisibleLogicalRange({ from: 5, to: 100 }); });
    await page.waitForTimeout(1000);
    t.equal([(await view(page)).n, refused > 0], [n, true], 'bars after the failure');
    await page.waitForTimeout(5200);
    await page.evaluate(() => { const ts = window.__chartwick.chart().lwc.timeScale(); ts.setVisibleLogicalRange({ from: 2, to: 97 }); });
    await page.waitForFunction((x) => window.__chartwick.chart().data.length > x, n);
    await page.unroute('**/api/bars*before=*');
  });
}

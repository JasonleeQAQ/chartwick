import { ready, until } from '../lib.mjs';

export const serverArgs = ['-tick', '0'];

/** What a page shows whose server asks no papers for headlines: nothing is empty, nothing is broken. */
export default async function (t) {
  const block = (id) => `[data-panel="details"] .dt-block[data-block="${id}"]`;
  let asked = 0;
  const start = async (options) => {
    const page = await t.open(options);
    await page.context().route('**/api/news?*', (r) => {
      asked++;
      return r.fulfill({ json: { symbol: new URL(r.request().url()).searchParams.get('symbol'), status: 'off', asOf: 0 } });
    });
    return page;
  };
  const show = async (page, symbol, sign) => {
    await page.evaluate((s) => { window.__chartwick.workspace.setSymbol(s); window.__chartwick.workspace.setInterval('1D'); }, symbol);
    await ready(page);
    await until(page, (sel) => document.querySelector(sel)?.textContent, block(sign), { timeout: 60_000 });
  };
  const page = await start();
  await page.evaluate(() => { window.__chartwick.panels.setSize('right', 340); window.__chartwick.panels.open('details'); });

  await t.step('details without a box for news, with the figures of the filings', async () => {
    for (const [symbol, sign] of [['US:AAPL', 'financials'], ['BITSTAMP:BTCUSD', 'coin']]) {
      const before = asked;
      await show(page, symbol, sign);
      await until(page, () => !document.querySelector('[data-panel="details"] .dt-wait'));
      t.ok(asked > before, `the page asked its server about ${symbol}`);
      t.equal(await page.locator(`${block('news')}:visible`).count(), 0, `${symbol} has no news box`);
      t.equal(await page.locator('[data-panel="details"] .dt-body:visible').evaluateAll((l) => l.filter((e) => e.textContent === '').length), 0, 'no box is empty');
    }
    await show(page, 'US:AAPL', 'financials');
    await page.locator('[data-panel="details"]').screenshot({ path: `${t.out}/details.png` });
  });

  await t.step('the filings are a page of the reports', async () => {
    const got = await page.evaluate(async () => (await fetch('/api/company/filings?symbol=US:AAPL')).json());
    t.ok(got.status === 'ok' && got.data.length > 0 && got.data.every((f) => f.url.startsWith('https://www.sec.gov/')), JSON.stringify(got).slice(0, 200));
  });

  await t.step('the overview leaves the headlines out', async () => {
    await page.evaluate(() => window.__chartwick.commands.run('markets.view', { tab: 'start' }));
    await page.waitForSelector('.wd-start');
    await until(page, () => document.querySelector('.wd-start [data-part="news"]')?.hidden);
    t.equal(await page.locator('.wd-start [data-part="news"]').isVisible(), false);
    t.ok(await page.locator('.wd-start [data-part="calendar"]').isVisible(), 'the calendar stays');
    await page.locator('.wd-start').screenshot({ path: `${t.out}/overview.png` });
  });

  await t.step('the news of a watchlist say why there are none', async () => {
    await page.evaluate(() => window.__chartwick.commands.run('markets.view', { tab: 'list' }));
    await page.locator('.wt [data-tab="news"]').click();
    await until(page, () => document.querySelector('.wt-news .empty')?.textContent.includes('CHARTWICK_NEWS=true'));
    t.equal(await page.locator('.wt-table .wt-source').textContent(), '');
  });
}

import { start } from '../chart.mjs';
import { PHONE } from '../lib.mjs';
import { use } from '../watchlist-lib.mjs';

// Christmas Eve, 13:05 in New York: shares and their indices closed five minutes ago, futures stop some time before two.
const NOW = Date.UTC(2026, 11, 24, 18, 5);
export const serverArgs = ['-tick', '0', '-now', String(NOW / 1000)];

const dot = '.legend-layer .market-dot';
/** What the legend says of the market once it has been drawn anew. */
async function says(page, symbol, at) {
  await page.clock.setFixedTime(new Date(at));
  await start(page, symbol, '5m');
  await page.waitForFunction((s) => /,/.test(document.querySelector(s)?.dataset.tip ?? ''), dot);
  return page.locator(dot).evaluate((e) => `${e.dataset.phase}: ${e.dataset.tip}`);
}

/** Holidays and short days in the browser; every moment and every kind of market is in chart/hours.test.ts. */
export default async function (t) {
  const page = await t.open();
  await page.clock.setFixedTime(new Date(NOW));
  await use(page, 'A:NVDA');
  await page.evaluate(() => window.__chartwick.store.update((s) => { s.watchlists[0].sections[0].symbols.push({ symbol: 'TVC:SPX', display: 'SPX' }, { symbol: 'CBOE:VIX', display: 'VIX' }, { symbol: 'CME:NQ', display: 'NQ' }, { symbol: 'BITSTAMP:BTCUSD', display: 'BTCUSD' }); }));

  await t.step('SPX is closed after one o’clock on Christmas Eve', async () => {
    const got = await says(page, 'TVC:SPX', NOW);
    await page.hover(dot);
    await page.waitForTimeout(700);
    await t.shot(page, 'spx');
    t.equal(got, 'closed: Market closed, opens in 3d 20h', 'five past one');
  });

  await t.step('the list says the same of each market', async () => {
    const phases = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.wl-row[data-symbol]')].map((r) => [r.dataset.symbol, r.querySelector('.market-dot')?.dataset.phase])));
    t.equal(phases, { 'US:NVDA': 'post', 'TVC:SPX': 'closed', 'CBOE:VIX': 'regular', 'CME:NQ': 'holiday', 'BITSTAMP:BTCUSD': 'regular' }, 'phases');
  });

  await t.step('a future has holiday hours without a time', async () => {
    t.equal(await says(page, 'CME:NQ', NOW), 'holiday: Holiday hours, may be closed already', 'five past one');
    await t.shot(page, 'nq');
    t.equal(await says(page, 'CME:ES', NOW - 3_600_000), 'regular: Market open, holiday hours, closes early', 'an hour before');
  });

  await t.step('Chinese, on a phone', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN' });
    t.equal(await says(phone, 'CME:NQ', NOW), 'holiday: 节日时段, 可能已收市', 'NQ');
    t.equal(await says(phone, 'TVC:SPX', NOW), 'closed: 已休市, 3d 20h 后开市', 'SPX');
    await t.shot(phone, 'phone-zh');
  });
}

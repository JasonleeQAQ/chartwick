import { readFileSync } from 'node:fs';
import { ready } from '../lib.mjs';
import { MACD } from './strategy.mjs';

// As the service runs: see cmd/chartwick/main.go. Prices tick every second.
export const serverEnv = { GOMEMLIMIT: '512MiB', GOGC: '50' };
const LIMIT = 300;
const OWN = ['lib:supertrend', 'lib:vwap', 'lib:psar'];

const run = (page, id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
const allReady = (page, n) =>
  page.waitForFunction((want) => { const l = window.__chartwick.workspace.all(); return l.length === want && l.every((c) => c.data.length > 0); }, n, { timeout: 30_000 });
/** Every indicator of every chart has its values. */
const worked = (page, n) =>
  page.waitForFunction((want) => window.__chartwick.workspace.all().every((c) => { const m = c.plugin('indicators'); const l = m.list(); return l.length >= want && l.every((i) => m.result(i.key)); }), n, { timeout: 60_000 });

/** What the server holds while one person uses it on two devices: four charts with three indicators each, the watchlist, strategies, many symbols. */
export default async function (t) {
  const mb = (key) => Number(new RegExp(`${key}:\\s+(\\d+)`).exec(readFileSync(`/proc/${t.server.pid}/status`, 'utf8'))[1]) / 1024;
  const seen = [];
  const timer = setInterval(() => { try { seen.push(mb('VmRSS')); } catch { /* ended */ } }, 250);
  const say = (name) => {
    const l = seen.splice(0).sort((a, b) => a - b);
    console.log(`    ${name}: median ${l[l.length >> 1]?.toFixed(0)} MB, at most ${l.at(-1)?.toFixed(0)} MB`);
  };
  const four = async (page, symbols, tfs, add) => {
    await run(page, 'layout.grid', { id: '4' });
    await allReady(page, 4);
    for (let i = 0; i < 4; i++) {
      await page.evaluate((k) => window.__chartwick.workspace.setActive(k), i);
      await page.evaluate(([s, tf]) => { window.__chartwick.workspace.setSymbol(s); window.__chartwick.workspace.setInterval(tf); }, [symbols[i], tfs[i]]);
      for (const id of add) await run(page, 'indicator.add', { id, name: id });
    }
    await allReady(page, 4);
    await worked(page, 3);
  };
  try {
    const page = await t.open();
    await t.step('one chart', async () => { await ready(page); await page.waitForTimeout(2000); });
    say('one chart');
    await t.step('four charts with his three indicators', async () => {
      await four(page, ['US:TEST', 'BITSTAMP:BTCUSD', 'US:NVDA', 'US:AAPL'], ['1D', '1h', '5m', '1m'], OWN);
      await t.shot(page, 'four');
      await page.waitForTimeout(8000);
    });
    say('four charts');
    const other = await t.open();
    await t.step('a second device with a layout of its own and four others', async () => {
      await other.evaluate(async () => { const w = window.__chartwick.workspace; await w.create(window.__chartwick.layoutEdits().copyOf(w.id, 'Second')); }); // with its indicators
      await allReady(other, 4);
      await four(other, ['US:MSFT', 'US:TSLA', 'US:META', 'US:SPY'], ['15m', '1D', '1h', '5m'], []);
      t.ok((await page.evaluate(() => window.__chartwick.workspace.all().map((c) => c.symbol))).includes('BITSTAMP:BTCUSD'), 'the first device keeps its layout');
      await page.waitForTimeout(8000);
      await t.shot(other, 'second');
    });
    say('two devices');
    await t.step('a strategy on every chart, and twelve symbols one after the other', async () => {
      for (let i = 0; i < 4; i++) {
        await page.evaluate((k) => window.__chartwick.workspace.setActive(k), i);
        await run(page, 'indicator.add', MACD);
      }
      await worked(page, 4);
      for (const s of ['US:AMZN', 'US:GOOG', 'US:QQQ', 'US:IWM', 'US:GLD', 'US:SLV', 'US:KO', 'US:JPM', 'US:XOM', 'US:CAT', 'US:PFE', 'US:VTI']) {
        await page.evaluate((x) => window.__chartwick.workspace.setSymbol(x), s);
        await allReady(page, 4);
        await worked(page, 4);
      }
    });
    say('strategies and twelve symbols');
    await t.shot(page, 'strategies');
    const peak = mb('VmHWM');
    console.log(`    at most since the start: ${peak.toFixed(0)} MB`);
    t.ok(peak <= LIMIT, `the server took ${peak.toFixed(0)} MB, more than ${LIMIT}`);
  } finally {
    clearInterval(timer);
  }
}

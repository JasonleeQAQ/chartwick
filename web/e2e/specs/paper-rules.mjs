/** Rules of paper trading that need a market of their own: closed hours, an account in another currency, and the forced closing. */
import { DESKTOP, ready } from '../lib.mjs';
import { account, run } from '../trade.mjs';

/** A Saturday: shares do not trade, crypto does. The clock runs; a price that was set by hand stays until the next one. */
const NOW = Date.UTC(2026, 11, 19, 12, 0) / 1000;
export const serverArgs = ['-tick', '1s', '-now', String(NOW)];

const STOCK = 'US:TEST';
const COIN = 'BITSTAMP:BTCUSD';
const near = (a, b, by) => Math.abs(a - b) <= by;

export default async function paperRules(t) {
  const page = await t.open({ viewport: DESKTOP });
  const price = async (symbol, p) => {
    const r = await fetch(`${t.server.url}/__fixture/price`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol, price: p }) });
    t.equal(r.status, 200, `the price of ${symbol}`);
  };
  const api = (method, path, body) => page.evaluate(async ([m, p, b]) => {
    const r = await fetch(`/api/paper/${p}`, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) });
    return r.json();
  }, [method, path, body]);
  const until = async (get, test, what, patience = 15_000) => {
    const end = Date.now() + patience;
    for (;;) {
      const a = await get();
      if (test(a)) return a;
      if (Date.now() > end) throw new Error(`${what}: ${JSON.stringify({ positions: a.positions, orders: a.orders, figures: a.figures, marks: a.marks })}`);
      await page.waitForTimeout(150);
    }
  };
  /** What a feed says in its first two seconds fills nothing, and it begins anew with every other list of symbols. */
  const feed = () => page.waitForTimeout(2600);
  const show = async (symbol) => {
    await page.evaluate((s) => window.__chartwick.workspace.setSymbol(s), symbol);
    await page.waitForFunction((s) => window.__chartwick.chart().symbol === s, symbol);
    await ready(page);
  };
  await ready(page);
  await run(page, 'paper.confirm');
  await price(COIN, 90000);

  await t.step('while the market is closed a market order waits, and other markets go on', async () => {
    await show(STOCK);
    await run(page, 'paper.order', { side: 'buy', type: 'market' });
    await page.waitForSelector('.paper-ticket');
    await page.locator('.paper-ticket .paper-note', { hasText: 'The market is closed' }).waitFor();
    await page.fill('.paper-ticket [data-field=qty]', '5');
    await t.shot(page, 'closed');
    await page.click('.paper-submit');
    await until(() => account(page), (a) => a.orders.length === 1, 'the order');
    const a = await account(page);
    await api('POST', `accounts/${a.id}/orders`, { symbol: COIN, side: 'buy', type: 'market', qty: 0.1 });
    const b = await until(() => account(page), (x) => x.positions[COIN], 'the coin, that trades on a Saturday');
    t.equal([b.orders.map((o) => [o.symbol, o.status]), b.positions[STOCK] ?? null], [[[STOCK, 'working']], null], 'the order for the share');
  });

  let id = '';
  const mine = async () => (await api('GET', `accounts/${id}`)).account;
  let rate = 0;
  await t.step('an account in euros: result and commission at the rate of the pair', async () => {
    const made = await api('POST', 'accounts', { name: 'Euros', currency: 'EUR', start: 100000, settings: { leverage: { crypto: 5 }, commission: { type: 'percent', value: 0.1 }, slippage: 0, extended: false } });
    id = made.account.id;
    await api('POST', `accounts/${id}/orders`, { symbol: COIN, side: 'buy', type: 'market', qty: 5 });
    const a = await until(mine, (x) => x.positions[COIN], 'the position');
    // By hand: dollars over the last close of the euro in dollars.
    const pair = await page.evaluate(async () => (await (await fetch('/api/bars?symbol=FX:EURUSD&tf=1D&limit=3')).json()).c);
    rate = a.facts[COIN].rate;
    t.ok(pair.some((c) => near(rate, 1 / c, 1e-6)), `the rate ${rate}, the pair ${pair}`);
    const avg = a.positions[COIN].avg;
    t.ok(near(a.balance, 100000 - 5 * avg * rate * 0.001, 0.01), `the balance less the commission: ${a.balance}`);
    await feed();
    await price(COIN, avg + 1000);
    const b = await until(mine, (x) => near(x.figures.equity, a.balance + 5000 * rate, 0.02), 'the gain in euros');
    t.ok(near(b.figures.used, (5 * (avg + 1000) * rate) / 5, 0.02), `the margin ${b.figures.used}`);
  });

  await t.step('below half of the margin the position is closed at the price that caused it', async () => {
    const a = await mine();
    const { avg, qty } = a.positions[COIN];
    // balance + qty·rate·(p − avg) = ½ · qty·rate·p / 5
    const by = (avg * qty * rate - a.balance) / (qty * rate * 0.9);
    t.ok(near(a.figures.liquidation[COIN], by, 0.5), `closed at ${a.figures.liquidation[COIN]}, by hand ${by}`);
    const above = Math.ceil(by) + 20;
    await price(COIN, above);
    await until(mine, (x) => x.marks[COIN].price === above, 'the price just above');
    t.ok((await mine()).positions[COIN], 'closed too early');
    const below = Math.floor(by) - 20;
    await price(COIN, below);
    const b = await until(mine, (x) => !x.positions[COIN], 'the forced closing');
    const { trades } = await api('GET', `accounts/${id}/history`);
    const last = trades.at(-1);
    t.equal([last.why, last.exit, last.qty], ['margin_call', below, qty], 'the trade');
    const left = a.balance + qty * rate * (below - avg) - qty * below * rate * 0.001;
    t.ok(near(b.balance, left, 0.02) && b.balance > 0, `what is left: ${b.balance}, by hand ${left}`);
  });

  await t.step('the order that waited fills on Monday, by a price of that day', async () => {
    const opens = Date.UTC(2026, 11, 21, 14, 30) / 1000;
    t.equal((await account(page)).orders.length, 1, 'it still waits');
    await fetch(`${t.server.url}/__fixture/clock`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ advance: opens + 600 - NOW }) });
    const a = await until(() => account(page), (x) => x.positions[STOCK], 'the fill after the opening', 90_000);
    const { fills } = await api('GET', `accounts/${a.id}/history`);
    const f = fills.find((x) => x.symbol === STOCK);
    const bars = await page.evaluate(async ([s, from]) => (await fetch(`/api/bars?symbol=${s}&tf=1m&from=${from}&limit=30`)).json(), [STOCK, opens]);
    t.ok(bars.t[0] === opens && f.t >= opens, `the opening at ${bars.t[0]}, the fill at ${f.t}`);
    t.ok(f.price >= Math.min(...bars.l) && f.price <= Math.max(...bars.h), `filled at ${f.price}, the first minutes ${Math.min(...bars.l)} to ${Math.max(...bars.h)}`);
  });
}

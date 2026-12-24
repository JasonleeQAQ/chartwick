import { run, start } from '../chart.mjs';
import { openPine } from '../checks-panels.mjs';
import { until } from '../lib.mjs';
import { report } from './strategy.mjs';

export const serverArgs = ['-tick', '0'];

const TICK = 0.01;
const SLIP = 2 * TICK;

const ORDERS = `//@version=6
strategy("Orders", overlay = true, initial_capital = 50000, default_qty_type = strategy.fixed, default_qty_value = 10, pyramiding = 2, commission_type = strategy.commission.percent, commission_value = 0.1, slippage = 2, margin_long = 50, margin_short = 50)
left = last_bar_index - bar_index
switch left
    200 => strategy.entry("A", strategy.long)
    190 => strategy.entry("B", strategy.long, qty = 5)
    185 => strategy.entry("C", strategy.long, comment = "one too many")
    180 => strategy.close("A")
    170 => strategy.close_all(comment = "all out")
if left == 160
    strategy.entry("Never", strategy.long, limit = close * 1.5)
    strategy.cancel("Never")
if left == 150
    strategy.entry("D", strategy.long)
    strategy.exit("Bracket", "D", limit = close * 1.01, stop = close * 0.99)
if left == 90
    strategy.close_all()
if left == 88
    strategy.entry("T", strategy.long)
    strategy.exit("Trail", "T", trail_points = 50, trail_offset = 30)
if left == 40
    strategy.close_all()
if left == 38
    strategy.order("Up", strategy.long, 3, stop = close * 1.005, oca_name = "pair", oca_type = strategy.oca.cancel)
    strategy.order("Down", strategy.short, 3, stop = close * 0.995, oca_name = "pair", oca_type = strategy.oca.cancel)
float profits = 0.0
float fees = 0.0
if strategy.closedtrades > 0
    for i = 0 to strategy.closedtrades - 1
        profits += strategy.closedtrades.profit(i)
        fees += strategy.closedtrades.commission(i)
plot(strategy.equity, "Equity", display = display.none)
plot(strategy.netprofit, "Net", display = display.none)
plot(strategy.openprofit, "Open", display = display.none)
plot(strategy.max_drawdown, "Drawdown", display = display.none)
plot(strategy.closedtrades, "Closed", display = display.none)
plot(strategy.wintrades, "Won", display = display.none)
plot(profits, "Profits", display = display.none)
plot(fees, "Fees", display = display.none)
plot(strategy.opentrades > 0 ? strategy.opentrades.entry_price(0) : na, "Entry", display = display.none)
plot(strategy.position_size, "Size", display = display.none)
`;

const DIRECT = `//@version=6
strategy("Direct", overlay = true)
left = last_bar_index - bar_index
if left == 100 or left == 99 or left == 98
    strategy.order("O", strategy.long, 5)
if left == 90
    strategy.entry("E", strategy.long, 5)
if left == 80
    strategy.order("S", strategy.short, 20)
`;

/** Turns from long to short every other bar, under one rule. */
const risk = (rule) => `//@version=6
strategy("Risk", overlay = true, initial_capital = 10000, default_qty_type = strategy.fixed, default_qty_value = 20)
${rule}
if bar_index % 4 == 0
    strategy.entry("L", strategy.long)
if bar_index % 4 == 2
    strategy.entry("S", strategy.short)
`;

/** The way the price is taken through a bar: first to the end that is nearer to its open. */
const path = (b) => (b.high - b.open < b.open - b.low ? [b.open, b.high, b.low, b.close] : [b.open, b.low, b.high, b.close]);
const near = (a, b, by = 1e-6) => Math.abs(a - b) <= by * Math.max(1, Math.abs(b));

/** Where a pair of prices is left first, from bar `i` on: at the price, or at the open beyond it. */
function firstOut(bars, i, up, down) {
  for (; i < bars.length; i++) {
    const [o, ...rest] = path(bars[i]);
    if (o >= up || o <= down) return { i, up: o >= up, price: o };
    for (const p of rest) {
      if (p >= up) return { i, up: true, price: up };
      if (p <= down) return { i, up: false, price: down };
    }
  }
  return null;
}

/** A stop that follows by `offset` once the price was `points` over the entry. */
function trailed(bars, i, entry, points, offset) {
  let top = -Infinity;
  for (; i < bars.length; i++) {
    for (const [k, p] of path(bars[i]).entries()) {
      const stop = top >= entry + points - 1e-9 ? top - offset : -Infinity;
      if (p <= stop) return { i, price: k === 0 ? p : stop };
      top = Math.max(top, p);
    }
  }
  return null;
}

/** strategy() and strategy.*, checked by what the page shows against its own bars. */
export default async function (t) {
  const page = await t.open();
  await start(page, 'US:TEST', '1h');
  await run(page, 'indicator.removeAll');
  await openPine(page);
  await page.waitForSelector('.pine-text .cm-content');
  /** Puts a script on the chart alone, and gives what came of it. */
  const go = async (source, name) => {
    await run(page, 'indicator.removeAll');
    await openPine(page);
    await page.evaluate(([s, n]) => window.__chartwick.pine().reset(s, n), [source, name]);
    await run(page, 'pine.run');
    await page.waitForSelector('.pine-status.ok, .pine-status.error', { state: 'attached' });
    const text = await page.locator('.pine-status-text').textContent();
    t.ok(text.startsWith('On the chart'), `${name}: ${text}`);
    return until(page, () => {
      const c = window.__chartwick.chart();
      const m = c.plugin('indicators');
      const [i] = m.list();
      const r = i && m.result(i.key);
      const bars = c.data.allSourceBars();
      if (!r?.strategy || r.t.at(-1) !== bars.at(-1)?.time) return null;
      const last = Object.fromEntries(r.plots.map((p) => [p.title, p.values.at(-1)]));
      return { last, bars: bars.filter((b) => b.time >= r.t[0]).map(({ time, open, high, low, close }) => ({ time, open, high, low, close })), ...r.strategy };
    });
  };

  await t.step('strategy(), entry, exit, close, cancel: every fill where the bars say', async () => {
    const r = await go(ORDERS, 'Orders');
    const { bars, orders, script } = r;
    const want = { initialCapital: 50000, qtyType: 'fixed', qtyValue: 10, pyramiding: 2, commissionType: 'percent', commissionValue: 0.1, slippage: 2, marginLong: 50, marginShort: 50 };
    t.equal(Object.fromEntries(Object.keys(want).map((k) => [k, script[k]])), want, 'what strategy() declares');

    const at = (left) => bars.length - 1 - left;
    const fills = [];
    const fill = (i, side, qty, price) => fills.push({ t: bars[i].time, side, qty, price: price + (side === 'buy' ? SLIP : -SLIP) });
    const market = (left, side, qty) => fill(at(left) + 1, side, qty, bars[at(left) + 1].open);
    market(200, 'buy', 10);
    market(190, 'buy', 5);
    market(180, 'sell', 10);
    market(170, 'sell', 5);
    market(150, 'buy', 10);
    const c = bars[at(150)].close;
    const bracket = firstOut(bars, at(150) + 1, c * 1.01, c * 0.99);
    if (bracket && bracket.i <= at(90)) fills.push({ t: bars[bracket.i].time, side: 'sell', qty: 10, price: bracket.up ? bracket.price : bracket.price - SLIP });
    else market(90, 'sell', 10);
    market(88, 'buy', 10);
    const trail = trailed(bars, at(88) + 1, fills.at(-1).price, 50 * TICK, 30 * TICK);
    if (trail && trail.i <= at(40)) fill(trail.i, 'sell', 10, trail.price);
    else market(40, 'sell', 10);
    const d = bars[at(38)].close;
    const pair = firstOut(bars, at(38) + 1, d * 1.005, d * 0.995);
    if (pair) fill(pair.i, pair.up ? 'buy' : 'sell', 3, pair.price);

    const got = orders.map(({ t: time, side, qty, price }) => ({ t: time, side, qty, price }));
    t.equal(got.map((o) => [o.t, o.side, o.qty]), fills.map((o) => [o.t, o.side, o.qty]), 'the fills');
    // An order's price is kept to the tick.
    fills.forEach((o, i) => t.ok(Math.abs(o.price - got[i].price) <= TICK + 1e-9, `fill ${i}: ${got[i].price}, by the bars ${o.price}`));
    console.log(`    bracket ${JSON.stringify(bracket)}, trail ${JSON.stringify(trail)}, pair ${JSON.stringify(pair)}`);
    t.ok(!JSON.stringify(orders).includes('Never') && !JSON.stringify(orders).includes('one too many'), 'an order that was cancelled or not allowed is there');

    // The figures a script reads are those of the report, and those of its fills.
    const { last, summary } = r;
    const all = orders.reduce((sum, o) => ({ cash: sum.cash + (o.side === 'sell' ? 1 : -1) * o.qty * o.price - 0.001 * o.qty * o.price, size: sum.size + (o.side === 'buy' ? 1 : -1) * o.qty }), { cash: 0, size: 0 });
    t.ok(near(last.Equity, 50000 + all.cash + all.size * bars.at(-1).close), `equity ${last.Equity}, by the fills ${50000 + all.cash + all.size * bars.at(-1).close}`);
    t.equal([last.Size, last.Closed, last.Won], [all.size, summary.trades, summary.wins], 'size, closed and won trades');
    // To a script the fee of an open entry is lost already; the report counts it to the open trade.
    const paid = pair ? 0.001 * orders.at(-1).qty * orders.at(-1).price : 0;
    for (const [a, b] of [[last.Net, summary.netProfit - paid], [last.Equity, summary.equity], [last.Open, summary.openPnl + paid], [last.Drawdown, summary.maxDrawdown], [last.Profits, summary.netProfit]]) t.ok(near(a, b), `${a} in the script, ${b} in the report`);
    const closed = orders.slice(0, pair ? -1 : undefined).reduce((sum, o) => sum + 0.001 * o.qty * o.price, 0);
    t.ok(near(last.Fees, closed), `fees ${last.Fees}, by the fills ${closed}`);
    if (pair) t.ok(near(last.Entry, orders.at(-1).price), 'the open trade');

    await page.click('.pine-result');
    await report(page);
    await t.shot(page, 'orders');
    await page.click('[data-panel="tester"] .st-tabs [data-tab="trades"]');
    await t.shot(page, 'trades');
  });

  await t.step('strategy.order takes no notice of pyramiding, and turns the position over', async () => {
    const { orders } = await go(DIRECT, 'Direct');
    t.equal(orders.map((o) => [o.side, o.qty, o.pos]), [['buy', 5, 5], ['buy', 5, 10], ['buy', 5, 15], ['sell', 20, -5]], 'orders');
  });

  await t.step('the six rules of strategy.risk', async () => {
    const day = (o) => new Date(o.t * 1000).toISOString().slice(0, 10);
    const most = (orders) => Math.max(...Object.values(orders.reduce((n, o) => ({ ...n, [day(o)]: (n[day(o)] ?? 0) + 1 }), {})));
    const free = (await go(risk(''), 'Free')).orders;
    t.ok(free.length > 100 && most(free) > 2 && free.some((o) => o.pos === -20) && free.some((o) => o.pos === 20), `without a rule: ${free.length} orders, ${most(free)} on a day`);
    const under = async (rule) => (await go(risk(`strategy.risk.${rule}`), rule.split('(')[0])).orders;

    const long = await under('allow_entry_in(strategy.direction.long)');
    t.ok(long.length > 50 && long.every((o) => o.pos === 0 || o.pos === 20), 'allow_entry_in: a short position');
    const small = await under('max_position_size(12)');
    t.ok(small.length > 50 && small.every((o) => Math.abs(o.pos) <= 12), 'max_position_size: more than 12');
    const few = await under('max_intraday_filled_orders(2)');
    t.ok(few.length > 50 && few.length < free.length && most(few) <= 3, `max_intraday_filled_orders: ${most(few)} on a day`);
    const loss = await under('max_intraday_loss(5, strategy.cash)');
    const stops = loss.flatMap((o, i) => (o.pos === 0 ? [i] : []));
    t.ok(stops.length > 5 && stops.every((i) => i === loss.length - 1 || day(loss[i + 1]) > day(loss[i])), 'max_intraday_loss: an order later on a day that was stopped');
    t.ok(new Set(loss.map(day)).size > stops.length / 2 && stops[0] < loss.length / 2, 'max_intraday_loss: no trading on the days after');
    for (const rule of ['max_drawdown(50, strategy.cash)', 'max_cons_loss_days(2)']) {
      const ends = await under(rule);
      t.ok(ends.length > 0 && ends.length < free.length / 2 && ends.at(-1).pos === 0, `${rule}: ${ends.length} orders, the last leaves ${ends.at(-1)?.pos}`);
    }
    console.log(`    orders: free ${free.length}, long ${long.length}, size ${small.length}, filled ${few.length} (${most(few)} a day), loss ${loss.length}`);
    await t.shot(page, 'risk');
  });
}

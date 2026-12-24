import { DESKTOP, ready } from '../lib.mjs';
import { account, menuAt, menuItem, run, spot } from '../trade.mjs';

export const serverArgs = ['-tick', '100ms'];

const SYM = 'US:TEST';
const cut = (page) => page.evaluate(() => window.__chartwick.chart().replay?.time ?? null);
const step = async (page) => {
  const was = await cut(page);
  await run(page, 'replay.step');
  await page.waitForFunction((x) => window.__chartwick.chart().replay.time !== x, was);
};
const until = async (page, test, what) => {
  const end = Date.now() + 10_000;
  for (;;) {
    const a = await account(page, 'replay');
    if (a && test(a)) return a;
    if (Date.now() > end) throw new Error(`${what}: ${JSON.stringify(a && { positions: a.positions, orders: a.orders, clock: a.clock })}`);
    await page.waitForTimeout(100);
  }
};
const begin = (page, back) =>
  page.evaluate((b) => {
    const c = window.__chartwick.chart();
    window.__chartwick.commands.run('replay.fromHere', { chart: c, time: c.data.bars.at(-1 - b).time });
  }, back);

export default async function (t) {
  const page = await t.open({ viewport: DESKTOP });
  await page.evaluate((s) => {
    window.__chartwick.workspace.setSymbol(s);
    window.__chartwick.workspace.setInterval('5m');
  }, SYM);
  await page.waitForFunction((s) => window.__chartwick.chart().symbol === s && window.__chartwick.chart().tf === '5m', SYM);
  await ready(page);
  await run(page, 'paper.confirm');
  await begin(page, 200);
  await page.waitForFunction(() => window.__chartwick.chart().replay);

  await t.step('an order in the replay goes to an account of its own', async () => {
    await page.click('.paper-quick.buy');
    const a = await until(page, (x) => x.positions[SYM]?.qty === 1, 'the position');
    const bar = await page.evaluate(() => window.__chartwick.chart().data.allSourceBars().at(-1));
    t.equal(a.positions[SYM].avg, bar.close, 'the price is the last close shown');
    t.equal(Object.keys((await account(page)).positions), [], 'the live account');
    await page.waitForSelector('.paper-line.position');
  });

  await t.step('its orders fill only when the replay reaches their price', async () => {
    const real = await page.evaluate(async ([s, from]) => (await fetch(`/api/bars?symbol=${s}&tf=5m&from=${from}&limit=60`)).json(), [SYM, await cut(page)]);
    const entry = (await account(page, 'replay')).positions[SYM].avg;
    // A target the coming bars reach, but not the first of them.
    const i = real.h.findIndex((h, k) => k >= 3 && h > Math.max(entry, ...real.h.slice(0, k)) + 0.02);
    t.ok(i > 0, 'the fixture has no rise to sell into');
    const target = Number((real.h[i] - 0.01).toFixed(2));
    const c = await page.evaluate((p) => {
      const b = document.querySelector('.paper-line.position [data-action=tp]').getBoundingClientRect();
      const root = window.__chartwick.chart().root.getBoundingClientRect();
      return { x: b.x + 5, y: b.y + 10, to: root.top + window.__chartwick.chart().mainSeries().priceToCoordinate(p) };
    }, target);
    await page.mouse.move(c.x, c.y);
    await page.mouse.down();
    await page.mouse.move(c.x, c.to - 6, { steps: 4 });
    await page.mouse.move(c.x, c.to, { steps: 2 });
    await page.mouse.up();
    let a = await until(page, (x) => x.orders.some((o) => o.role === 'tp'), 'the target');
    const limit = a.orders[0].limit;
    const hit = real.h.findIndex((h) => h >= limit);
    t.ok(hit > 0, `the target ${limit} is never reached`);
    for (let k = 0; k < hit; k++) await step(page);
    await page.waitForTimeout(300);
    a = await account(page, 'replay');
    t.ok(a.positions[SYM], 'filled too early');
    await t.shot(page, 'before');
    await step(page);
    a = await until(page, (x) => !x.positions[SYM], 'the fill');
    const { trades } = await page.evaluate(async (id) => (await fetch(`/api/paper/accounts/${id}/history`)).json(), a.id);
    t.equal([trades.length, trades[0].why, trades[0].exit, trades[0].exitTime], [1, 'tp', Math.max(limit, real.o[hit]), real.t[hit]], 'the trade');
    await page.waitForFunction(() => window.__chartwick.chart().plugin('paper-marks').list().length === 2);
    await t.shot(page, 'filled');
  });

  await t.step('menus in the replay: orders at a price, alerts are off, jump here', async () => {
    await menuAt(page, await spot(page, { back: 20, dy: 160 }));
    await t.shot(page, 'menu');
    t.ok(await page.locator('.menu [data-item="alert.create"]').first().isDisabled(), 'an alert can be made at a price of the past');
    await menuItem(page, 'paper.at').click();
    await until(page, (x) => x.orders.length === 1, 'the order');
    await page.evaluate(() => window.__chartwick.commands.run('panel.paper'));
    await page.waitForSelector('.paper-panel');
    t.ok(/Replay account/.test(await page.textContent('.paper-head')), 'the panel shows another account');
    await page.click('.paper-tabs [data-tab=history]');
    await page.waitForSelector('.paper-panel tbody tr[data-key]');
    await t.shot(page, 'panel');
    await page.evaluate(() => window.__chartwick.commands.run('panel.paper'));
  });

  await t.step('fast play fills orders on the way', async () => {
    await run(page, 'replay.speed', { n: 10 });
    await page.fill('.paper-quick-qty', '5'); // more than the order that waits
    await page.keyboard.press('Tab');
    await page.click('.paper-quick.sell');
    await until(page, (x) => x.positions[SYM], 'the short position');
    const was = await cut(page);
    await run(page, 'replay.play');
    await page.waitForFunction((x) => window.__chartwick.chart().replay.time > x + 30 * 300, was);
    await run(page, 'replay.play');
    const now = await cut(page);
    const a = await until(page, (x) => x.clock >= now, 'the clock of the account');
    const close = await page.evaluate(() => window.__chartwick.chart().data.allSourceBars().at(-1).close);
    t.equal(a.marks[SYM].price, close, 'the last price of the account');
  });

  await t.step('a jump forward fills orders by the bars it goes over, at the first that reaches them', async () => {
    const from = await cut(page);
    const real = await page.evaluate(async ([s, x]) => (await fetch(`/api/bars?symbol=${s}&tf=5m&from=${x}&limit=500`)).json(), [SYM, from]);
    // The jump ends some 40 bars before the last one.
    const over = real.t.length - 40;
    const now = await page.evaluate(() => window.__chartwick.chart().data.allSourceBars().at(-1).close);
    const i = real.l.findIndex((l, k) => k >= 3 && k < over && l < Math.min(now, ...real.l.slice(0, k)) - 0.02);
    t.ok(i > 0, 'the fixture has no fall to buy into');
    const limit = Number((real.l[i] + 0.01).toFixed(2));
    const a = await account(page, 'replay');
    const id = await page.evaluate(async ([acc, symbol, p]) => {
      const r = await fetch(`/api/paper/accounts/${acc}/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol, side: 'buy', type: 'limit', qty: 2, limit: p }) });
      return (await r.json()).order.id;
    }, [a.id, SYM, limit]);
    await until(page, (x) => x.orders.some((o) => o.id === id), 'the order');
    // By the time: the chart holds no bars after the present.
    await run(page, 'replay.fromHere', { time: real.t[over] });
    await page.waitForFunction((x) => window.__chartwick.chart().replay.time > x, from);
    await until(page, (x) => !x.orders.some((o) => o.id === id), 'the fill on the way');
    const { fills } = await page.evaluate(async (x) => (await fetch(`/api/paper/accounts/${x}/history`)).json(), a.id);
    const f = fills.find((x) => x.orderId === id);
    const hit = real.l.findIndex((l) => l <= limit);
    t.equal([f.t, f.price], [real.t[hit], Math.min(limit, real.o[hit])], 'time and price of the fill');
  });

  await t.step('going back starts the account over, the end shows the result', async () => {
    const back = () => begin(page, 25);
    await back();
    await page.waitForSelector('.dialog');
    await page.locator('.dialog .btn').first().click();
    const was = await cut(page);
    await page.waitForTimeout(200);
    t.equal(await cut(page), was, 'the replay moved although it was not to');
    await run(page, 'replay.exit');
    await page.waitForSelector('.paper-result');
    await t.shot(page, 'result');
    const [file] = await Promise.all([page.waitForEvent('download'), page.locator('.paper-result .dialog-foot .btn').first().click()]);
    t.ok(file.suggestedFilename().startsWith('replay-'), 'no export');
    await page.locator('.paper-result .dialog-foot .btn').nth(1).click();
    t.equal(await cut(page), was, 'cancelling ended the replay');
    await back();
    await page.locator('.dialog .btn').last().click();
    await page.waitForFunction((x) => window.__chartwick.chart().replay.time !== x, was);
    await until(page, (x) => x.orders.length === 0 && Object.keys(x.positions).length === 0 && !x.clock, 'the reset account');
    await run(page, 'replay.exit');
    await page.waitForFunction(() => !window.__chartwick.chart().replay);
  });
}

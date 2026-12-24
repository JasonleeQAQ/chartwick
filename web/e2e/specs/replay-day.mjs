// A day of practice with the replay and its trades: what must not get lost, and what the numbers must say.
import { DESKTOP, PHONE, ready } from '../lib.mjs';
import { run } from '../trade.mjs';

export const serverArgs = ['-tick', '100ms'];

const SYM = 'US:TEST';
const OTHER = 'US:AAPL';
const state = (page) => page.evaluate(() => JSON.parse(sessionStorage.getItem('chartwick.replay')));
const cut = (page) => page.evaluate(() => window.__chartwick.chart().replay?.time ?? null);
/** The account of the replay in this page, as the server has it */
const own = async (page) => {
  const { account } = (await state(page)) ?? {};
  return page.evaluate(async (id) => (await (await fetch('/api/paper/accounts')).json()).accounts.find((a) => a.id === id) ?? null, account);
};
const until = async (page, test, what, ms = 10_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const a = await own(page);
    if (a && test(a)) return a;
    if (Date.now() > end) throw new Error(`${what}: ${JSON.stringify(a && { positions: a.positions, orders: a.orders, clock: a.clock, checked: a.checked })}`);
    await page.waitForTimeout(100);
  }
};
const show = async (page, symbol, tf) => {
  await page.evaluate(([s, i]) => window.__chartwick.chart().switchTo({ symbol: s, tf: i }), [symbol, tf]);
  await page.waitForFunction(([s, i]) => ((c) => c.symbol === s && c.tf === i && c.data.length > 0)(window.__chartwick.chart()), [symbol, tf]);
};
const begin = async (page, back) => {
  await page.evaluate((b) => ((c) => window.__chartwick.commands.run('replay.fromHere', { chart: c, time: c.data.bars.at(-1 - b).time }))(window.__chartwick.chart()), back);
  // Started, and the bars after it are gone from the chart
  await page.waitForFunction(() => ((c) => c.replay && c.data.allSourceBars().at(-1)?.time < c.replay.time)(window.__chartwick.chart()));
};
const step = async (page, id = 'replay.step') => {
  const was = await cut(page);
  await run(page, id);
  await page.waitForFunction((x) => window.__chartwick.chart().replay.time !== x, was);
};
const bars = (page, symbol, tf, from, limit = 500) => page.evaluate(async ([s, i, f, n]) => (await fetch(`/api/bars?symbol=${s}&tf=${i}&from=${f}&limit=${n}`)).json(), [symbol, tf, from, limit]);
const post = (page, path, body) => page.evaluate(async ([p, b]) => (await fetch(`/api/paper/accounts/${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) })).json(), [path, body]);
const last = (page) => page.evaluate(() => window.__chartwick.chart().data.allSourceBars().at(-1));
const strip = (page) => page.textContent('.replay-time');
/** Leaves the replay without the question about its result */
const leave = async (page) => {
  await run(page, 'replay.exit');
  await page.waitForFunction(() => !window.__chartwick.chart().replay || document.querySelector('.paper-result'));
  if (await page.locator('.paper-result').count()) await page.locator('.paper-result .btn.primary').click();
  await page.waitForFunction(() => !window.__chartwick.chart().replay);
};

export default async function (t) {
  const page = await t.open({ viewport: DESKTOP });
  await show(page, SYM, '5m');
  await ready(page);
  await run(page, 'paper.confirm');

  await t.step('a stop holds when the interval gets longer inside a bar', async () => {
    await begin(page, 250);
    await until(page, () => true, 'an account of its own');
    // Into the middle of an hour that falls below what was paid
    const real = await bars(page, SYM, '5m', await cut(page), 300);
    const k = real.l.findIndex((l, i) => i > 2 && real.t[i] % 3600 === 1800 + 600 && Math.min(...real.l.slice(i, i + 9)) < real.c[i - 1] - 0.05);
    t.ok(k > 0, 'the fixture has no hour like that');
    await run(page, 'replay.fromHere', { time: real.t[k - 1] });
    await page.waitForFunction((x) => window.__chartwick.chart().replay.time === x, real.t[k]);
    await page.click('.paper-quick.buy');
    const a = await until(page, (x) => x.positions[SYM], 'the position');
    const sl = Number((Math.min(...real.l.slice(k, k + 9)) + 0.01).toFixed(2));
    await post(page, `${a.id}/protect`, { symbol: SYM, levels: [{ percent: 100, sl }] });
    await until(page, (x) => x.orders.some((o) => o.role === 'sl'), 'the stop');
    await show(page, SYM, '1h');
    await step(page);
    await until(page, (x) => !x.positions[SYM], 'the stop in the rest of the hour');
    await leave(page);
    await show(page, SYM, '5m');
  });

  await t.step('an order just after a jump, or on a symbol that is still coming, meets the price of its own time and symbol', async () => {
    await begin(page, 250);
    await until(page, () => true, 'an account of its own');
    // Every answer with bars comes late, as from far away.
    const slow = async (r) => {
      await new Promise((k) => setTimeout(k, 700));
      await r.continue().catch(() => undefined);
    };
    await page.route('**/api/bars?*', slow);
    const real = await bars(page, SYM, '5m', await cut(page), 300);
    await run(page, 'replay.fromHere', { time: real.t[120] });
    await page.waitForFunction((x) => window.__chartwick.chart().replay.time === x, real.t[121]);
    await page.evaluate(() => document.querySelector('.paper-quick.buy').click());
    const a = await until(page, (x) => x.positions[SYM], 'the position');
    t.equal(a.positions[SYM].avg, real.c[120], 'the price after the jump');
    await page.evaluate((s) => void window.__chartwick.chart().switchTo({ symbol: s }), OTHER);
    await page.evaluate(() => document.querySelector('.paper-quick.buy').click());
    // The button may wait for the bars; whatever it does, it does not sell this symbol at the price of the other.
    await show(page, OTHER, '5m');
    await page.unroute('**/api/bars?*', slow);
    await page.waitForTimeout(500);
    if (!(await own(page)).positions[OTHER]) await page.click('.paper-quick.buy');
    const b = await until(page, (x) => x.positions[OTHER], 'the second position');
    t.equal(b.positions[OTHER].qty, 1, 'shares');
    t.equal(b.positions[OTHER].avg, (await last(page)).close, 'the price of the other symbol');
    await leave(page);
    await show(page, SYM, '5m');
  });

  let kept;
  await t.step('a stop holds while the chart shows another symbol', async () => {
    await begin(page, 250);
    await until(page, () => true, 'an account of its own');
    await page.click('.paper-quick.buy');
    const a = await until(page, (x) => x.positions[SYM]?.qty === 1, 'the position');
    const from = await cut(page);
    const real = await bars(page, SYM, '5m', from, 200);
    const { avg } = a.positions[SYM];
    const i = real.l.findIndex((l, k) => k >= 2 && l < Math.min(avg, ...real.l.slice(0, k)) - 0.02);
    t.ok(i > 0 && i < 120, `the fixture has no fall to stop at (${i})`);
    const sl = Number((real.l[i] + 0.01).toFixed(2));
    await post(page, `${a.id}/protect`, { symbol: SYM, levels: [{ percent: 100, sl }] });
    await until(page, (x) => x.orders.some((o) => o.role === 'sl'), 'the stop');
    await show(page, OTHER, '5m');
    for (let k = 0; k < i + 2; k++) await step(page);
    await until(page, (x) => !x.positions[SYM], 'the stop');
    const { trades } = await page.evaluate(async (id) => (await fetch(`/api/paper/accounts/${id}/history`)).json(), a.id);
    t.equal([trades[0].why, trades[0].exitTime], ['sl', real.t[real.l.findIndex((l) => l <= sl)]], 'the trade');
  });

  await t.step('while it plays the place is stored, and the last replay goes on with its trades', async () => {
    await show(page, SYM, '5m');
    await page.click('.paper-quick.buy');
    kept = await until(page, (x) => x.positions[SYM]?.qty === 1, 'the position');
    const doc = () => page.evaluate(async () => (await fetch('/api/docs/misc/replay')).json().catch(() => null));
    const was = await cut(page);
    await run(page, 'replay.speed', { n: 3 });
    await run(page, 'replay.play');
    // Nobody pauses it meanwhile: a tab may be closed at any time.
    const end = Date.now() + 12_000;
    while (!((await doc())?.data?.time > was + 600)) {
      if (Date.now() > end) throw new Error(`the stored place stayed at ${(await doc())?.data?.time}, the replay is at ${await cut(page)}`);
      await page.waitForTimeout(200);
    }
    await run(page, 'replay.play');
    await leave(page);
    const again = await own(page);
    t.equal(again, null, 'a replay that has ended has no account');
    await run(page, 'replay.last');
    await page.waitForFunction(() => window.__chartwick.chart().replay);
    const a = await until(page, (x) => x.id === kept.id, 'the account it had');
    t.equal(a.positions[SYM]?.qty, 1, 'the position after going on');
    t.ok((await cut(page)) >= a.clock, 'the replay lies before its own trades');
    await page.waitForSelector('.paper-line.position');
  });

  await t.step('a replay in another tab leaves these trades alone', async () => {
    const second = await t.open({ viewport: DESKTOP });
    await show(second, SYM, '5m');
    await begin(second, 100);
    const b = await until(second, () => true, 'its account');
    t.ok(b.id !== kept.id, 'both trade with one account');
    t.equal((await own(page)).positions[SYM]?.qty, 1, 'the position in the first tab');
    await second.close();
  });

  await t.step('one step back', async () => {
    await leave(page);
    await begin(page, 60);
    const [time, bar] = [await cut(page), await last(page)];
    await step(page);
    await step(page);
    await page.keyboard.press('Shift+ArrowLeft');
    await page.waitForFunction((x) => window.__chartwick.chart().replay.time === x + 300, time).catch(async () => {
      throw new Error(`after a step back it is ${(await cut(page)) - time} s on; ${await page.evaluate(() => [document.hasFocus(), document.activeElement?.className, ...[...document.querySelectorAll('.toast, .dialog')].map((e) => e.textContent)].join(' | '))}`);
    });
    await step(page, 'replay.back');
    await page.waitForFunction((x) => window.__chartwick.chart().data.allSourceBars().at(-1).time === x, bar.time);
    t.equal([await cut(page), await last(page)], [time, bar], 'the replay after two steps on and two back');
  });

  await t.step('an interval without bars that long ago: the chart keeps the one it had', async () => {
    await leave(page);
    await show(page, SYM, '1D');
    const early = await page.evaluate(() => window.__chartwick.chart().data.bars[60].time);
    await run(page, 'replay.fromHere', { time: early });
    await page.waitForFunction(() => window.__chartwick.chart().replay);
    await page.evaluate(() => window.__chartwick.workspace.setInterval('1m'));
    await page.waitForSelector('.toast');
    await page.waitForFunction(() => ((c) => c.tf === '1D' && c.data.length > 0)(window.__chartwick.chart()));
    await t.shot(page, 'kept-interval');
    await leave(page);
  });

  await t.step('days: the strip says the day of the last bar, and a day that is not over is whole again after a reload', async () => {
    await begin(page, 6);
    for (let i = 0; i < 4; i++) {
      const day = await page.evaluate(() => ((c) => c.formatTime(c.data.allSourceBars().at(-1).time))(window.__chartwick.chart()));
      t.equal(await strip(page), day, 'the day on the strip');
      await step(page);
    }
    await run(page, 'replay.interval', { grain: '5m' });
    for (let i = 0; i < 12; i++) await step(page);
    t.ok(/\d\d:\d\d/.test(await strip(page)), `inside a day the strip has no time: ${await strip(page)}`);
    const [was, told] = [await last(page), await strip(page)];
    await page.reload();
    await ready(page);
    await page.waitForFunction((x) => window.__chartwick.chart().data.allSourceBars().at(-1)?.volume === x, was.volume);
    t.equal([await last(page), await strip(page)], [was, told], 'the open day and the strip after a reload');
    await t.shot(page, 'open-day');
  });

  await t.step('all charts: a step suits the shortest interval, and the start is shown on each', async () => {
    await leave(page);
    t.equal(await page.locator('.replay-bar [data-command="replay.all"]').count(), 0, 'a choice between one chart');
    await run(page, 'layout.grid', { id: '2h' });
    await page.waitForFunction(() => window.__chartwick.workspace.all().length === 2 && window.__chartwick.workspace.all().every((c) => c.data.length > 0));
    await page.evaluate(async (s) => {
      const [a, b] = window.__chartwick.workspace.all();
      await a.switchTo({ symbol: s, tf: '1h' });
      await b.switchTo({ symbol: s, tf: '15m' });
    }, SYM);
    await run(page, 'replay.pick');
    await page.waitForSelector('.replay-bar');
    await page.click('.replay-bar [data-command="replay.all"]');
    const box = await page.evaluate(() => ((r) => ({ x: r.x + r.width * 0.6, y: r.y + 200 }))(window.__chartwick.workspace.all()[0].root.getBoundingClientRect()));
    await page.mouse.move(box.x, box.y);
    await page.waitForFunction(() => [...document.querySelectorAll('.replay-pick')].filter((e) => !e.hidden).length === 2);
    await t.shot(page, 'pick-all');
    await page.mouse.click(box.x, box.y);
    await page.waitForFunction(() => window.__chartwick.workspace.all().every((c) => c.replay));
    const was = await cut(page);
    await step(page);
    t.equal((await cut(page)) - was, 900, 'seconds of a step of an hour beside 15 minutes');
    await t.shot(page, 'all');
    await run(page, 'replay.exit');
  });

  await t.step('the order of the ticket stands on the chart and can be pulled there', async () => {
    await run(page, 'layout.grid', { id: '1' });
    await page.waitForFunction(() => window.__chartwick.workspace.all().length === 1);
    await show(page, SYM, '5m');
    await begin(page, 40);
    await until(page, (x) => !x.positions[SYM], 'a fresh account');
    const { close } = await last(page);
    const limit = Number((close - 0.1).toFixed(2));
    await run(page, 'paper.order', { side: 'buy', type: 'limit', limit });
    await page.waitForSelector('.paper-ticket');
    const field = (name) => page.locator(`.paper-ticket [data-field="${name}"]`);
    await field('tpOn').check();
    await field('slOn').check();
    const y = (key) => page.evaluate((k) => ((r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 }))(document.querySelector(`.paper-draft[data-draft="${k}"]`).getBoundingClientRect()), key);
    const at = (price) => page.evaluate((v) => ((c) => c.root.getBoundingClientRect().top + c.panes.rects()[0].top + c.mainSeries().priceToCoordinate(v))(window.__chartwick.chart()), price);
    const line = await y('limit');
    t.ok(Math.abs(line.y - (await at(limit))) <= 1.5, `the label is at ${line.y}, its price at ${await at(limit)}`);
    await t.shot(page, 'ticket-lines');
    const pull = async (key, price) => {
      const from = await y(key);
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x, (await at(price)) - 5, { steps: 4 });
      await page.mouse.move(from.x, await at(price), { steps: 3 });
      await page.mouse.up();
    };
    const stop = Number((limit - 0.35).toFixed(2));
    await pull('limit', limit - 0.05);
    await pull('sl0', stop);
    const got = [Number(await field('limit').inputValue()), Number(await field('sl').inputValue())];
    t.ok(Math.abs(got[0] - limit + 0.05) < 0.02 && Math.abs(got[1] - stop) < 0.02, `pulled to ${limit - 0.05} and ${stop}, the fields say ${got}`);
    await page.click('.paper-submit');
    const a = await until(page, (x) => x.orders.length > 0, 'the order');
    t.equal([a.orders[0].limit, a.orders[0].levels[0].sl], got, 'the order that was sent');
    await page.waitForFunction(() => !document.querySelector('.paper-draft'));
    await leave(page);
  });

  await t.step('the result counts what is still open', async () => {
    await begin(page, 40);
    await until(page, (x) => !x.positions[SYM], 'a fresh account');
    await page.click('.paper-quick.buy');
    await until(page, (x) => x.positions[SYM], 'the position');
    // The page has heard of it too
    await page.waitForSelector('.paper-line.position');
    await step(page);
    await run(page, 'replay.exit');
    await page.waitForSelector('.paper-result .paper-open tbody tr[data-key]');
    t.ok(/\d/.test(await page.textContent('.paper-result [data-stat=open]')), 'no open profit');
    await t.shot(page, 'result-open');
    await page.locator('.paper-result .btn.primary').click();
    await page.waitForFunction(() => !window.__chartwick.chart().replay);
  });

  await t.step('beside the watchlist, on a small laptop, every figure of the account is whole', async () => {
    for (const [lang, theme] of [['en', 'dark'], ['zh-CN', 'light']]) {
      const small = await t.open({ viewport: { width: 1100, height: 700 }, lang, theme });
      await ready(small);
      await run(small, 'panel.paper');
      await small.waitForSelector('.paper-panel .paper-figure');
      const over = await small.evaluate(() => ((e) => e.scrollWidth - e.clientWidth)(document.querySelector('.paper-panel .paper-figures')));
      t.ok(over <= 0, `${lang}: the figures are cut by ${over} px`);
      await t.shot(small, `figures-${lang}`);
      await run(small, 'panel.paper');
      await small.close();
    }
  });

  await t.step('on a phone the hint is whole', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN' });
    await run(phone, 'replay.pick');
    await phone.waitForSelector('.replay-title');
    const cutOff = await phone.evaluate(() => ((e) => e.scrollWidth - e.clientWidth)(document.querySelector('.replay-title span')));
    t.ok(cutOff <= 0, `the hint is cut by ${cutOff} px`);
    await t.shot(phone, 'phone-pick');
  });
}

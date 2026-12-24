import { PHONE, ready } from '../lib.mjs';
import { rightClick, spot } from '../menus.mjs';
import { MACD, openTab, plainChart, report, steps } from './strategy.mjs';

export const serverArgs = ['-tick', '0'];

const run = (page, id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
const strategyKey = (page) => page.evaluate(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().find((i) => m.result(i.key)?.strategy)?.key; });
/** Everything there is to see of the strategy that lies at or after the replay's time. */
const late = (page) =>
  page.evaluate(() => {
    const c = window.__chartwick.chart();
    const m = c.plugin('indicators');
    const cut = c.replay?.time ?? Infinity;
    const out = [];
    for (const i of m.list()) {
      const r = m.result(i.key);
      if (r?.t.some((x) => x >= cut)) out.push(`values of ${i.key}`);
      if (r?.strategy?.orders.some((o) => o.t >= cut || o.closes?.some((x) => x.t >= cut))) out.push('orders');
    }
    if (c.plugin('strategy-marks').list().some((x) => x.order.t >= cut)) out.push('marks');
    return out;
  });
/** The strategy has a result up to the last bar of the chart, and its report is there. */
const settled = async (page) => {
  await page.waitForFunction(() => {
    const c = window.__chartwick.chart();
    const m = c.plugin('indicators');
    const at = c.data.allSourceBars().at(-1)?.time;
    if (!at || (c.replay && at >= c.replay.time)) return false;
    return m.list().every((i) => m.result(i.key)?.t.at(-1) === at);
  });
  await report(page);
};
const cutOf = (page) => page.evaluate(() => window.__chartwick.chart().replay?.time ?? null);
const waitCut = (page, not) => page.waitForFunction((x) => (window.__chartwick.chart().replay?.time ?? null) !== x, not);

/** Collects the reports and jobs the page gets, with what they were asked for. */
function listen(page) {
  const got = [];
  const asked = new Map();
  page.on('response', async (r) => {
    const { pathname } = new URL(r.url());
    if (r.status() >= 300 || r.status() === 204) return;
    if (pathname === '/api/strategy/report') got.push({ kind: 'report', to: r.request().postDataJSON().to, range: (await r.json().catch(() => null))?.range });
    if (pathname === '/api/strategy/jobs') asked.set((await r.json()).id, r.request().postDataJSON());
    const id = /^\/api\/strategy\/jobs\/(\w+)$/.exec(pathname)?.[1];
    if (!id || r.request().method() !== 'GET') return;
    const j = await r.json().catch(() => null);
    if (j?.state === 'done') got.push({ kind: j.kind, to: asked.get(id)?.run.to, range: (j.report ?? j.runs).range, report: j.report });
  });
  return got;
}

/** Bar replay and the strategy tester, order prices on drawn chart types, undo, and alerts with changed properties. */
export default async function (t) {
  const all = steps(t);
  const { step } = all;
  const page = await t.open();
  const got = listen(page);
  await plainChart(page);
  for (const x of [{ id: 'lib:rsi', name: 'RSI' }, MACD, { id: 'lib:ema', name: 'EMA' }]) await run(page, 'indicator.add', x);
  await settled(page);
  const key = await strategyKey(page);

  await step('orders fill at prices of real bars on every chart type', async () => {
    const look = () =>
      page.evaluate((k) => {
        const c = window.__chartwick.chart();
        const real = new Map(c.data.allSourceBars().map((b) => [b.time, b]));
        const drawn = new Map(c.data.bars.map((b) => [b.srcFrom, b]));
        const { orders } = c.plugin('indicators').result(k).strategy;
        const known = orders.filter((o) => real.has(o.t));
        return {
          orders: orders.map((o) => [o.t, o.price, o.qty]),
          known: known.length,
          wrong: known.filter((o) => o.price !== real.get(o.t).open).length,
          differ: known.filter((o) => drawn.has(o.t) && Math.abs(drawn.get(o.t).open - o.price) > 1e-9).length,
        };
      }, key);
    const usual = await look();
    t.ok(usual.known > 20 && usual.wrong === 0 && usual.differ === 0, `on candles: ${JSON.stringify({ ...usual, orders: 0 })}`);
    for (const type of ['heikin', 'renko', 'linebreak']) {
      await page.evaluate((x) => window.__chartwick.chart().setType(x), type);
      t.equal(await page.evaluate(() => window.__chartwick.chart().type), type, 'the chart type');
      await page.evaluate(() => window.__chartwick.chart().reload());
      await ready(page);
      await settled(page);
      const now = await look();
      t.equal(now.orders, usual.orders, `orders on ${type}`);
      t.equal(now.wrong, 0, `orders beside the real open on ${type}`);
      if (type === 'heikin') t.ok(now.differ > now.known / 2, `only ${now.differ} of ${now.known} drawn bars open elsewhere: the check says nothing`);
      await t.shot(page, type);
    }
    await page.evaluate(() => window.__chartwick.chart().setType('candles'));
    await ready(page);
    await settled(page);
  });

  await step('undo puts an indicator back where it was', async () => {
    const places = () =>
      page.evaluate(() => ({
        list: window.__chartwick.chart().plugin('indicators').list().map((i) => i.key),
        rows: [...document.querySelectorAll('.legend .legend-row[data-row^="ind-"]')].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((e) => `${e.closest('.legend').dataset.pane}/${e.dataset.row}`),
        panes: window.__chartwick.chart().panes.ids(),
      }));
    await run(page, 'indicator.add', { id: 'lib:macd', name: 'MACD' });
    await settled(page);
    const before = await places();
    t.ok(before.panes.length === 3 && before.rows.length === 4, JSON.stringify(before));
    for (const k of before.list.slice(0, 3)) {
      await page.evaluate((x) => window.__chartwick.indicatorEdits().remove(window.__chartwick.chart().plugin('indicators'), [x]), k);
      await page.waitForTimeout(100);
      t.equal((await places()).list.length, 3, 'left after the removal');
      await run(page, 'edit.undo');
      await settled(page);
      t.equal(await places(), before, `after ${k} came back`);
    }
    await t.shot(page, 'restored');
    await page.evaluate((k) => window.__chartwick.indicatorEdits().remove(window.__chartwick.chart().plugin('indicators'), [k]), before.list[3]);
  });

  await step('a trade starts a replay, and nothing after it is known', async () => {
    await openTab(page, 'trades');
    await page.click('.th-btn:text("Trade")');
    if ((await page.locator('.st-row').first().getAttribute('data-row')) !== '0') await page.click('.th-btn:text("Trade")');
    const row = page.locator('.st-row[data-row="9"]');
    await row.click();
    const entry = await page.evaluate((k) => window.__chartwick.chart().plugin('indicators').result(k).strategy.orders.flatMap((o) => o.closes ?? []).find((x) => x.trade === 10).t, key);
    // What the tester shows until the first report of the replay is there.
    await page.evaluate(() => {
      window.shownLate = [];
      new MutationObserver(() => {
        const cut = window.__chartwick.chart().replay?.time;
        const rows = document.querySelectorAll('.st-row').length;
        if (cut && window.__chartwick.chart().data.allSourceBars().at(-1)?.time < cut && rows > 11) window.shownLate.push(rows);
      }).observe(document.querySelector('[data-panel="tester"]'), { subtree: true, childList: true, characterData: true });
    });
    await row.click({ button: 'right' });
    await t.shot(page, 'trade-menu');
    await page.click('.menu-item[data-item="replay.fromHere"]');
    await waitCut(page, null);
    await settled(page);
    t.equal(await page.evaluate(() => window.__chartwick.chart().data.allSourceBars().at(-1).time), entry, 'the last bar is that of the entry');
    t.equal(await late(page), [], 'known too early');
    t.equal(await page.evaluate(() => window.shownLate), [], 'trades of the future in the list');
    t.equal(await page.locator('.st-row.selected').count(), 0, 'the picked trade, which has not ended yet, is still marked');
    const n = await page.locator('.st-row').count();
    t.ok(n >= 9 && n <= 10, `${n} trades in the list, not 9 and the open one`);
    t.equal(await page.locator('.st-cell[data-column="no"][aria-sort]').getAttribute('aria-sort'), 'ascending', 'the order the list was given');
    await t.shot(page, 'replay-from-trade');
  });

  await step('the report follows the steps', async () => {
    for (let i = 0; i < 12; i++) {
      const cut = await cutOf(page);
      await run(page, 'replay.step');
      await waitCut(page, cut);
      t.equal(await late(page), [], 'known too early');
    }
    await settled(page);
    await page.waitForFunction(() => {
      const c = window.__chartwick.chart();
      return document.querySelector('.st-dates')?.textContent !== '' && c.replay;
    });
    await page.waitForTimeout(1500);
    const last = got.filter((x) => x.kind === 'report').at(-1);
    t.equal(last.range.to, await page.evaluate(() => window.__chartwick.chart().data.allSourceBars().at(-1).time), 'the end of the last report');
  });

  await step('the deep backtest and the optimiser end at the replay’s time', async () => {
    const at = await page.evaluate(() => window.__chartwick.chart().data.allSourceBars().at(-1).time);
    await run(page, 'strategy.range', { range: 'all' });
    await page.waitForSelector('[data-note="deep"]');
    await report(page);
    const deep = got.filter((x) => x.kind === 'backtest').at(-1);
    t.equal([deep.to, deep.range.to], [at, at], 'the end of the deep backtest');
    t.ok(Math.max(...deep.report.trades.exitT) <= at, 'a trade after the replay’s time');
    await t.shot(page, 'deep');
    await openTab(page, 'optimize');
    await page.locator('[data-vary]').first().check();
    await page.click('.st-optimize .btn.primary');
    await page.waitForSelector('.st-optimize .st-row', { timeout: 60_000 });
    const runs = got.filter((x) => x.kind === 'optimize').at(-1);
    t.equal([runs.to, runs.range.to], [at, at], 'the end of the optimiser’s runs');
    // Back in time: what they say of later bars goes.
    const cut = await cutOf(page);
    await run(page, 'replay.fromHere', { time: at - 40 * 3600 });
    await waitCut(page, cut);
    await page.waitForFunction(() => document.querySelectorAll('.st-optimize .st-row').length === 0);
    await openTab(page, 'overview');
    await settled(page);
    const again = got.filter((x) => x.kind === 'backtest').at(-1);
    t.ok(again.range.to < at, 'the deep backtest was not run again');
    t.equal(await late(page), [], 'known too early');
  });

  await step('at the end everything is there again', async () => {
    await run(page, 'replay.exit');
    await page.waitForFunction(() => window.__chartwick.chart().replay === null);
    await ready(page);
    await settled(page);
    const deep = got.filter((x) => x.kind === 'backtest').at(-1);
    t.equal(deep.to, undefined, 'the deep backtest still ends early');
    await run(page, 'strategy.range', { range: 'chart' });
    await report(page);
  });

  await step('an arrow on the chart starts a replay too', async () => {
    await page.evaluate(() => window.__chartwick.panels.setSize('bottom', 260));
    await rightClick(page, await spot(page, 'strategy.mark'));
    await page.click('.menu-item[data-item="replay.fromHere"]');
    await waitCut(page, null);
    await settled(page);
    t.equal(await late(page), [], 'known too early');
    await run(page, 'replay.exit');
    await page.waitForFunction(() => window.__chartwick.chart().replay === null);
    await ready(page);
    await settled(page);
  });

  await step('an alert takes the properties of the report, and is told apart when they change', async () => {
    const mine = () => page.evaluate(() => fetch('/api/alerts').then((r) => r.json()).then((r) => r.alerts.find((a) => a.type === 'strategy')));
    const set = (props) => page.evaluate(([k, p]) => window.__chartwick.indicatorEdits().setStrategy(window.__chartwick.chart().plugin('indicators'), k, p), [key, props]);
    await set({ initialCapital: 50_000, commissionValue: 0.2 });
    await settled(page);
    await page.click('.st-name', { button: 'right' });
    await page.click('.menu-item[data-item="alert.create"]');
    await page.waitForFunction(() => document.querySelector('.alert-dialog [data-f="c0.left.plot"]')?.value === 'order');
    t.ok(await page.locator('.alert-dialog [data-hint="sizes"]').isVisible(), 'no word about sizes that may differ');
    await t.shot(page, 'alert-dialog');
    await page.click('.alert-dialog button[type="submit"]');
    await page.waitForSelector('.alert-dialog', { state: 'detached' });
    t.equal((await mine()).conditions[0].left.strategy, { initialCapital: 50_000, commissionValue: 0.2 }, 'the alert’s properties');
    await openTab(page, 'properties');
    t.ok(await page.locator('[data-hint="alerts"]').isHidden(), 'a hint without a difference');
    await set({ initialCapital: 70_000 });
    await settled(page);
    await page.waitForSelector('[data-hint="alerts"]:not([hidden])');
    await t.shot(page, 'other-properties');
    await page.click('[data-hint="alerts"] button');
    await page.waitForSelector('[data-hint="alerts"]', { state: 'hidden' });
    t.equal((await mine()).conditions[0].left.strategy, { initialCapital: 70_000 }, 'the alert’s properties after the change');
    await page.evaluate((id) => fetch(`/api/alerts/${id}`, { method: 'DELETE' }), (await mine()).id);
  });

  await step('the bar of panels on a phone', async () => {
    for (const c of t.pages.splice(0)) await c.close();
    for (const width of [390, 360]) {
      const phone = await t.open({ viewport: { ...PHONE, width }, touch: true });
      await ready(phone);
      const buttons = await phone.evaluate(() => [...document.querySelectorAll('.rail .panel-btn')].filter((e) => e.offsetParent !== null).map((e) => {
        const r = e.getBoundingClientRect();
        const i = e.querySelector('svg').getBoundingClientRect();
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { id: e.dataset.panelButton ?? e.dataset.command, w: r.width, h: r.height, whole: r.left >= 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5 && i.left >= r.left && i.right <= r.right, free: e.contains(top) };
      }));
      console.log(`    ${width}: ${buttons.map((b) => `${b.id} ${Math.round(b.w)}×${Math.round(b.h)}`).join(', ')}`);
      for (const id of ['tester', 'paper', 'app.menu']) t.ok(buttons.some((b) => b.id === id), `no button for ${id}`);
      t.equal(buttons.filter((b) => b.w < 44 || b.h < 44 || !b.whole || !b.free).map((b) => b.id), [], `cut or too small at ${width} px`);
      await t.shot(phone, `phone-${width}`);
      for (const id of ['tester', 'paper']) {
        await phone.tap(`.rail [data-panel-button="${id}"]`);
        await phone.waitForSelector(`[data-panel="${id}"]`);
        await phone.waitForTimeout(400);
        await t.shot(phone, `phone-${width}-${id}`);
      }
      // What has no room in the bar is in the menu.
      await phone.tap('.rail [data-panel-button="paper"]');
      await phone.tap('.rail [data-command="app.menu"]');
      await phone.tap('.menu-item:has-text("Data window")');
      await phone.waitForSelector('[data-panel="data"]');
      for (const c of t.pages.splice(0)) await c.close();
    }
  });
  all.end();
}

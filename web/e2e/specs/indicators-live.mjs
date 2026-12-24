import { run, start } from '../chart.mjs';
import { until } from '../lib.mjs';
import { spot } from '../menus.mjs';

// A second of the market passes every 50 ms: a bar of one minute takes three seconds.
export const serverArgs = ['-tick', '50ms'];

const IDS = ['ema', 'bollinger', 'supertrend', 'vwap', 'rsi', 'macd', 'atr', 'volume'];
const on = (page, fn, arg) => page.evaluate(`(${fn})(window.__chartwick.chart(), window.__chartwick.chart().plugin('indicators'), ${JSON.stringify(arg ?? null)})`);
const settled = (page, n) => until(page, (k) => { const l = window.__chartwick.chart().plugin('indicators').entries; return l.length === k && l.every((e) => e.error || (e.view && !e.loading)); }, n, { timeout: 30_000 });
const addAll = async (page) => { for (const id of IDS) await run(page, 'indicator.add', { id: `lib:${id}`, name: id }); };
/** Of every indicator: its plots at the bars from `from` on, by the time of the bar */
const tail = (page, from) => on(page, (_c, m, since) => m.list().map((i) => { const r = m.result(i.key); return { id: i.id, at: r.t.flatMap((x, k) => (x >= since ? [[x, r.plots.map((p) => p.values[k])]] : [])) }; }), from);

export default async function (t) {
  const page = await t.open();
  await start(page, 'US:TEST', '1m');
  await addAll(page);
  await settled(page, IDS.length);
  let first;

  await t.step('the last bar moves with the price in all of them', async () => {
    first = await on(page, (c) => c.data.sourceBars().at(-1).time);
    await until(page, (from) => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().every((i) => m.result(i.key).t.at(-1) >= from); }, first);
    // Some hang on high and low alone and rest for the remainder of a bar, so any bar will do, but it has to be one and the same.
    await until(page, () => {
      const m = window.__chartwick.chart().plugin('indicators');
      const seen = (window.__seen ??= new Map());
      for (const i of m.list()) {
        const r = m.result(i.key);
        const now = { t: r.t.at(-1), values: r.plots.map((p) => p.values.at(-1)).join() };
        const was = seen.get(i.key);
        if (!was?.moved) seen.set(i.key, { ...now, moved: was?.t === now.t && was.values !== now.values });
      }
      return m.list().every((i) => seen.get(i.key).moved);
    }, null, { timeout: 30_000 });
  });

  await t.step('bars closed while it ran have the values of a fresh run', async () => {
    await until(page, (from) => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().every((i) => m.result(i.key).t.filter((x) => x > from).length >= 4); }, first, { timeout: 60_000 });
    const live = await tail(page, first);
    await run(page, 'indicator.removeAll');
    await addAll(page);
    await settled(page, IDS.length);
    const again = await tail(page, first);
    let n = 0;
    for (const [k, { id, at }] of live.entries()) {
      const fresh = new Map(again[k].at);
      // An indicator is worked out some times a second and may be behind the bars: what is before its own last bar has closed.
      t.ok(at.length >= 4, `${id}: ${at.length} bars came while it ran`);
      for (const [x, values] of at.slice(0, -1)) {
        const want = fresh.get(x);
        t.ok(want, `${id}: bar ${x} is there`);
        values.forEach((v, j) => {
          if (typeof v !== 'number' && typeof want[j] !== 'number') return;
          n++;
          t.ok(Math.abs(v - want[j]) <= 1e-6 * Math.max(1, Math.abs(v)), `${id}, plot ${j}, bar ${x}: ${v} live, ${want[j]} afresh`);
        });
      }
    }
    t.ok(n >= 40, `${n} values compared`);
    console.log(`    ${n} values compared`);
  });

  await t.step('legend and data window say the same under the cursor', async () => {
    await run(page, 'panel.data');
    await page.waitForSelector('.readout-group[data-group="main"]');
    const p = await spot(page, 'chart.empty');
    await page.mouse.move(p.x, p.y);
    // Read in one go: the chart moves on with the next bar. The legend shortens volumes (29.6K), the data window does not.
    await until(page, () => {
      const numbers = (el) => Array.from(el.children, (x) => x.textContent.trim()).filter((x) => /^[\u2212-]?[\d,]+\.\d+$/.test(x));
      const rows = [...document.querySelectorAll('.legend-row:not(.legend-main) .legend-values')].map(numbers).filter((v) => v.length);
      const groups = [...document.querySelectorAll('.readout-group:not([data-group="main"])')].map((g) => g.textContent);
      return rows.length >= 6 && rows.every((v) => groups.some((g) => v.every((x) => g.includes(x))));
    }, null, { timeout: 15_000 });
    await t.shot(page, 'data-window');
  });
}

import { run, start, zoomTo } from '../chart.mjs';
import { DESKTOP, until } from '../lib.mjs';

export const serverArgs = ['-tick', '0'];

/** The price of the only line of the only indicator, and the mean of the closes in view. */
const average = () => {
  const c = window.__chartwick.chart();
  const m = c.plugin('indicators');
  const [i] = m.list();
  const line = i && m.result(i.key)?.lines?.[0];
  if (!line) return null;
  const vis = c.visibleBars();
  const seen = c.data.bars.slice(vis.from, vis.to + 1).map((b) => b.close);
  const mean = seen.reduce((a, b) => a + b, 0) / seen.length;
  return Math.abs(line.y1 - mean) < 1e-6 * mean ? { bars: seen.length, mean } : null;
};

/** What scripts of the library take from outside their bars: the bars in view, and another symbol. */
export default async function (t) {
  const page = await t.open({ viewport: DESKTOP });
  await start(page, 'US:AAPL', '1D');

  await t.step('the average of the bars in view follows the view', async () => {
    await run(page, 'indicator.add', { id: 'lib:visible_average', name: 'Visible Average Price' });
    const wide = await until(page, average);
    await zoomTo(page, 60);
    const near = await until(page, average);
    t.ok(near.bars < wide.bars && near.mean !== wide.mean, `${wide.bars} bars: ${wide.mean}, then ${near.bars}: ${near.mean}`);
    await t.shot(page, 'average');
    await run(page, 'indicator.removeAll');
  });

  await t.step('the correlation with another symbol', async () => {
    await run(page, 'indicator.add', { id: 'lib:correlation', name: 'Correlation Coefficient' });
    const r = await until(page, async () => {
      const c = window.__chartwick.chart();
      const m = c.plugin('indicators');
      const [i] = m.list();
      const plot = i && m.result(i.key)?.plots?.find((p) => p.title === 'Correlation');
      if (!plot) return null;
      const other = await (await fetch('/api/bars?symbol=US:SPY&tf=1D')).json();
      const close = new Map(other.t.map((at, k) => [at, other.c[k]]));
      const mine = c.data.bars.slice(-20);
      const [x, y] = [mine.map((b) => b.close), mine.map((b) => close.get(b.srcFrom))];
      if (y.some((v) => v === undefined)) return { missing: y.filter((v) => v === undefined).length };
      const mean = (l) => l.reduce((a, b) => a + b, 0) / l.length;
      const [mx, my] = [mean(x), mean(y)];
      const sum = (f) => x.reduce((a, _, k) => a + f(x[k] - mx, y[k] - my), 0);
      const want = sum((a, b) => a * b) / Math.sqrt(sum((a) => a * a) * sum((_, b) => b * b));
      return { want, got: plot.values.at(-1) };
    });
    t.ok(Math.abs(r.want - r.got) < 1e-6, JSON.stringify(r));
    await t.shot(page, 'correlation');
  });

  await t.step('a monthly figure of the economy counts from the day it was out', async () => {
    await run(page, 'indicator.removeAll');
    await run(page, 'indicator.add', { id: 'lib:us_economy', name: 'US Economy', inputs: { Figure: 'Unemployment rate, %' } });
    const days = await until(page, () => {
      const c = window.__chartwick.chart();
      const m = c.plugin('indicators');
      const [i] = m.list();
      const v = i && m.result(i.key)?.plots?.[0]?.values;
      if (!v || v.at(-1) === null) return null;
      const bars = c.data.bars.slice(-v.length);
      return bars.filter((_, k) => k > 0 && v[k] !== v[k - 1]).map((b) => new Date(b.srcFrom * 1000).toISOString().slice(0, 10));
    });
    // The days the Bureau of Labor Statistics published it in 2025; in October the government was shut.
    const out = ['01-10', '02-07', '03-07', '04-04', '05-02', '06-06', '07-03', '08-01', '09-05', '11-20', '12-16'];
    t.equal(days.filter((d) => d.startsWith('2025')).join(), out.map((d) => `2025-${d}`).join(), 'days with a new value');
    await t.shot(page, 'economy');
  });
}

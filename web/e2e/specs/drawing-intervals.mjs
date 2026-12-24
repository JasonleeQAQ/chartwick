/** A line is straight in bars: drawn on one interval it stands at the same bars on another, with or without the older ones loaded, and it does not turn when the bars of the next days come. */
import { ready, until } from '../lib.mjs';
import { draw, drawings, plot, run, still } from './drawing.mjs';

// Tuesday, 10:00 in New York. No holiday or short day lies between the ends of the lines below.
const NOW = Date.UTC(2026, 10, 17, 15, 0) / 1000;
export const serverArgs = ['-tick', '0', '-now', String(NOW)];
const DAY = 86_400;

export default async function (t) {
  const page = await t.open();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  let clock = NOW;
  const goOn = async (seconds) => {
    const r = await fetch(`${t.server.url}/__fixture/clock`, { method: 'POST', body: JSON.stringify({ advance: seconds }) });
    clock = (await r.json()).now;
    await page.clock.setFixedTime(new Date(clock * 1000));
    await page.reload();
    await ready(page);
  };
  await page.clock.setFixedTime(new Date(clock * 1000));

  const stands = () => page.waitForFunction(() => { const c = window.__chartwick.chart(); return !c.stale && !c.loading && c.data.length > 0; });
  const show = async (symbol) => {
    await page.evaluate((s) => window.__chartwick.workspace.setSymbol(s), symbol);
    await page.waitForFunction((s) => window.__chartwick.chart().symbol === s, symbol);
    await stands();
  };
  const interval = async (tf) => {
    await page.evaluate((v) => window.__chartwick.workspace.setInterval(v), tf);
    await page.waitForFunction((v) => window.__chartwick.chart().tf === v, tf);
    await stands();
    await still(page);
  };
  const view = async (before, after) => {
    await page.evaluate(([b, a]) => { const c = window.__chartwick.chart(); c.lwc.timeScale().setVisibleLogicalRange({ from: c.data.length - b, to: c.data.length + a }); }, [before, after]);
    await still(page);
  };
  /** Both ends counted in bars from the newest one, what the line says there, and whether the bars reach back to it. */
  const line = () =>
    page.evaluate(() => {
      const c = window.__chartwick.chart();
      const m = c.plugin('drawings');
      const ctx = m.context('main');
      const d = m.list()[0];
      const last = c.data.length - 1;
      const [a, b] = d.points.map((p) => ctx.index(p.t) - last);
      return { a, b, now: d.points[0].p + ((d.points[1].p - d.points[0].p) * -a) / (b - a), loaded: c.data.bars[0].time <= Math.min(...d.points.map((p) => p.t)) };
    });
  /** Counted with nothing but the bars themselves. */
  const counted = () =>
    page.evaluate(() => {
      const c = window.__chartwick.chart();
      const t0 = Math.min(...c.plugin('drawings').list()[0].points.map((p) => p.t));
      return 1 - c.data.bars.filter((b) => b.time >= t0).length;
    });
  /** The server has this many of them. */
  const stored = (n) =>
    until(page, async (want) => {
      const id = `${window.__chartwick.workspace.id}~${window.__chartwick.chart().symbol}`;
      const { docs } = await (await fetch('/api/docs/drawings')).json();
      return (docs.some((d) => d.id === id) ? (await (await fetch(`/api/docs/drawings/${encodeURIComponent(id)}`)).json()).data.items.length : 0) === want;
    }, n);
  const older = async () => {
    await page.evaluate(async () => { const c = window.__chartwick.chart(); await c.reach(Math.min(...c.plugin('drawings').list()[0].points.map((p) => p.t)) - 2 * 86_400); });
    await stands();
  };

  await show('US:AAPL');
  await interval('1D');
  // Of the shorter intervals the fixture has forty days, as real sources have some weeks.
  await view(60, 10);
  let r = await plot(page);

  await t.step('drawn on days, seen on hours: at the right bar before the older ones are loaded, and there afterwards', async () => {
    await draw(page, r, 'trendline', [0.45, 0.35, 0.75, 0.6]);
    const days = await line();
    t.ok(days.a < -20 && days.b < 0, `its ends are days of the past (${days.a}, ${days.b})`);
    for (const tf of ['1h', '15m', '5m']) {
      // From a view of the last days, or the chart would load what was in sight.
      await interval('1D');
      await view(10, 5);
      await interval(tf);
      const before = await line();
      if (tf !== '1h') t.ok(!before.loaded, `${tf}: its first end is older than the bars`);
      await t.shot(page, `days-on-${tf}`);
      await older();
      const after = await line();
      t.ok(after.loaded, `${tf}: now it is among them`);
      t.equal(after.a, await counted(), `${tf}: it stands at the bar of its time`);
      t.equal(before.a, after.a, `${tf}: and stood there before`);
      t.ok(Math.abs(before.now - after.now) < 1e-6, `${tf}: the line says the same price today`);
    }
    await run(page, 'drawing.removeAll');
  });

  await t.step('an anchored VWAP on a shorter interval has the bars it counts from fetched, and says so when there are too many', async () => {
    const right = () => page.evaluate(() => { const c = window.__chartwick.chart(); return c.lwc.timeScale().getVisibleLogicalRange().to - c.data.length; });
    const plain = {};
    await interval('1D');
    await view(60, 10);
    for (const tf of ['1h', '15m', '5m']) {
      await interval(tf);
      plain[tf] = await right();
    }
    await interval('1D');
    await view(60, 10);
    await draw(page, r, 'avwap', [0.45, 0.35, 0.6, 0.6]);
    const said = () =>
      page.evaluate(() => {
        const c = window.__chartwick.chart();
        const m = c.plugin('drawings');
        const d = m.list()[0];
        const shapes = m.layer('main').shapes(d);
        const curve = shapes.find((x) => x.part === 'vwap');
        const from = c.data.bars.filter((b) => b.time >= d.points[0].t);
        const volume = from.reduce((n, b) => n + b.volume, 0);
        return {
          words: shapes.filter((x) => x.k === 'text').map((x) => x.text).join(),
          // The price at the end of the curve, and the same from its definition
          shown: curve ? m.context('main').p(curve.pts.at(-1).y) : null,
          counted: from.reduce((n, b) => n + ((b.high + b.low + b.close) / 3) * b.volume, 0) / volume,
        };
      });
    for (const tf of ['1h', '15m', '5m']) {
      await page.evaluate((v) => window.__chartwick.workspace.setInterval(v), tf);
      await page.waitForFunction((v) => { const c = window.__chartwick.chart(); return c.tf === v && !c.stale && !c.loading; }, tf);
      await page.waitForFunction(() => { const c = window.__chartwick.chart(); return c.data.bars[0].time <= c.plugin('drawings').list()[0].points[0].t; });
      await still(page);
      const v = await said();
      t.equal(v.words, '', `${tf}: a line and no note`);
      t.ok(Math.abs(v.shown - v.counted) < 0.02, `${tf}: ${v.shown}, counted ${v.counted}`);
      const at = await right();
      t.ok(Math.abs(at - plain[tf]) < 0.5, `${tf}: the view is where it is without the drawing (${at}, ${plain[tf]})`);
    }
    await interval('1m');
    const v = await said();
    t.ok(/longer interval/.test(v.words) && v.shown === null, `1m: ${v.words}`);
    await t.shot(page, 'vwap-too-far');
    await run(page, 'drawing.removeAll');
    // Before the first bar of the interval there is: nothing is left to load.
    await interval('1D');
    await view(110, 12);
    await draw(page, r, 'avwap', [0.3, 0.35, 0.6, 0.6]);
    await interval('1h');
    const none = await said();
    t.ok(/longer interval/.test(none.words) && none.shown === null, `1h: ${none.words}`);
    await run(page, 'drawing.removeAll');
  });

  for (const [name, seconds] of [['a night', DAY], ['a weekend', 5 * DAY]]) {
    await t.step(`a line that ends ahead goes on over ${name} as it was drawn`, async () => {
      await interval('15m');
      await view(40, 60);
      r = await plot(page);
      await draw(page, r, 'trendline', [0.2, 0.3, 0.75, 0.6]);
      const was = await line();
      t.ok(was.a < 0 && was.b > 25, `it ends in the next session (${was.a}, ${was.b})`);
      const bars = await page.evaluate(() => window.__chartwick.chart().data.last.time);
      await stored(1);
      await goOn(seconds);
      await stands();
      // The drawings come after the first screen.
      await page.waitForFunction(() => window.__chartwick.chart().plugin('drawings')?.list().length === 1);
      const is = await line();
      const come = await page.evaluate((x) => window.__chartwick.chart().data.bars.filter((b) => b.time > x).length, bars);
      t.ok(come > 20, `${come} bars have come`);
      t.equal([is.a + come, is.b + come], [was.a, was.b], 'both ends are at the bars they were set at');
      await view(110, 40);
      await t.shot(page, `after-${name.slice(2)}`);
      await run(page, 'drawing.removeAll');
      await stored(0);
    });
  }

  await t.step('a position on a contract counts with what a point of it is worth', async () => {
    await show('CME:NQ');
    await interval('1D');
    await view(110, 20);
    r = await plot(page);
    await draw(page, r, 'long', [0.5, 0.4, 0.7, 0.6]);
    const [d] = await drawings(page);
    await page.evaluate((id) => window.__chartwick.chart().plugin('drawings').setStyle([id], { account: 1_000_000, risk: 2, leverage: 20 }), d.id);
    await run(page, 'drawing.copyStats', { ids: [d.id] });
    const text = await until(page, async () => { const x = await navigator.clipboard.readText(); return /Qty/.test(x) && x; });
    const [entry, , stop] = d.points.map((p) => p.p);
    // 2 % of a million at risk, 20 dollars for each point down to the stop
    const want = Math.min(20_000 / (Math.abs(entry - stop) * 20), 20_000_000 / (entry * 20));
    const qty = Number(/Qty: ([\d.,]+)/.exec(text)[1].replace(/,/g, ''));
    t.ok(Math.abs(qty - want) <= want * 0.01, `${qty}, by hand ${want}: ${text}`);
    await t.shot(page, 'contract');
  });
}

import { ready } from '../lib.mjs';

export const serverArgs = ['-tick', '0'];

/** Pans and zooms 5,000 bars with three compared symbols, and reports how long a frame takes. */
export default async function (t) {
  const page = await t.open();
  const run = (id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
  await page.evaluate(() => { window.__chartwick.workspace.setSymbol('US:TEST'); window.__chartwick.workspace.setInterval('1m'); });
  await page.waitForTimeout(400);
  await ready(page);
  // Extended hours have 960 one-minute bars a day; page by page, as scrolling does.
  await run('chart.session', { session: 'eth' });
  await page.waitForTimeout(400);
  await ready(page);
  await page.evaluate(async () => {
    const c = window.__chartwick.chart();
    for (let i = 0; i < 40 && c.data.length < 5000; i++) {
      c.lwc.timeScale().setVisibleLogicalRange({ from: 0, to: 200 });
      await new Promise((r) => setTimeout(r, 200));
    }
  });
  const measure = (name) =>
    t.step(name, async () => {
      const measured = () => page.evaluate(async () => {
        const c = window.__chartwick.chart();
        const ts = c.lwc.timeScale();
        const n = c.data.length;
        const frame = () => new Promise((ok) => requestAnimationFrame(ok));
        const pass = async (at) => {
          const work = [];
          for (let k = 0; k < 90; k++) {
            ts.setVisibleLogicalRange(at(k));
            await frame();
            // From the start of a frame to the task after it: scripts and painting of that frame.
            const start = performance.now();
            await new Promise((ok) => { const ch = new MessageChannel(); ch.port1.onmessage = ok; ch.port2.postMessage(0); });
            work.push(performance.now() - start);
          }
          work.sort((a, b) => a - b);
          return { median: work[45], p95: work[85] };
        };
        const pan = await pass((k) => ({ from: n - 600 - k * 20, to: n - 200 - k * 20 }));
        const zoom = await pass((k) => ({ from: n - 200 - (k / 89) * (n - 300), to: n }));
        return { n, compares: c.plugin('compare').list().length, pan, zoom };
      });
      const f = (x) => `median ${x.median.toFixed(1)} ms, 95 % under ${x.p95.toFixed(1)} ms`;
      // A machine busy with something else for a moment is not a slow page: three times in a row is.
      for (let tries = 1; ; tries++) {
        const r = await measured();
        console.log(`    ${r.n} bars, ${r.compares} compared: pan ${f(r.pan)}; zoom ${f(r.zoom)}`);
        t.ok(r.n >= 5000, `only ${r.n} bars`);
        if (r.pan.median < 16.7 && r.zoom.median < 33) break;
        t.ok(tries < 3, 'too slow to be smooth, three times in a row');
      }
    });
  await measure('5,000 bars alone');
  for (const symbol of ['US:AAPL', 'US:MSFT', 'US:NVDA']) await run('compare.add', { symbol, where: 'same' });
  await page.waitForFunction(() => {
    const c = window.__chartwick.chart();
    const m = c.plugin('compare');
    return m.list().length === 3 && m.list().every((s) => m.view(s.key).valueAt(c.data.length - 300) !== null);
  });
  await measure('with three compared symbols');
}

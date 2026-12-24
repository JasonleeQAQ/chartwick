import { run } from './drawing.mjs';

/** 500 drawings on a chart with 5,000 bars: how long a frame takes while panning, with and without them. */
export default async function (t) {
  const page = await t.open();
  await t.step('5,000 bars', async () => {
    await page.evaluate(() => window.__chartwick.workspace.setInterval('1m'));
    // The bars of before stay until the new ones are there.
    await page.waitForFunction(() => { const b = window.__chartwick.chart().data.allSourceBars(); return b.length > 1 && b.at(-1).time - b.at(-2).time === 60; });
    for (let i = 0; i < 30; i++) {
      const n = await page.evaluate(() => {
        const c = window.__chartwick.chart();
        if (c.data.length < 5000) c.lwc.timeScale().setVisibleLogicalRange({ from: -40, to: 120 });
        return c.data.length;
      });
      if (n >= 5000) break;
      const more = await page.waitForFunction((k) => window.__chartwick.chart().data.length > k, n, { timeout: 5000 }).then(() => true, () => false);
      if (!more) break;
    }
  });
  const pan = (width = 160) =>
    page.evaluate(async (wide) => {
      const c = window.__chartwick.chart();
      const ts = c.lwc.timeScale();
      const n = c.data.length;
      // Time spent in our own script per frame, measured around the library's drawing
      const own = [];
      const frames = [];
      let prev = 0;
      for (let i = 0; i < 150; i++) {
        const to = n - 200 - i * 4;
        const t0 = performance.now();
        ts.setVisibleLogicalRange({ from: to - wide, to });
        await new Promise((ok) => requestAnimationFrame(ok));
        const t1 = performance.now();
        if (prev) frames.push(t1 - prev);
        prev = t1;
        await new Promise((ok) => {
          const { port1, port2 } = new MessageChannel();
          port1.onmessage = ok;
          port2.postMessage(0);
        });
        own.push(performance.now() - t1);
        void t0;
      }
      const q = (list, k) => Math.round(list.toSorted((a, b) => a - b)[Math.floor(list.length * k)] * 10) / 10;
      // Drawings with at least one point between the edges of the last view
      const seen = c.lwc.timeScale().getVisibleLogicalRange();
      const [from, to] = [c.data.bars[Math.max(0, Math.ceil(seen.from))].time, c.data.bars[Math.min(n - 1, Math.floor(seen.to))].time];
      const inView = c.plugin('drawings').list().filter((d) => d.points.some((p) => p.t >= from && p.t <= to)).length;
      return { bars: n, wide, inView, frame: { median: q(frames, 0.5), p95: q(frames, 0.95) }, afterRaf: { median: q(own, 0.5), p95: q(own, 0.95) } };
    }, width);
  /** Main-thread time of our painting alone, on a canvas of the same size. */
  const paint = () =>
    page.evaluate(() => {
      const c = window.__chartwick.chart();
      const m = c.plugin('drawings');
      const layer = m.layer('main');
      const ts = c.lwc.timeScale();
      const n = c.data.length;
      const r = c.panes.rect('main');
      const canvas = document.createElement('canvas');
      canvas.width = r.width;
      canvas.height = r.height;
      const ctx = canvas.getContext('2d');
      const target = { useBitmapCoordinateSpace: (f) => f({ context: ctx, horizontalPixelRatio: 1, verticalPixelRatio: 1, bitmapSize: { width: r.width, height: r.height }, mediaSize: { width: r.width, height: r.height } }) };
      const times = [];
      for (let i = 0; i < 120; i++) {
        const to = n - 200 - i * 4;
        ts.setVisibleLogicalRange({ from: to - 160, to });
        const t0 = performance.now();
        for (const v of layer.paneViews()) v.renderer()?.draw(target);
        times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      return { median: Math.round(times[60] * 100) / 100, p95: Math.round(times[113] * 100) / 100 };
    });
  await t.step('panning', async () => {
    await run(page, 'drawing.removeAll');
    for (const w of [160, 2000]) console.log(`    without drawings: ${JSON.stringify(await pan(w))}`);
    await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const m = c.plugin('drawings');
      const { bars } = c.data;
      const tools = ['trendline', 'rectangle', 'fib', 'hray', 'channel', 'ellipse', 'infoline', 'ray', 'arrow', 'trendline'];
      m.add(
        Array.from({ length: 500 }, (_, i) => {
          const id = tools[i % tools.length];
          const from = (i * 7919) % (bars.length - 60);
          const points = Array.from({ length: m.toolInfo(id).points }, (_x, k) => ({ t: bars[from + k * 18].time, p: k % 2 ? bars[from].low * 0.998 : bars[from].high * 1.001 }));
          return { ...m.blank(id, 'main'), points };
        }),
      );
    });
    t.equal(await page.evaluate(() => window.__chartwick.chart().plugin('drawings').list().length), 500, '500 drawings');
    for (const w of [160, 2000]) console.log(`    with 500 drawings: ${JSON.stringify(await pan(w))}`);
    await t.shot(page, 'zoomed-out');
    const own = await paint();
    console.log(`    painting them: ${JSON.stringify(own)} ms per frame`);
    await t.shot(page, 'many');
    await run(page, 'drawing.removeAll');
  });
  await t.step('three options against three long positions', async () => {
    const three = (id) =>
      page.evaluate(async (tool) => {
        const c = window.__chartwick.chart();
        const m = c.plugin('drawings');
        window.__chartwick.commands.run(`drawing.tool.${tool}`);
        while (!window.__chartwick.commands.get(`drawing.tool.${tool}`).checked()) await new Promise((ok) => setTimeout(ok, 20));
        window.__chartwick.commands.run('drawing.cursor');
        const { bars } = c.data;
        const n = bars.length;
        // Where the view goes during the measurement
        m.add([600, 450, 300].map((back) => {
          const [a, b] = [bars[n - 200 - back], bars[n - 200 - back + 90]];
          const points = tool === 'long' ? [{ t: a.time, p: a.close }, { t: b.time, p: a.close * 1.01 }, { t: b.time, p: a.close * 0.99 }] : [{ t: a.time, p: a.close }, { t: b.time, p: a.close }];
          return { ...m.blank(tool, 'main'), points, ...(tool === 'option' ? { data: { legs: [{ kind: 'call', side: 1, count: 1 }], vol: 60 } } : {}) };
        }));
        return m.list().length;
      }, id);
    const figures = {};
    // Twice in turns, so that neither gains from being the second.
    for (const id of ['long', 'option', 'long', 'option']) {
      await run(page, 'drawing.removeAll');
      t.equal(await three(id), 3, `three of ${id}`);
      const [frame, own] = [await pan(400), await paint()];
      console.log(`    ${id}: ${JSON.stringify(frame)}, painting ${JSON.stringify(own)} ms`);
      await t.shot(page, `three-${id}`);
      (figures[id] ??= []).push({ frame: frame.frame.p95, own: own.p95 });
    }
    const best = (id, k) => Math.min(...figures[id].map((f) => f[k]));
    t.ok(best('option', 'frame') <= best('long', 'frame') + 3, `a frame takes ${best('option', 'frame')} ms, with positions ${best('long', 'frame')}`);
    t.ok(best('option', 'own') <= 4, `painting takes ${best('option', 'own')} ms`);
    await run(page, 'drawing.removeAll');
  });
}

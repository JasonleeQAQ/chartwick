import { ready } from '../lib.mjs';

const BARS = 5000;

/** No live bars: they would be counted with the moves. */
export const serverArgs = ['-tick', '0'];

/** Dragging and the crosshair with 5,000 bars and three indicators: time and layouts per move, and no DOM rebuilt on the way. */
export default async function (t) {
  const page = await t.open();
  await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:TEST'));
  await page.evaluate(() => window.__chartwick.workspace.setInterval('1m'));
  await page.waitForTimeout(300);
  await ready(page);
  await page.evaluate(() => { for (const id of ['lib:ema', 'lib:rsi', 'lib:macd']) window.__chartwick.commands.run('indicator.add', { id, name: id }); });
  await t.step(`${BARS} bars`, async () => {
    for (let i = 0; i < 40; i++) {
      const n = await page.evaluate(() => window.__chartwick.chart().data.length);
      if (n >= BARS) break;
      await page.evaluate(() => window.__chartwick.chart().lwc.timeScale().setVisibleLogicalRange({ from: -50, to: 200 }));
      await page.waitForFunction((was) => window.__chartwick.chart().data.length > was, n, { timeout: 15_000 });
    }
    t.ok((await page.evaluate(() => window.__chartwick.chart().data.length)) >= BARS, 'not enough bars');
    await page.waitForFunction(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().every((i) => m.result(i.key)); });
  });

  const box = await page.locator('.chart-canvas').first().boundingBox();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  await cdp.send('Profiler.enable');
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  /**
   * What 100 moves cost the page, per move. A headless browser paints without a graphics card, which takes most of
   * the time and says nothing about a real one. On a busy machine every number grows, so the limit is a share: our
   * code against the chart library's drawing. The times are printed. Below a millisecond the share jumps from one
   * run to the next, so only what is over the limit three times in a row is too slow.
   */
  const cost = async (name, moves) => {
    for (let tries = 1; ; tries++) {
      const { ours, library } = await once(name, moves);
      if (ours < library / 2) return;
      t.ok(tries < 3, `${name}: our code takes ${ours.toFixed(2)} ms a move, the chart library ${library.toFixed(2)}, three times in a row`);
    }
  };
  const once = async (name, moves) => {
    const a = await metrics();
    const start = Date.now();
    await cdp.send('Profiler.start');
    await moves();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const { profile } = await cdp.send('Profiler.stop');
    const b = await metrics();
    // Calls of the canvas and the like have no file: they belong to the code that made them.
    const files = new Map();
    const visit = (n, from) => {
      const file = n.callFrame.url.split('/').at(-1) || from;
      files.set(n.id, file);
      for (const id of n.children ?? []) visit(byId.get(id), file);
    };
    const byId = new Map(profile.nodes.map((n) => [n.id, n]));
    visit(profile.nodes[0], '');
    const spent = { ours: 0, library: 0 };
    const functions = new Map();
    profile.samples.forEach((id, i) => {
      const file = files.get(id);
      if (!file) return;
      const ms = profile.timeDeltas[i] / 1000 / 100;
      const whose = file.startsWith('lightweight') ? 'library' : 'ours';
      spent[whose] += ms;
      const { functionName, lineNumber } = byId.get(id).callFrame;
      const name = `${functionName || '(anonymous)'} ${file}:${lineNumber + 1}`;
      if (whose === 'ours') functions.set(name, (functions.get(name) ?? 0) + ms);
    });
    if (process.env.CHARTWICK_VERBOSE) {
      const top = [...functions].sort((x, y) => y[1] - x[1]).slice(0, 25);
      console.log(top.map(([name, ms]) => `      ${ms.toFixed(2)} ${name}`).join('\n'));
    }
    const layouts = (b.LayoutCount - a.LayoutCount) / 100;
    console.log(`    ${name}: ours ${spent.ours.toFixed(2)} ms a move, chart library ${spent.library.toFixed(2)}, everything with painting ${((b.TaskDuration - a.TaskDuration) * 10).toFixed(2)}; ${layouts} layouts`);
    // The clock in the status bar needs one a second, which counts when the machine is slow.
    t.ok(layouts <= 2 + (Date.now() - start) / 1000 / 100, `${name}: ${layouts} layouts a move`);
    return spent;
  };
  const y = box.y + 250;
  const glide = async (from, to) => {
    for (let i = 1; i <= 100; i++) await page.mouse.move(from + ((to - from) * i) / 100, y + (i % 20));
  };

  for (const [name, count] of [['300 bars on screen', 300], ['zoomed out as far as it goes', BARS]]) {
    await t.step(name, async () => {
      await page.evaluate((n) => { const c = window.__chartwick.chart(); c.lwc.timeScale().setVisibleLogicalRange({ from: c.data.length - n, to: c.data.length }); }, count);
      await page.waitForTimeout(500);
      await page.mouse.move(box.x + 200, y);
      await cost('drag', async () => {
        await page.mouse.down();
        await glide(box.x + 200, box.x + 800);
        await page.mouse.up();
      });
      await page.evaluate(() => {
        window.added = 0;
        window.watcher = new MutationObserver((l) => (window.added += l.reduce((n, m) => n + m.addedNodes.length, 0)));
        window.watcher.observe(document.querySelector('.chart-root'), { childList: true, subtree: true });
      });
      await cost('crosshair', () => glide(box.x + 800, box.x + 200));
      const added = await page.evaluate(() => (window.watcher.disconnect(), window.added));
      t.ok(added < 20, `the crosshair makes ${added} DOM nodes in 100 moves`);
    });
  }
}

import { run, start } from '../chart.mjs';
import { until } from '../lib.mjs';

export const serverArgs = ['-tick', '0'];

/** The buttons to buy and sell keep below the legend, also when a row goes and comes back faster than its size is looked at. */
export default async function (t) {
  const page = await t.open();
  await start(page, 'US:AAPL', '1D');
  for (const [id, name] of [['lib:ema', 'EMA'], ['lib:bollinger', 'Bollinger Bands']]) await run(page, 'indicator.add', { id, name });
  await until(page, () => { const l = window.__chartwick.chart().plugin('indicators').entries; return l.length === 2 && l.every((e) => e.view && !e.loading); });
  await t.step('an indicator moved to a pane of its own, and back at once', async () => {
    const covered = await page.evaluate(async () => {
      const c = window.__chartwick.chart();
      const wait = (ms) => new Promise((done) => setTimeout(done, ms));
      const bad = [];
      for (let i = 0; i < 40; i++) {
        const m = c.plugin('indicators');
        window.__chartwick.indicatorEdits().moveTo(m, m.list()[0].key, 'new');
        await wait(i % 10);
        window.__chartwick.commands.run('edit.undo');
        await wait(120);
        const legend = c.root.querySelector('.legend[data-pane="main"] .legend-rows').getBoundingClientRect();
        const box = c.root.querySelector('.paper-quick-box').getBoundingClientRect();
        if (box.top < legend.bottom - 1) bad.push({ after: i % 10, box: box.top, legend: legend.bottom });
      }
      return bad;
    });
    t.equal(covered, [], 'the buttons lie over the legend');
  });

  const grid = async (id) => {
    await run(page, 'layout.grid', { id });
    await page.waitForFunction((n) => { const l = window.__chartwick.workspace.all(); return l.length === n && l.every((c) => c.data.length > 0); }, Number(id));
  };
  await t.step('charts that are closed do nothing, and come back with the buttons below the legend', async () => {
    await grid('4');
    await grid('1');
    const asked = await page.evaluate(async () => {
      const real = window.getComputedStyle;
      let n = 0;
      window.getComputedStyle = (el, ...more) => { if (!el.isConnected) n++; return real.call(window, el, ...more); };
      // The first frames still have to do with the closing.
      for (let i = 0; i < 80; i++) {
        if (i === 20) n = 0;
        await new Promise(requestAnimationFrame);
      }
      window.getComputedStyle = real;
      return n;
    });
    t.equal(asked, 0, 'styles that closed charts ask for in 60 frames');
    await grid('4');
    await until(page, () => window.__chartwick.workspace.all().every(({ root }) => {
      const [legend, box] = ['.legend[data-pane="main"] .legend-rows', '.paper-quick-box'].map((x) => root.querySelector(x)?.getBoundingClientRect());
      return legend?.height > 0 && box?.height > 0 && box.top >= legend.bottom - 1;
    }));
  });
}

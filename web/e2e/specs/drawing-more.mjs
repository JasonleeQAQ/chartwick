import { at, click, draw, drawings, plot, run, still, toolList } from './drawing.mjs';

const settle = (page, ms = 200) => page.waitForTimeout(ms);
const counts = (page) => page.evaluate(() => window.__chartwick.workspace.all().map((c) => c.plugin('drawings').list().length));

export default async function (t) {
  const page = await t.open();
  const r = await plot(page);

  await t.step('live bars and older history while drawing', async () => {
    await draw(page, r, 'trendline', [0.4, 0.3, 0.6, 0.6]);
    const [d] = await drawings(page);
    const last = () => page.evaluate(() => window.__chartwick.chart().data.last.close);
    const grip = await page.evaluate(() => {
      const m = window.__chartwick.chart().plugin('drawings');
      const [p, ctx] = [m.list()[0].points[1], m.context('main')];
      return [ctx.x(p.t), ctx.y(p.p)];
    });
    await page.mouse.move(r.x + grip[0], r.y + grip[1]);
    await page.mouse.down();
    await page.mouse.move(r.x + grip[0] + 40, r.y + grip[1] + 30, { steps: 4 });
    const before = await last();
    await page.waitForFunction((v) => window.__chartwick.chart().data.last.close !== v, before);
    await page.mouse.move(r.x + grip[0] + 80, r.y + grip[1] + 60, { steps: 4 });
    await page.mouse.up();
    const [moved] = await drawings(page);
    t.ok(moved.points[1].t > d.points[1].t && moved.points[1].p < d.points[1].p, 'the grip went with the pointer through a new price');
    t.equal(moved.points[0], d.points[0], 'the other end stayed');
    await run(page, 'edit.undo');
    t.equal((await drawings(page))[0].points, d.points, 'one step back');
    await run(page, 'drawing.removeAll');

    await run(page, 'drawing.tool.trendline');
    await click(page, r, 0.5, 0.5);
    const from = await page.evaluate(() => {
      const c = window.__chartwick.chart();
      c.lwc.timeScale().setVisibleLogicalRange({ from: -60, to: 100 });
      return c.data.length;
    });
    await page.waitForFunction((n) => window.__chartwick.chart().data.length > n, from);
    await settle(page, 300);
    await click(page, r, 0.8, 0.3);
    const [line] = await drawings(page);
    const drawn = await page.evaluate((p) => {
      const c = window.__chartwick.chart();
      return c.data.bars.some((b) => b.srcFrom === p.t);
    }, line.points[0]);
    t.ok(drawn && line.points[0].t > line.points[1].t, 'the first point stayed on its bar when older ones came in front');
    await run(page, 'drawing.removeAll');
    await run(page, 'chart.reset');
    await still(page);
  });

  await t.step('Ctrl with the eraser takes a piece out of a brush stroke', async () => {
    await draw(page, r, 'brush', [0.3, 0.3, 0.7, 0.3]);
    const [d] = await drawings(page);
    const px = await page.evaluate(() => {
      const m = window.__chartwick.chart().plugin('drawings');
      const ctx = m.context('main');
      const { points } = m.list()[0];
      // A place on the line itself: halfway along the segment in the middle
      const i = Math.floor(points.length / 2);
      const [a, b] = [points[i - 1], points[i]];
      return [(ctx.xf(a.t) + ctx.xf(b.t)) / 2, (ctx.y(a.p) + ctx.y(b.p)) / 2];
    });
    await run(page, 'drawing.eraser');
    await page.keyboard.down('Control');
    await page.mouse.move(r.x + px[0], r.y + px[1] - 30);
    await page.mouse.down();
    await page.mouse.move(r.x + px[0], r.y + px[1] + 30, { steps: 12 });
    await page.mouse.up();
    await page.keyboard.up('Control');
    await page.keyboard.press('Escape');
    const parts = await drawings(page);
    t.equal(parts.length, 2, 'two pieces');
    t.ok(parts.some((x) => x.id === d.id), 'one goes on as the old drawing');
    await run(page, 'edit.undo');
    t.equal((await drawings(page)).map((x) => [x.id, x.points.length]), [[d.id, d.points.length]], 'one undo puts it together');
    await run(page, 'drawing.removeAll');
  });

  await t.step('writing with Alt held fades and is not stored', async () => {
    const seen = () => page.evaluate(() => window.__chartwick.chart().plugin('drawings').overlay('main', window.__chartwick.chart().plugin('drawings').context('main')).shapes.length);
    await page.keyboard.down('Alt');
    await page.mouse.move(...at(r, 0.4, 0.4));
    await page.mouse.down();
    await page.mouse.move(...at(r, 0.5, 0.3), { steps: 8 });
    await page.mouse.move(...at(r, 0.6, 0.5), { steps: 8 });
    await page.mouse.up();
    await page.keyboard.up('Alt');
    t.equal([await seen(), (await drawings(page)).length], [1, 0], 'on the screen only');
    await t.shot(page, 'ink');
    await settle(page, 4200);
    t.equal(await seen(), 0, 'gone after some seconds');
  });

  await t.step('hotkeys and Shift while drawing', async () => {
    await run(page, 'chart.reset');
    await still(page);
    const keys = { 'Alt+t': 'trendline', 'Alt+h': 'hline', 'Alt+j': 'hray', 'Alt+v': 'vline', 'Alt+c': 'cross', 'Alt+f': 'fib', 'Alt+Shift+R': 'rectangle' };
    // Over the chart those with one point are done at once: habits.mjs. Beside it they are the tool, like a button.
    await page.mouse.move(700, 15);
    for (const [key, tool] of Object.entries(keys)) {
      await page.keyboard.press(key);
      t.equal(await page.evaluate((x) => window.__chartwick.commands.get(`drawing.tool.${x}`).checked(), tool), true, `${key} takes ${tool}`);
      await page.keyboard.press('Escape');
    }
    /** A drawing made with Shift held for its second point, in pixels */
    const shifted = async (tool, to) => {
      await run(page, 'drawing.removeAll');
      await run(page, `drawing.tool.${tool}`);
      await click(page, r, 0.4, 0.4);
      await page.keyboard.down('Shift');
      await page.mouse.move(...at(r, ...to), { steps: 4 });
      await click(page, r, ...to);
      await page.keyboard.up('Shift');
      return page.evaluate(() => {
        const m = window.__chartwick.chart().plugin('drawings');
        const ctx = m.context('main');
        const [a, b] = m.list()[0].points;
        return { dx: Math.abs(ctx.x(b.t) - ctx.x(a.t)), dy: Math.abs(ctx.y(b.p) - ctx.y(a.p)), spacing: ctx.spacing };
      });
    };
    const level = await shifted('trendline', [0.6, 0.42]);
    t.ok(level.dy < 0.6 && level.dx > 100, `level (${JSON.stringify(level)})`);
    const slope = await shifted('trendline', [0.55, 0.57]);
    t.ok(Math.abs(slope.dx - slope.dy) <= slope.spacing, `45° (${JSON.stringify(slope)})`);
    const square = await shifted('rectangle', [0.5, 0.7]);
    t.ok(Math.abs(square.dx - square.dy) <= square.spacing, `a square (${JSON.stringify(square)})`);
    await run(page, 'drawing.removeAll');
  });

  await t.step('VWAP: a new anchor; a table pinned to the screen', async () => {
    await run(page, 'drawing.tool.avwap');
    await click(page, r, 0.3, 0.5);
    const [first] = await drawings(page);
    await run(page, 'drawing.anchorAgain', { ids: [first.id] });
    await click(page, r, 0.6, 0.5);
    const list = await drawings(page);
    t.equal([list.length, list[0].id], [1, first.id], 'still the same drawing');
    t.ok(list[0].points[0].t > first.points[0].t, 'from another bar');
    await run(page, 'edit.undo');
    t.equal((await drawings(page))[0].points, first.points, 'one undo');
    await run(page, 'drawing.removeAll');
    await run(page, 'drawing.tool.table');
    await click(page, r, 0.4, 0.4);
    const where = () => page.evaluate(() => {
      const m = window.__chartwick.chart().plugin('drawings');
      const [d] = m.list();
      return m.layer('main').shapes(d)[0].pts[0];
    });
    const a = await where();
    await run(page, 'drawing.pin', { ids: [(await drawings(page))[0].id] });
    const b = await where();
    t.ok(Math.abs(a.x - b.x) < 2 && Math.abs(a.y - b.y) < 2, 'stays where it was');
    await page.mouse.move(...at(r, 0.8, 0.8));
    await page.mouse.wheel(0, 300);
    await still(page);
    t.equal(await where(), b, 'does not scroll with the chart');
    await run(page, 'drawing.removeAll');
    await run(page, 'chart.reset');
    await still(page);
  });

  await t.step('percent scale', async () => {
    await run(page, 'chart.scale.percent');
    await settle(page);
    await draw(page, r, 'fib', [0.3, 0.3, 0.5, 0.6]);
    const [d] = await drawings(page);
    const y = await page.evaluate((p) => {
      const m = window.__chartwick.chart().plugin('drawings');
      const ctx = m.context('main');
      return ctx.y(p) / ctx.h;
    }, d.points[0].p);
    t.ok(Math.abs(y - 0.6) < 0.01, `stored as a price, drawn where it was clicked (${y})`);
    // The same price as a line of the library: both labels must say the same.
    await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const m = c.plugin('drawings');
      const p = m.context('main').p(m.context('main').h * 0.8);
      m.add([{ ...m.blank('hline', 'main'), points: [{ t: c.data.last.time, p }] }]);
      window.__line = c.mainSeries().createPriceLine({ price: p * 1.02, color: '#f00', title: 'same' });
    });
    await t.shot(page, 'percent');
    await page.evaluate(() => window.__chartwick.chart().mainSeries().removePriceLine(window.__line));
    await run(page, 'chart.scale.percent');
    await run(page, 'drawing.removeAll');
  });

  await t.step('sync between the charts of a layout', async () => {
    await run(page, 'layout.grid', { id: '2v' });
    await page.waitForFunction(() => window.__chartwick.workspace.all().length === 2 && window.__chartwick.workspace.all().every((c) => c.data.length > 0));
    await page.evaluate(() => {
      const { workspace } = window.__chartwick;
      for (const c of workspace.all()) if (c !== workspace.active()) workspace.setSymbol(workspace.active().symbol, c);
    });
    await page.waitForFunction(() => new Set(window.__chartwick.workspace.all().map((c) => c.symbol)).size === 1);
    await settle(page, 800);
    const q = await plot(page);
    await draw(page, q, 'rectangle', [0.3, 0.3, 0.5, 0.5]);
    const sum = async () => (await counts(page)).toSorted((a, b) => a - b);
    t.equal(await sum(), [0, 1], 'only on its own chart');
    const [d] = await drawings(page);
    await run(page, 'drawing.sync', { ids: [d.id], mode: 'layout' });
    t.equal(await sum(), [1, 1], 'on both charts of the layout');
    await t.shot(page, 'sync');
    await run(page, 'drawing.sync', { ids: [d.id], mode: 'global' });
    t.equal(await sum(), [1, 1], 'on both, for all layouts');
    await run(page, 'edit.undo');
    await run(page, 'edit.undo');
    t.equal(await sum(), [0, 1], 'undone');
    await run(page, 'drawing.removeAll');
    await run(page, 'layout.grid', { id: '1' });
    await page.waitForFunction(() => window.__chartwick.workspace.all().length === 1);
  });

  await t.step('light theme, Chinese', async () => {
    const light = await t.open({ theme: 'light', lang: 'zh-CN' });
    const w = await plot(light);
    const all = await toolList(light);
    const some = ['infoline', 'hline', 'channel', 'pitchfork', 'fib', 'xabcd', 'elliott5', 'rectangle', 'long', 'callout', 'pricelabel', 'datepricerange', 'forecast', 'avwap', 'table', 'icon'].filter((x) => all.includes(x));
    for (const [k, id] of some.entries()) {
      const x = 0.04 + (k % 4) * 0.24;
      const y = 0.12 + Math.floor(k / 4) * 0.22;
      await draw(light, w, id, [x, y, x + 0.14, y + 0.13], '支撑位 text');
    }
    await light.keyboard.press('Escape');
    await light.mouse.move(...at(w, 0.99, 0.99));
    await settle(light);
    await t.shot(light, 'light');
    await light.click('[data-draw="fib"]', { button: 'right' });
    await light.waitForSelector('.draw-flyout .menu-item');
    await t.shot(light, 'light-menu');
    const missing = await light.evaluate(() => Array.from(document.querySelectorAll('.menu-label, .menu-header'), (e) => e.textContent).filter((x) => /^[a-z]+\.[\w.]+$/i.test(x)));
    t.equal(missing, [], 'every name is translated');
    await light.keyboard.press('Escape');
    await run(light, 'drawing.removeAll');
  });
}

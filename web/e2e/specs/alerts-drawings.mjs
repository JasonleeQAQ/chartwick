/** Alerts on drawings of the real drawing layer: menu, quick bar, Alt+A, each shape, following a move, firing, deletion. */
import { DESKTOP } from '../lib.mjs';
import { spot } from './drawing-menu.mjs';
import { run, still } from './drawing.mjs';

export const serverArgs = ['-tick', '0'];

export default async function alertsOnDrawings(t) {
  const page = await t.open({ viewport: DESKTOP });
  const send = (method, path, body) =>
    page.evaluate(([m, p, b]) => fetch(p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }).then((r) => r.json()), [method, path, body]);
  const tick = (symbol, price) => fetch(`${t.server.url}/__fixture/price`, { method: 'POST', body: JSON.stringify({ symbol, price }) });
  const list = () => send('GET', '/api/alerts').then((r) => r.alerts);
  const until = async (what, fn) => {
    for (let i = 0; i < 100; i++) {
      const got = await fn();
      if (got) return got;
      await page.waitForTimeout(100);
    }
    throw new Error(`${what}: ${JSON.stringify(await list())}`);
  };
  const field = (name) => page.locator(`.alert-dialog [data-f="${name}"]`);
  const item = (id) => page.locator(`.menu [data-item="${id}"]`);
  const save = async () => {
    const before = new Set((await list()).map((a) => a.id));
    await page.click('.alert-dialog button[type="submit"]');
    await page.waitForSelector('.alert-dialog', { state: 'detached' });
    return (await list()).find((a) => !before.has(a.id));
  };
  /** Draws with the layer itself; prices are parts of the last close, times bars back from the last. */
  const draw = (tool, points) =>
    page.evaluate(([name, list]) => {
      const c = window.__chartwick.chart();
      const m = c.plugin('drawings');
      const last = c.data.last;
      const d = { id: `e2e-${name}`, tool: name, pane: 'main', points: list.map(([back, part]) => ({ t: last.time - back * 86400, p: last.close * part })), style: {}, z: 0, createdAt: Date.now() };
      m.add([d]);
      return d.id;
    }, [tool, points]);

  await send('POST', '/api/alerts/bulk', { action: 'delete', filter: {} });
  await run(page, 'chart.interval', { tf: '1D' });
  await page.waitForFunction(() => window.__chartwick.chart().tf === '1D' && window.__chartwick.chart().data.length > 100);
  await still(page);
  const symbol = await page.evaluate(() => window.__chartwick.chart().symbol);
  const close = await page.evaluate(() => window.__chartwick.chart().data.last.close);

  const tools = [
    ['hline', [[0, 1.03]], 'level'],
    ['trendline', [[60, 0.98], [10, 1.02]], 'line'],
    ['rectangle', [[50, 1.04], [20, 1.01]], 'box'],
    ['channel', [[60, 1.0], [10, 1.02], [60, 0.97]], 'channel'],
    ['fib', [[60, 0.95], [10, 1.05]], 'levels'],
  ];
  const made = {};
  for (const [tool, points, shape] of tools) {
    await t.step(`${tool}: from its menu`, async () => {
      const id = await draw(tool, points);
      await still(page);
      const at = await spot(page, id);
      t.ok(at, 'the drawing can be hit');
      await page.mouse.click(...at, { button: 'right' });
      await item('alert.create').waitFor();
      if (tool === 'fib') await t.shot(page, 'menu');
      await item('alert.create').click();
      await page.waitForSelector('.alert-dialog');
      // Lines and boxes drawn in the past are over: the editor says so before the alert is made.
      t.equal(await page.locator('.alert-dialog [data-hint="ended"]').count(), ['line', 'box', 'channel'].includes(shape) ? 1 : 0, 'says that the drawing is over');
      if (tool === 'fib') {
        const shown = (await field('c0.right.level').locator('option').evaluateAll((l) => l.map((o) => Number(o.value)))).sort((a, b) => a - b);
        t.equal(shown, [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236], 'the levels the drawing shows');
      }
      await t.shot(page, tool);
      const a = await save();
      const d = a.conditions[0].right.drawing;
      t.equal([a.type, d.shape, d.id, Boolean(d.docId)], ['drawing', shape, id, true], JSON.stringify(a));
      made[tool] = a.id;
      await run(page, 'drawing.remove', { ids: [id] });
    });
  }

  await t.step('deleted drawings: their alerts stay and say so', async () => {
    await until('gone', async () => (await list()).filter((a) => a.conditions[0].right.drawing.gone).length === tools.length);
    await send('POST', '/api/alerts/bulk', { action: 'delete', filter: {} });
  });

  await t.step('quick bar and Alt+A; the alert follows a move and fires where the line is now', async () => {
    const id = await draw('hline', [[0, 1.03]]);
    await still(page);
    await page.mouse.click(...(await spot(page, id)));
    await page.locator('.quickbar [data-bar="alert"]').click();
    await page.waitForSelector('.alert-dialog');
    await t.shot(page, 'quickbar');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.alert-dialog', { state: 'detached' });
    await page.keyboard.press('Alt+a');
    await page.waitForSelector('.alert-dialog');
    const a = await save();
    t.equal(a.conditions[0].right.drawing?.id, id, 'the selected drawing');

    const from = await spot(page, id);
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(from[0], from[1] - 40, { steps: 8 });
    await page.mouse.up();
    const now = await page.evaluate((i) => window.__chartwick.chart().plugin('drawings').get(i).points[0].p, id);
    t.ok(now > close * 1.031, `moved up to ${now}`);
    await until('the alert follows', async () => Math.abs((await list())[0].conditions[0].right.drawing.points[0].p - now) < 1e-6);
    await tick(symbol, close * 1.0301);
    await page.waitForTimeout(1500);
    t.equal((await list())[0].triggerCount ?? 0, 0, 'not where the line was');
    await tick(symbol, now * 1.001);
    await until('fires', async () => ((await list())[0].triggerCount ?? 0) > 0);
    await t.shot(page, 'fired');
  });
}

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
    ['avwap', [[40, 1.0]], 'vwap'],
  ];
  const made = {};
  for (const [tool, points, shape] of tools) {
    await t.step(`${tool}: from its menu`, async () => {
      const id = await draw(tool, points);
      await still(page);
      const at = await spot(page, id);
      t.ok(at, 'the drawing can be hit');
      await page.mouse.click(...at, { button: 'right' });
      await item('alert.create').first().waitFor();
      if (tool === 'fib') await t.shot(page, 'menu');
      t.equal(await item('alert.create').count(), tool === 'fib' ? 2 : 1, 'a second entry only for the levels of a Fibonacci drawing');
      await item('alert.create').first().click();
      await page.waitForSelector('.alert-dialog');
      // Lines and boxes drawn in the past are over: the editor says so before the alert is made.
      t.equal(await page.locator('.alert-dialog [data-hint="ended"]').count(), ['line', 'box', 'channel'].includes(shape) ? 1 : 0, 'says that the drawing is over');
      if (tool === 'fib') {
        const shown = (await field('c0.right.level').locator('option').evaluateAll((l) => l.map((o) => o.value)));
        t.equal(shown.shift(), 'any', 'any of them comes first');
        t.equal(shown.map(Number).sort((a, b) => a - b), [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236], 'the levels the drawing shows');
      }
      if (tool === 'avwap') {
        const lines = await field('c0.right.band').locator('option').evaluateAll((l) => l.map((o) => o.value));
        t.equal(lines, ['', 'b0:upper', 'b0:lower', 'b0:both'], 'the line and the band that is shown');
      }
      await t.shot(page, tool);
      if (['line', 'box', 'channel'].includes(shape)) {
        const before = (await list()).length;
        await page.click('.alert-dialog button[type="submit"]');
        await page.waitForSelector('.alert-dialog .form-error:not([hidden])');
        t.equal((await list()).length, before, 'none is made that could never fire');
        await t.shot(page, `${tool}-ended`);
        await field('extend').click();
        await page.waitForSelector('.alert-dialog [data-hint="ended"]', { state: 'detached' });
      }
      const a = await save();
      await until('says where it is', async () => (await list()).find((x) => x.id === a.id).now?.[0].right > 0);
      const d = a.conditions[0].right.drawing;
      t.equal([a.type, d.shape, d.id, Boolean(d.docId)], ['drawing', shape, id, true], JSON.stringify(a));
      t.ok(d.mod > 0, 'and which version of it, so that no older one is followed');
      made[tool] = a.id;
      await run(page, 'drawing.remove', { ids: [id] });
    });
  }

  await t.step('the list says where each line is now, and how far the price is from it', async () => {
    await run(page, 'panel.alerts');
    for (const [tool, id] of Object.entries(made)) {
      const cell = page.locator(`[data-distance="${id}"]`);
      await cell.waitFor();
      await until(`${tool} in the list`, async () => {
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        return / at [\d,.–]+ · .*%/.test((await cell.textContent()) ?? '');
      });
    }
    await t.shot(page, 'where');
  });

  await t.step('a VWAP is where the chart has it, and Fibonacci levels follow a logarithmic scale', async () => {
    const drawn = (tool, points, style) =>
      page.evaluate(([name, list, look]) => {
        const c = window.__chartwick.chart();
        const m = c.plugin('drawings');
        const d = { id: `e2e-log-${name}`, tool: name, pane: 'main', points: list.map(([back, part]) => ({ t: c.data.last.time - back * 86400, p: c.data.last.close * part })), style: look, z: 0, createdAt: Date.now() };
        m.add([d]);
        return d.id;
      }, [tool, points, style]);
    const right = async (id) => {
      await run(page, 'alert.create', { drawingId: id });
      await page.waitForSelector('.alert-dialog');
      const a = await save();
      return until('where it is', async () => (await list()).find((x) => x.id === a.id).now?.[0].right);
    };
    const near = (got, want, what) => t.ok(Math.abs(got / want - 1) < 1e-6, `${what}: ${got}, on the chart ${want}`);
    const vwap = await right(await drawn('avwap', [[40, 1.0]], {}));
    const want = await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const from = c.data.bars.findLastIndex((b) => b.time <= c.data.last.time - 40 * 86400);
      const bars = c.data.bars.slice(from);
      return bars.reduce((s, b) => s + (b.volume * (b.high + b.low + b.close)) / 3, 0) / bars.reduce((s, b) => s + b.volume, 0);
    });
    near(vwap, want, 'VWAP');
    await page.evaluate(() => window.__chartwick.chart().scales.set('main', { mode: 'log' }));
    const fib = await right(await drawn('fib', [[60, 0.5], [10, 1.5]], { logLevels: true }));
    near(fib, close * 1.5 * (0.5 / 1.5) ** 0.618, 'level 0.618');
    await page.evaluate(() => window.__chartwick.chart().scales.set('main', { mode: 'normal' }));
    await run(page, 'drawing.remove', { ids: ['e2e-log-avwap', 'e2e-log-fib'] });
  });

  await t.step('deleted drawings: their alerts stay and say so', async () => {
    await until('gone', async () => (await list()).filter((a) => a.conditions[0].right.drawing.gone).length === tools.length + 2);
    await send('POST', '/api/alerts/bulk', { action: 'delete', filter: {} });
  });

  await t.step('any level of a Fibonacci drawing: from its menu, by name, each level by itself, and one of them again', async () => {
    const id = await draw('fib', [[60, 0.9], [10, 1.1]]); // 0.5 is at the last close, 0.382 above it
    await still(page);
    await page.mouse.click(...(await spot(page, id)), { button: 'right' });
    await item('alert.create').filter({ hasText: 'any of its levels' }).click();
    await page.waitForSelector('.alert-dialog');
    t.equal(await field('c0.right.level').inputValue(), 'any', 'chosen in the form');
    await page.locator('.alert-dialog [data-hint="plan"]').waitFor();
    await field('trigger').selectOption('every');
    await t.shot(page, 'any-level');
    const a = await save();
    const d = a.conditions[0].right.drawing;
    t.equal(d.levels, [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236], 'the levels it shows');
    await page.locator(`[data-alert="${a.id}"] .alert-summary`).filter({ hasText: 'any Fibonacci level' }).waitFor();
    const fired = async () => (await send('GET', '/api/alerts/log')).entries.filter((e) => e.alertId === a.id);
    const [from, to] = [close * 1.1, close * 0.9]; // level 0 and level 1
    const at = (ratio) => from + (to - from) * ratio;
    await tick(symbol, at(0.45));
    await tick(symbol, at(0.37));
    const [first] = await until('fires at 0.382', async () => { const l = await fired(); return l.some((e) => e.parts?.includes('0.382')) && l; });
    t.ok(first.message.includes('Fibonacci level 0.382'), first.message);
    await page.locator('.toast').filter({ hasText: 'Fibonacci level 0.382' }).first().waitFor();
    await t.shot(page, 'any-level-fired');
    t.equal((await list())[0].status, 'active', 'it waits for the others');
    await run(page, 'alert.edit', { ids: [a.id] });
    await page.waitForSelector('.alert-dialog');
    t.equal(await field('c0.right.level').inputValue(), 'any', 'opened again');
    await field('c0.right.level').selectOption('0.618');
    await page.click('.alert-dialog button[type="submit"]');
    await page.waitForSelector('.alert-dialog', { state: 'detached' });
    const one = (await list())[0].conditions[0].right.drawing;
    t.equal([one.level, one.levels], [0.618, undefined], 'one level again');

    // What is written at a level can be told with it.
    await page.evaluate((i) => {
      const m = window.__chartwick.chart().plugin('drawings');
      m.update([i], 'x', (x) => ({ ...x, data: { ...x.data, texts: { l4: 'buy half here' } } })); // 0.618
    }, id);
    await run(page, 'alert.edit', { ids: [a.id] });
    await page.waitForSelector('.alert-dialog');
    await field('message').fill('Go: ');
    await field('placeholder').click();
    await t.shot(page, 'level-text');
    await item('level.text').click();
    t.equal(await field('message').inputValue(), 'Go: {{level.text}}', 'put in from the menu');
    await page.click('.alert-dialog button[type="submit"]');
    await page.waitForSelector('.alert-dialog', { state: 'detached' });
    await fetch(`${t.server.url}/__fixture/clock`, { method: 'POST', body: JSON.stringify({ advance: 90 }) }); // it waits a minute after it has told
    await tick(symbol, at(0.6));
    await page.waitForTimeout(600);
    await tick(symbol, at(0.63));
    await until('told with the words', async () => (await fired()).some((e) => e.message === 'Go: buy half here'));
    await run(page, 'drawing.remove', { ids: [id] });
    await send('POST', '/api/alerts/bulk', { action: 'delete', filter: {} });
    await tick(symbol, close);
    await page.waitForFunction((x) => Math.abs(window.__chartwick.chart().data.last.close / x - 1) < 1e-4, close);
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

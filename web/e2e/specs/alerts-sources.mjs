import { DESKTOP } from '../lib.mjs';
import { closeMenus } from '../menus.mjs';

const SIGNALS = `//@version=6
indicator("My signals", overlay=false)
plot(close - 100, "Fast")
plot(close - 200, "Slow")
alertcondition(close > 2 * close[1], "Doubled", "{{ticker}} doubled")
if close > 3 * close[1]
    alert("Tripled at " + str.tostring(close), alert.freq_once_per_bar)
`;
const STRATEGY = `//@version=6
strategy("My strategy", overlay=true)
if close > 2 * close[1]
    strategy.entry("L", strategy.long)
`;

/** Alerts on scripts, indicators in their own pane, drawings and sessions, and every other way to the dialog. */
export default async function (t) {
  const page = await t.open({ viewport: DESKTOP });
  const send = (method, path, body) =>
    page.evaluate(([m, p, b]) => fetch(p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }).then((r) => r.json()), [method, path, body]);
  const tick = (symbol, price) => fetch(`${t.server.url}/__fixture/price`, { method: 'POST', body: JSON.stringify({ symbol, price }) });
  const list = () => send('GET', '/api/alerts').then((r) => r.alerts);
  const clear = () => send('POST', '/api/alerts/bulk', { action: 'delete', filter: {} });
  const until = async (what, fn) => {
    for (let i = 0; i < 100; i++) {
      const got = await fn();
      if (got) return got;
      await page.waitForTimeout(100);
    }
    throw new Error(`${what}: ${JSON.stringify(await list())}`);
  };
  const run = (id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
  const field = (name) => page.locator(`.alert-dialog [data-f="${name}"]`);
  const item = (id) => page.locator(`.menu [data-item="${id}"]`);
  const dialog = () => page.waitForSelector('.alert-dialog');
  const close = async () => {
    await page.keyboard.press('Escape');
    await page.waitForSelector('.alert-dialog', { state: 'detached' });
  };
  const save = async () => {
    const before = new Set((await list()).map((a) => a.id));
    await page.click('.alert-dialog button[type="submit"]');
    await page.waitForSelector('.alert-dialog', { state: 'detached' });
    return (await list()).find((a) => !before.has(a.id));
  };
  const right = async (locator, position) => {
    await locator.click({ button: 'right', position });
    await item('alert.create').first().waitFor();
  };
  /** Something in the pane of the script: its id, its place on the screen, its value there. */
  const sub = (part = 0.5) =>
    page.evaluate((f) => {
      const c = window.__chartwick.chart();
      const m = c.plugin('indicators');
      const pane = m.paneOf(m.list().find((i) => /My signals/.test(m.title(i.key))).key);
      const root = c.root.getBoundingClientRect();
      const r = c.panes.rect(pane);
      return { pane, x: root.left + r.left + r.width * 0.5, y: root.top + r.top + r.height * f, value: c.panes.yToPrice(pane, r.height * f) };
    }, part);

  await clear();
  const symbol = await page.evaluate(() => window.__chartwick.chart().symbol);
  const signals = await send('POST', '/api/scripts', { name: 'My signals', source: SIGNALS });
  const strategy = await send('POST', '/api/scripts', { name: 'My strategy', source: STRATEGY });
  t.ok(signals.id && strategy.id && !signals.compileError && !strategy.compileError, JSON.stringify([signals.compileError, strategy.compileError]));
  await run('chart.interval', { tf: '1m' });
  await run('indicator.add', { id: signals.id, name: 'My signals' });
  await page.waitForFunction(() => {
    const m = window.__chartwick.chart().plugin('indicators');
    const i = m.list()[0];
    return i && m.result(i.key)?.plots.length === 2 && window.__chartwick.chart().tf === '1m';
  });
  await page.waitForTimeout(500);

  await t.step('from the legend row of an indicator; its line in its own pane, dragged', async () => {
    const row = page.locator('.legend-row[data-row]').filter({ hasText: 'My signals' });
    await right(row);
    await t.shot(page, 'legend-menu');
    await item('alert.create').click();
    await dialog();
    await page.waitForFunction(() => document.querySelector('.alert-dialog [data-f="c0.right.value"]')?.value);
    t.equal(await field('c0.left.plot').inputValue(), 'plot:0', 'the first line');
    const at = await sub(0.4);
    await field('c0.right.value').fill(at.value.toFixed(2));
    await t.shot(page, 'indicator');
    const a = await save();
    t.equal([a.type, a.tf, a.conditions[0].left.plotTitle], ['indicator', '1m', 'Fast'], 'saved');
    await page.waitForFunction((p) => window.__chartwick.chart().plugin('alert-lines').layer(p)?.layout.lines.length === 1, at.pane);
    const from = await sub(0.4);
    const y = await page.evaluate(([p, v]) => {
      const c = window.__chartwick.chart();
      return c.root.getBoundingClientRect().top + c.panes.rect(p).top + c.panes.priceToY(p, v);
    }, [at.pane, a.conditions[0].right.value]);
    await page.mouse.move(from.x, y);
    await page.waitForTimeout(80);
    await t.shot(page, 'sub-pane-line');
    await page.mouse.down();
    await page.mouse.move(from.x, y + 12, { steps: 5 });
    await page.mouse.up();
    await until('moved', async () => (await list())[0].conditions[0].right.value < a.conditions[0].right.value);
  });

  await t.step('at a value of the pane: right click and +', async () => {
    const at = await sub(0.8);
    await page.mouse.click(at.x - 200, at.y, { button: 'right' });
    await item('alert.create').first().waitFor();
    await t.shot(page, 'pane-menu');
    await item('alert.create').first().click();
    await dialog();
    const got = Number(await field('c0.right.value').inputValue());
    t.ok(Math.abs(got - at.value) < Math.abs(at.value) * 0.01, `${got} at ${at.value}`);
    await close();
    await page.mouse.move(at.x - 100, at.y - 6);
    await page.mouse.move(at.x - 90, at.y - 6);
    const b = await page.locator('.plus-btn').boundingBox();
    await page.mouse.move(b.x + 10, b.y + 10, { steps: 3 });
    await page.mouse.click(b.x + 10, b.y + 10);
    await item('alert.create').first().click();
    await dialog();
    t.ok((await field('c0.left').inputValue()).startsWith('script:'), 'the indicator is watched');
    await close();
  });

  await t.step('one line against another, and the conditions of the script', async () => {
    await clear();
    await run('alert.create', {});
    await dialog();
    await field('c0.left').selectOption(`script:${signals.id}`);
    await field('c0.left.plot').waitFor();
    await field('c0.right').selectOption(`script:${signals.id}`);
    await page.waitForFunction(() => document.querySelector('.alert-dialog [data-f="c0.right.plot"]')?.value === 'plot:1');
    await t.shot(page, 'line-and-line');
    const offered = await field('c0.left.plot').locator('option').evaluateAll((l) => l.map((o) => o.value));
    t.equal(offered, ['plot:0', 'plot:1', 'condition:0', 'alert'], 'what the script offers');
    await field('c0.left.plot').selectOption('condition:0');
    t.equal(await field('c0.op').count(), 0, 'no operator');
    await field('trigger').selectOption('once');
    const a = await save();
    t.equal([a.type, a.conditions[0].op, a.conditions[0].left.type], ['script', 'fires', 'condition'], 'on a condition');
    await run('alert.create', {});
    await dialog();
    await field('c0.left').selectOption(`script:${signals.id}`);
    await field('c0.left.plot').selectOption('alert');
    t.equal(await field('trigger').count(), 0, 'the script sets the pace');
    await t.shot(page, 'alert-calls');
    const b = await save();
    t.equal([b.conditions[0].left.type, b.trigger], ['alert', 'every'], 'on alert()');
    await run('alert.create', {});
    await dialog();
    await field('c0.left').selectOption(`script:${strategy.id}`);
    await until('order fills', async () => (await field('c0.left.plot').locator('option[value="order"]').count()) === 1);
    await field('c0.left.plot').selectOption('order');
    await field('placeholder').click();
    await t.shot(page, 'order-placeholders');
    await item('strategy.order.action').click();
    t.equal(await field('message').inputValue(), '{{strategy.order.action}}', 'placeholder of an order');
    const orders = await save();
    t.equal(orders.type, 'strategy', 'on order fills');
    // It would fire too if a minute ends here, and the log is counted below.
    t.equal((await send('PATCH', `/api/alerts/${orders.id}`, { enabled: false })).enabled, false, 'paused');
    const last = await page.evaluate(() => window.__chartwick.chart().data.last.close);
    await page.waitForTimeout(1500);
    await tick(symbol, last * 3.5);
    const texts = await until('fired', async () => {
      const l = (await send('GET', '/api/alerts/log')).entries.map((e) => e.message);
      return l.length >= 2 && l;
    });
    t.ok(texts.some((m) => /SPX doubled$/.test(m)) && texts.some((m) => /^Tripled at /.test(m)), JSON.stringify(texts));
    await t.shot(page, 'scripts-fired');
    await tick(symbol, last);
  });

  await t.step('the menu of the log, and of several rows', async () => {
    await page.click('[data-panel-button="alerts"]');
    await page.click('[data-panel="alerts"] [data-tab="log"]');
    const rows = (n) => page.waitForFunction((k) => document.querySelectorAll('[data-log]').length === k, n);
    const more = async (sub) => {
      await page.click('[data-command="alert.menu"]');
      await page.waitForSelector('.menu-pop');
      if (sub) await page.hover(`.menu .menu-item:has-text("${sub}")`);
    };
    await rows(2);
    await more('Show in the log');
    await t.shot(page, 'log-more');
    await item('alert.log.column').nth(1).click();
    await page.waitForFunction(() => !document.querySelector('[data-log] .alert-summary'));
    // The menu is still open, for the next column.
    await item('alert.log.column').nth(1).click();
    await page.waitForSelector('[data-log] .alert-summary');
    await closeMenus(page);
    await more('Type');
    await item('alert.log.type').nth(1).click();
    await rows(0);
    await more('Type');
    await item('alert.log.type').nth(0).click();
    await rows(2);
    await run('chart.interval', { tf: '5m' });
    await more();
    await item('alert.log.tf').click();
    await rows(0);
    await run('chart.interval', { tf: '1m' });
    await rows(2);
    await more();
    await item('alert.log.tf').click();
    await more();
    await item('alert.log.symbol').click();
    await rows(2);
    await more();
    await item('alert.log.symbol').click();
    await page.fill('.alert-search', 'tripled');
    await rows(1);
    await page.fill('.alert-search', '');
    await rows(2);
    await more();
    await Promise.all([page.waitForEvent('download'), item('alert.log.export').click()]);
    await more();
    await item('alert.log.clear').click();
    await page.click('.dialog .btn.danger, .dialog .btn.primary');
    await rows(0);
    await page.click('[data-panel="alerts"] [data-tab="list"]');
    const n = (await list()).length;
    const two = async () => {
      await page.locator('[data-alert]').nth(0).click();
      await page.locator('[data-alert]').nth(1).click({ modifiers: ['Control'] });
      await page.locator('[data-alert]').nth(1).click({ button: 'right' });
      await item('alert.delete').waitFor();
    };
    await two();
    await item('alert.clone').click();
    await until('two more', async () => (await list()).length === n + 2);
    await two();
    await item('alert.delete').click();
    await page.click('.dialog .btn.danger, .dialog .btn.primary');
    await until('two fewer', async () => (await list()).length === n);
    await page.click('[data-panel-button="watchlist"]');
  });

  await t.step('symbol search, session, a drawing', async () => {
    await clear();
    await run('alert.create', {});
    await dialog();
    await field('find').click();
    await page.locator('.search-input').fill('AAPL');
    await page.locator('.search-row[data-symbol$=":AAPL"]').first().click();
    await page.waitForFunction(() => /AAPL/.test(document.querySelector('.alert-dialog [data-f="symbol"]').value));
    t.equal(await page.evaluate(() => window.__chartwick.chart().symbol), symbol, 'the chart keeps its symbol');
    await field('session').waitFor();
    t.equal(await field('session').locator('option').evaluateAll((l) => l.map((o) => o.value)), ['', 'eth'], 'each session once');
    await field('session').selectOption('eth');
    t.ok(Math.abs(Number(await field('c0.right.value').inputValue()) - 201) < 20, 'the value is a price of the new symbol');
    await t.shot(page, 'session');
    const a = await save();
    t.ok(/AAPL/.test(a.symbol) && a.session === 'eth', JSON.stringify(a));

    const drawing = await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const n = Math.floor(c.data.last.time);
      const p = c.data.last.close;
      return { id: 'x', docId: '', tool: 'channel', shape: 'channel', extendRight: true, points: [{ t: n - 3600, p: p * 1.01 }, { t: n, p: p * 1.01 }, { t: n, p: p * 1.005 }] };
    });
    await run('alert.create', { drawing });
    await dialog();
    t.equal([await field('c0.op').inputValue(), await field('c0.right.edge').inputValue()], ['entering', ''], 'a channel has two edges');
    await field('c0.right.edge').selectOption('upper');
    await field('c0.op').selectOption('crossing_up');
    await t.shot(page, 'drawing');
    const b = await save();
    t.equal([b.type, b.conditions[0].op, b.conditions[0].right.drawing.edge], ['drawing', 'crossing_up', 'upper'], 'on an edge');
  });

  await t.step('every other way to the dialog', async () => {
    const value = () => field('c0.right.value').inputValue().then(Number);
    await page.click('[data-command="alert.create"]');
    await dialog();
    await close();
    const at = await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const root = c.root.getBoundingClientRect();
      const r = c.panes.rect('main');
      return { x: root.left + r.left + r.width * 0.5, y: root.top + r.top + r.height * 0.6, axis: root.left + r.left + r.width + 25, price: c.panes.yToPrice('main', r.height * 0.6) };
    });
    await page.mouse.move(at.x, at.y);
    await page.waitForTimeout(80);
    await page.keyboard.press('Alt+a');
    await dialog();
    t.ok(Math.abs((await value()) / at.price - 1) < 0.002, 'Alt+A takes the price under the pointer');
    await close();
    await page.mouse.click(at.axis, at.y, { button: 'right' });
    await item('alert.create').waitFor();
    await t.shot(page, 'axis-menu');
    await item('alert.create').click();
    await dialog();
    t.ok(Math.abs((await value()) / at.price - 1) < 0.002, 'the price on the scale');
    await field('name').press('Control+Enter');
    await page.waitForSelector('.alert-dialog', { state: 'detached' });
    await right(page.locator('.legend-main'), { x: 20, y: 8 });
    await item('alert.create').click();
    await dialog();
    await close();
    const row = page.locator('.wl-row').nth(0);
    const other = await row.getAttribute('data-symbol');
    await right(row);
    await item('alert.create').click();
    await dialog();
    t.equal(await field('symbol').inputValue(), other, 'the symbol of the row');
    await close();
  });

  await t.step('double click and keys in the list', async () => {
    await page.click('[data-panel-button="alerts"]');
    const row = page.locator('[data-alert]').first();
    await row.dblclick();
    await dialog();
    await close();
    const n = (await list()).length;
    await row.focus();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Shift+Delete');
    await until('all gone, not asked', async () => (await list()).length === 0);
    await page.keyboard.press('Control+z');
    await until('and back', async () => (await list()).length === n);
    // Undone before the server has answered: still these, not those of an older step.
    const names = async () => (await list()).map((x) => JSON.stringify(x.conditions)).sort();
    const were = await names();
    await page.route('**/api/alerts/bulk', async (route) => {
      await new Promise((r) => setTimeout(r, 600));
      await route.continue();
    });
    await row.focus();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Shift+Delete');
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(1500);
    await until('back again', async () => (await list()).length === n);
    t.equal(await names(), were, 'the same alerts');
    await page.unroute('**/api/alerts/bulk');
  });

  await t.step('settings: only running alerts, colour of the lines', async () => {
    await clear();
    const p = await page.evaluate(() => window.__chartwick.chart().data.last.close);
    await send('POST', '/api/alerts', { symbol, conditions: [{ left: { type: 'price' }, op: 'crossing', right: { type: 'value', value: p } }], trigger: 'once', notify: { popup: true }, enabled: false });
    const lines = () => page.evaluate(() => window.__chartwick.chart().plugin('alert-lines').layer('main')?.layout.lines.length ?? 0);
    await until('a paused one is drawn', async () => (await lines()) === 1);
    await page.evaluate(() => window.__chartwick.commands.run('chart.settings', { chart: window.__chartwick.chart(), tab: 'trading' }));
    await page.waitForSelector('.dialog');
    await page.getByText('Only running alerts').click();
    await page.locator('.dialog .btn.primary').click();
    await until('and hidden', async () => (await lines()) === 0);
    await page.evaluate(() => window.__chartwick.chart().settings.update({ trading: { alertActive: false, alertColor: '#ff00ff' } }));
    await until('shown again', async () => (await lines()) === 1);
    await t.shot(page, 'colour');
  });

  await t.step('smooth with 40 alerts', async () => {
    await clear();
    await run('chart.interval', { tf: '1D' });
    await page.waitForTimeout(800);
    await page.evaluate(async ([s]) => {
      const c = window.__chartwick.chart();
      const h = c.panes.rect('main').height;
      for (let i = 0; i < 40; i++) {
        const value = c.roundToTick(c.panes.yToPrice('main', h * (0.05 + i * 0.022)));
        await fetch('/api/alerts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol: s, conditions: [{ left: { type: 'price' }, op: 'crossing', right: { type: 'value', value } }], trigger: 'once', notify: { popup: false }, enabled: true }) });
      }
    }, [symbol]);
    await page.waitForFunction(() => window.__chartwick.chart().plugin('alert-lines').layer('main')?.count === 40);
    await page.waitForTimeout(500);
    await t.shot(page, 'forty');
    const tabs = await page.locator('.alert-tabs').boundingBox();
    t.ok(tabs?.height >= 30, `the tabs over a long list are ${tabs?.height} px high`);
    const cost = await page.evaluate(() => {
      const layer = window.__chartwick.chart().plugin('alert-lines').layer('main');
      const { width, height } = window.__chartwick.chart().panes.rect('main');
      const context = Object.assign(document.createElement('canvas'), { width, height }).getContext('2d');
      const draw = layer.paneViews()[0].renderer().draw;
      let ms = Infinity;
      for (let run = 0; run < 10; run++) {
        const start = performance.now();
        for (let i = 0; i < 20; i++) draw({ useMediaCoordinateSpace: (f) => f({ context, mediaSize: { width, height } }) });
        ms = Math.min(ms, (performance.now() - start) / 20);
      }
      return { ms, bars: window.__chartwick.chart().data.length };
    });
    console.log(`    ${cost.ms.toFixed(2)} ms a frame for 40 alert lines (${cost.bars} bars)`);
    // Half a frame at 60 Hz, without a graphics card
    t.ok(cost.ms < 8, `${cost.ms} ms a frame`);
  });

  await t.step('what fired while no page was open', async () => {
    await clear();
    const last = await page.evaluate(() => window.__chartwick.chart().data.last.close);
    await tick(symbol, last * 1.001);
    await send('POST', '/api/alerts', { name: 'Missed', symbol, conditions: [{ left: { type: 'price' }, op: 'crossing', right: { type: 'value', value: last * 1.05 } }], trigger: 'once', notify: { popup: true }, enabled: true });
    await page.waitForTimeout(500);
    // Whatever fired so far has been seen.
    await page.click('[data-panel="alerts"] [data-tab="log"]');
    await page.waitForFunction(() => !document.title.startsWith('('));
    await page.waitForTimeout(1200);
    await page.goto('about:blank');
    await tick(symbol, last * 1.1);
    await page.waitForTimeout(1500);
    const again = await t.open({ viewport: DESKTOP });
    await again.waitForFunction(() => /^\(1\)/.test(document.title));
    await again.click('[data-panel-button="alerts"]');
    await again.click('[data-panel="alerts"] [data-tab="log"]');
    await again.waitForSelector('[data-log].unread');
    await t.shot(again, 'missed');
  });
}

/** What is drawn while something else is still on its way: another symbol, another layout, another tab, no connection. Nothing of it may be lost. */
import { ready, until } from '../lib.mjs';
import { click, draw, drawings, plot, run, selected } from './drawing.mjs';

const BARS = '**/api/bars*';
const DRAWINGS = '**/api/docs/drawings/**';
const HOME = 'US:AAPL';
const symbolOf = (page) => page.evaluate(() => window.__chartwick.chart().symbol);
const show = (page, symbol) => page.evaluate((s) => window.__chartwick.workspace.setSymbol(s), symbol);
const tools = async (page) => (await drawings(page)).map((d) => d.tool).sort();
const has = (page, list) => until(page, (want) => JSON.stringify(window.__chartwick.chart().plugin('drawings').list().map((d) => d.tool).sort()) === want, JSON.stringify(list.slice().sort()));
/** The bars on the chart are those of its symbol. */
const stands = (page, symbol) => page.waitForFunction((s) => { const c = window.__chartwick.chart(); return c.symbol.endsWith(s) && !c.stale && !c.loading && c.data.length > 0; }, symbol);
/** What the server has, by tool, in the document of this symbol. */
const stored = (page, symbol) =>
  page.evaluate(async (s) => {
    const id = `${window.__chartwick.workspace.id}~${s}`;
    const { docs } = await (await fetch('/api/docs/drawings')).json();
    return docs.some((d) => d.id === id) ? (await (await fetch(`/api/docs/drawings/${encodeURIComponent(id)}`)).json()).data.items.map((d) => d.tool).sort() : [];
  }, symbol);
/** Requests of this kind wait until the answer is let go. */
async function hold(page, pattern, method = 'GET') {
  let go;
  const held = new Promise((ok) => (go = ok));
  const wait = async (r) => {
    if (r.request().method() === method) await held;
    await r.continue().catch(() => undefined);
  };
  await page.route(pattern, wait);
  return async () => {
    go();
    await page.unroute(pattern, wait);
  };
}

export default async function (t) {
  // Requests that fail are what this is about.
  t.expected.push(/status of (500|502)/, /ERR_INTERNET_DISCONNECTED/, /ERR_FAILED/);
  const page = await t.open();
  const r = await plot(page);
  await show(page, HOME);
  await stands(page, HOME);
  const inSight = () =>
    page.evaluate(() => {
      const m = window.__chartwick.chart().plugin('drawings');
      const ctx = m.context('main');
      return m.list().every((d) => d.points.every((p) => { const y = ctx.y(p.p) / ctx.h; return y > 0 && y < 1; }));
    });

  await t.step('pasted right after a change of symbol, before its bars are there', async () => {
    await draw(page, r, 'rectangle', [0.4, 0.4, 0.6, 0.6]);
    await page.keyboard.press('Control+c');
    const go = await hold(page, BARS);
    await show(page, 'BTCUSD');
    await page.keyboard.press('Control+v');
    // The bars of the symbol before have gone by now.
    await page.waitForFunction(() => window.__chartwick.chart().late);
    await page.keyboard.press('Control+v');
    t.equal(await tools(page), [], 'there is no price to paste at yet');
    await go();
    await has(page, ['rectangle', 'rectangle']);
    t.ok(await inSight(), 'in sight, at prices of this symbol');
    const [a, b] = await drawings(page);
    t.ok(JSON.stringify(a.points) !== JSON.stringify(b.points), 'the second lies beside the first');
    t.equal((await selected(page)).length, 1, 'the last one is chosen');
    await t.shot(page, 'pasted-late');
    await run(page, 'drawing.removeAll');
  });

  await t.step('pasted in the very moment the bars come', async () => {
    await show(page, HOME);
    await stands(page, HOME);
    await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const off = c.events.on('status', ({ state }) => {
        if (state !== 'ready') return;
        off();
        window.__chartwick.commands.run('drawing.paste');
      });
      window.__chartwick.workspace.setSymbol('BTCUSD');
    });
    await has(page, ['rectangle']);
    t.ok(await inSight(), 'the scale is that of the new symbol');
    await run(page, 'drawing.removeAll');
  });

  await t.step('the chart goes on to another symbol: it says that nothing was pasted', async () => {
    await show(page, HOME);
    await stands(page, HOME);
    await run(page, 'drawing.removeAll');
    const go = await hold(page, BARS);
    await show(page, 'BTCUSD');
    await page.keyboard.press('Control+v');
    await show(page, 'US:MSFT');
    await page.waitForSelector('.toast:has-text("BTCUSD")');
    await go();
    await stands(page, 'US:MSFT');
    t.equal(await tools(page), [], 'nothing on the one that came instead');
  });

  await t.step('drawn before the stored drawings of the symbol have come', async () => {
    await draw(page, r, 'hline', [0.3, 0.3, 0.5, 0.5]);
    await until(page, async () => (await (await fetch('/api/docs/drawings')).json()).docs.some((d) => d.id === `${window.__chartwick.workspace.id}~US:MSFT`));
    await page.reload();
    const go = await hold(page, DRAWINGS);
    await ready(page);
    t.equal(await tools(page), [], 'they are still on their way');
    await draw(page, await plot(page), 'trendline', [0.2, 0.3, 0.4, 0.6]);
    await page.waitForTimeout(900); // longer than the store waits before it sends
    await go();
    await has(page, ['hline', 'trendline']);
    await page.waitForTimeout(1200);
    t.equal(await stored(page, 'US:MSFT'), ['hline', 'trendline'], 'the server has both');
  });

  await t.step('drawings that could not be read come later', async () => {
    let refuse = true;
    const answer = (route) => (refuse && route.request().method() === 'GET' ? route.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"away"}' }) : route.continue());
    await page.route(DRAWINGS, answer);
    await page.reload();
    await ready(page);
    await page.waitForSelector('.toast');
    refuse = false;
    await page.waitForFunction(() => window.__chartwick.chart().plugin('drawings').list().length === 2, null, { timeout: 15_000 });
    await page.unroute(DRAWINGS, answer);
  });

  await t.step('another layout at once after a drawing, and undo across symbols', async () => {
    const here = await page.evaluate(() => window.__chartwick.workspace.id);
    await draw(page, await plot(page), 'ray', [0.5, 0.3, 0.7, 0.6]);
    const id = await page.evaluate(async () => {
      const w = window.__chartwick.workspace;
      return w.create({ ...window.__chartwick.layoutEdits().copyOf(w.id, 'Second') });
    });
    await stands(page, 'US:MSFT');
    t.equal(await tools(page), [], 'the new layout has none of its own');
    await page.evaluate((x) => window.__chartwick.workspace.open(x), here);
    await stands(page, 'US:MSFT');
    await has(page, ['hline', 'ray', 'trendline']);
    await page.evaluate((x) => window.__chartwick.layoutEdits().removeLayout(x), id);
    await draw(page, await plot(page), 'vline', [0.8, 0.3, 0.9, 0.6]);
    const go = await hold(page, BARS);
    await show(page, HOME);
    // Back to the symbol, and at once the drawing on it.
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    await go();
    await stands(page, 'US:MSFT');
    await has(page, ['hline', 'ray', 'trendline']);
    await page.keyboard.press('Control+y');
    await has(page, ['hline', 'ray', 'trendline', 'vline']);
    await page.keyboard.press('Control+z');
  });

  await t.step('a copy of a layout has its drawings, on every symbol, as drawings of their own', async () => {
    await show(page, HOME);
    await stands(page, HOME);
    await draw(page, await plot(page), 'cross', [0.3, 0.3, 0.5, 0.5]);
    const before = await page.evaluate(() => window.__chartwick.workspace.id);
    // The copy is not stored yet when its next symbol is opened and drawn on.
    const go = await hold(page, /docs\/drawings\/.*MSFT/, 'PUT');
    await run(page, 'layout.saveAs');
    await page.fill('.dialog input', 'With all');
    await page.keyboard.press('Enter');
    await page.waitForFunction((x) => window.__chartwick.workspace.id !== x, before);
    await stands(page, HOME);
    await has(page, ['cross']);
    await show(page, 'US:MSFT');
    await stands(page, 'US:MSFT');
    await has(page, ['hline', 'ray', 'trendline']);
    await draw(page, await plot(page), 'arrow', [0.2, 0.7, 0.4, 0.8]);
    await go();
    await until(page, async (want) => {
      const id = `${window.__chartwick.workspace.id}~US:MSFT`;
      const { docs } = await (await fetch('/api/docs/drawings')).json();
      return docs.some((d) => d.id === id) && (await (await fetch(`/api/docs/drawings/${encodeURIComponent(id)}`)).json()).data.items.map((d) => d.tool).sort().join() === want;
    }, 'arrow,hline,ray,trendline');
    await t.shot(page, 'copied-layout');
    await run(page, 'drawing.removeAll');
    await page.evaluate((x) => window.__chartwick.workspace.open(x), before);
    await show(page, 'US:MSFT');
    await stands(page, 'US:MSFT');
    await has(page, ['hline', 'ray', 'trendline']);
  });

  await t.step('two tabs: both draw, one changes what the other undoes', async () => {
    const other = await t.open();
    await show(other, 'US:MSFT');
    await stands(other, 'US:MSFT');
    await has(other, ['hline', 'ray', 'trendline']);
    // At the same time, each before it can know of the other.
    await Promise.all([draw(page, await plot(page), 'rectangle', [0.1, 0.2, 0.2, 0.3]), draw(other, await plot(other), 'ellipse', [0.6, 0.6, 0.7, 0.7])]);
    for (const p of [page, other]) await has(p, ['ellipse', 'hline', 'ray', 'rectangle', 'trendline']);
    const box = (await drawings(page)).find((d) => d.tool === 'rectangle');
    await page.evaluate((id) => window.__chartwick.chart().plugin('drawings').select([id]), box.id);
    await page.keyboard.press('ArrowRight');
    const at = (p) => p.evaluate((id) => { const d = window.__chartwick.chart().plugin('drawings').get(id); return d && { t: d.points[0].t, color: d.style.color }; }, box.id);
    const moved = (await at(page)).t;
    await until(other, ([id, x]) => window.__chartwick.chart().plugin('drawings').get(id).points[0].t === x, [box.id, moved]);
    await other.evaluate((id) => window.__chartwick.chart().plugin('drawings').setStyle([id], { color: '#ff0000' }), box.id);
    await until(page, (id) => window.__chartwick.chart().plugin('drawings').get(id).style.color === '#ff0000', box.id);
    await page.keyboard.press('Control+z');
    t.equal(await at(page), { t: box.points[0].t, color: '#ff0000' }, 'back in its place, in the colour of the other tab');
    await until(other, ([id, x]) => window.__chartwick.chart().plugin('drawings').get(id).points[0].t === x, [box.id, box.points[0].t]);
    await other.context().close();
  });

  await t.step('a page that is closed without a connection hands its drawings to the next', async () => {
    const before = await tools(page);
    await page.route(DRAWINGS, (route) => (route.request().method() === 'PUT' ? route.abort() : route.continue()));
    await draw(page, await plot(page), 'arrow', [0.3, 0.5, 0.5, 0.7]);
    const kept = () => Object.keys(localStorage).some((k) => k.startsWith('chartwick.unsent.doc.') && k.endsWith('US:MSFT'));
    await until(page, kept);
    await page.locator('.toast:has-text("kept in this browser")').waitFor();
    await page.reload();
    await page.unroute(DRAWINGS);
    await ready(page);
    await has(page, [...before, 'arrow']);
    await until(page, async () => (await (await fetch(`/api/docs/drawings/${encodeURIComponent(`${window.__chartwick.workspace.id}~US:MSFT`)}`)).json()).data.items.some((d) => d.tool === 'arrow'));
    await until(page, () => !Object.keys(localStorage).some((k) => k.startsWith('chartwick.unsent.doc.')));
  });

  await t.step('sync between the charts of a layout while one of them loads', async () => {
    await run(page, 'drawing.removeAll');
    await page.evaluate(() => {
      const w = window.__chartwick.workspace;
      window.__chartwick.layoutEdits().setArrangement('2h');
      window.__chartwick.layoutEdits().setSync('drawings', true);
    });
    await page.waitForFunction(() => window.__chartwick.workspace.all().length === 2 && window.__chartwick.workspace.all().every((c) => c.data.length > 0 && !c.stale));
    const go = await hold(page, BARS);
    await page.evaluate(() => { const w = window.__chartwick.workspace; w.setActive(1); w.setSymbol('BTCUSD'); w.setActive(0); });
    await draw(page, await plot(page), 'hline', [0.3, 0.3, 0.5, 0.5]);
    await page.evaluate(() => { const w = window.__chartwick.workspace; void w.all()[1].setSymbol('US:MSFT'); });
    await go();
    await until(page, () => window.__chartwick.workspace.all().every((c) => c.symbol === 'US:MSFT' && !c.stale && c.plugin('drawings').list().length === 1));
    t.equal(await symbolOf(page), 'US:MSFT', 'the first chart is in use');
  });

  await t.step('a chart copied to another place takes along what was drawn on it alone', async () => {
    await run(page, 'drawing.removeAll');
    await page.evaluate(() => { const w = window.__chartwick.workspace; window.__chartwick.layoutEdits().setSync('drawings', false); w.setActive(0); });
    await draw(page, await plot(page), 'fib', [0.3, 0.3, 0.5, 0.5]);
    const lists = () => page.evaluate(() => window.__chartwick.workspace.all().map((c) => c.plugin('drawings').list().map((d) => [d.id, d.tool])));
    const [[mine], there] = await lists();
    t.equal(there, [], 'the other chart has none of its own');
    await run(page, 'layout.copyTo', { to: 1 });
    await until(page, () => window.__chartwick.workspace.all().every((c) => !c.stale && c.data.length > 0 && c.plugin('drawings').list().length === 1));
    const [, [copy]] = await lists();
    t.equal(copy[1], 'fib', 'the same drawing');
    t.ok(copy[0] !== mine[0], 'as one of its own');
  });
}

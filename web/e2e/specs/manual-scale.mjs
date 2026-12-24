import { run, start } from '../chart.mjs';
import { ready, until } from '../lib.mjs';
import { drawn } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

/** Every scale by its name: what it shows, whether it is set by hand, and the newest value on it with its height. */
const scales = (page) =>
  page.evaluate(() => {
    const c = window.__chartwick.chart();
    return Object.fromEntries(c.scales.names().map((name) => {
      const api = c.scales.api(name);
      const r = api?.getVisibleRange();
      return [name, { range: r ? [r.from, r.to] : null, auto: c.scales.get(name).auto !== false, drawn: api?.options().autoScale }];
    }));
  });

/** How many pixels of the main pane have the colour of a rising or a falling candle. */
const candles = (page) =>
  page.evaluate(() => {
    const c = window.__chartwick.chart();
    const { left, top, width, height } = c.panes.rect('main');
    const { data } = c.lwc.takeScreenshot().getContext('2d').getImageData(left, top, width, height);
    const want = [c.settings.get().symbol.up, c.settings.get().symbol.down].map((x) => [1, 3, 5].map((i) => parseInt(x.slice(i, i + 2), 16)));
    let n = 0;
    for (let i = 0; i < data.length; i += 4) if (want.some((w) => w.every((v, k) => Math.abs(v - data[i + k]) < 3))) n++;
    return n;
  });

/** Pulls the axis of a pane as a user does. */
async function pull(page, pane, dy) {
  const at = await page.evaluate((id) => {
    const c = window.__chartwick.chart();
    const box = c.root.getBoundingClientRect();
    const r = c.panes.rect(id);
    return { x: box.left + r.left + r.width + 25, y: box.top + r.top + r.height / 2 };
  }, pane);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x, at.y + dy, { steps: 6 });
  await page.mouse.up();
  await until(page, (id) => window.__chartwick.chart().scales.get(id).auto === false, pane);
  await drawn(page);
}

/** Loads the page again once the scales set by hand are stored. */
async function again(page, load = () => page.reload()) {
  await until(page, async () => {
    const c = window.__chartwick.chart();
    const hand = c.scales.names().filter((s) => c.scales.get(s).auto === false).length;
    return (await (await fetch('/api/docs/layout?full=1')).text()).split('"auto":false').length - 1 === hand;
  });
  await load();
  await ready(page);
  await drawn(page);
}

/** The scale shows the prices of now, and is still set by hand. */
async function holds(t, page, name, what) {
  // The values of an indicator come after the bars.
  const s = await until(page, (id) => {
    const c = window.__chartwick.chart();
    const api = c.scales.api(id);
    const r = api?.getVisibleRange();
    return r && !api.options().autoScale && { from: r.from, to: r.to, auto: c.scales.get(id).auto !== false };
  }, name).catch(() => null);
  t.ok(s, `${what}: the scale has prices and is set by hand: ${JSON.stringify((await scales(page))[name])}`);
  t.equal(s?.auto, false, `${what}: kept as set by hand`);
  return s;
}

/** A price scale that was pulled by hand, after the page is opened again. */
export default async function (t) {
  const page = await t.open();
  await start(page, 'US:TEST', '1D');
  const rsi = () => page.evaluate(() => window.__chartwick.chart().panes.ids().find((p) => p !== 'main'));

  await t.step('candles and axis are there after a reload, and the scale is still set by hand', async () => {
    t.ok((await candles(page)) > 500, `candles before: ${await candles(page)}`);
    await pull(page, 'main', 40);
    await t.shot(page, 'pulled');
    await again(page);
    await t.shot(page, 'reloaded');
    await holds(t, page, 'main', 'after a reload');
    t.ok((await candles(page)) > 500, `candles after: ${await candles(page)}`);
  });

  await t.step('so they are when the first request for the bars failed', async () => {
    t.expected.push(/status of 502/);
    let failed = 0;
    const no = (r) => { failed++; return r.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"no"}' }); };
    await page.route('**/api/bars?*', no);
    await page.reload();
    await until(page, () => window.__chartwick?.chart()?.data.length === 0 && !window.__chartwick.chart().loading);
    await page.unroute('**/api/bars?*', no);
    t.ok(failed > 0, 'a request failed');
    await page.evaluate(() => window.__chartwick.chart().reload());
    await ready(page);
    await holds(t, page, 'main', 'at the second request');
    t.ok((await candles(page)) > 500, `candles: ${await candles(page)}`);
  });

  await t.step('a locked ratio stays what it was', async () => {
    await run(page, 'chart.scale.lockRatio');
    const ratio = await until(page, () => window.__chartwick.chart().scales.get('main').ratio);
    await again(page);
    await holds(t, page, 'main', 'with a locked ratio');
    const now = await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const r = c.scales.api('main').getVisibleRange();
      return ((r.to - r.from) / c.panes.rect('main').height) * c.lwc.timeScale().options().barSpacing;
    });
    t.ok(Math.abs(now / ratio - 1) < 0.02, `price per bar: ${now}, locked at ${ratio}`);
    t.ok((await candles(page)) > 500, `candles: ${await candles(page)}`);
    await page.evaluate(() => window.__chartwick.chart().scales.reset('main'));
  });

  await t.step('the pane of an indicator', async () => {
    await run(page, 'indicator.add', { id: 'lib:macd', name: 'MACD' });
    await until(page, () => { const c = window.__chartwick.chart(); const p = c.panes.ids().find((x) => x !== 'main'); return p && c.scales.api(p)?.getVisibleRange(); });
    await pull(page, await rsi(), 25);
    await again(page);
    await until(page, () => window.__chartwick.chart().panes.ids().length === 2);
    await holds(t, page, await rsi(), 'after a reload');
    await t.shot(page, 'pane');
  });

  await t.step('the pane of an indicator with another symbol, whose values are of another size', async () => {
    const size = async () => page.evaluate((p) => { const r = window.__chartwick.chart().scales.api(p).getVisibleRange(); return r.to - r.from; }, await rsi());
    const was = await size();
    await start(page, 'BTCUSDT', '1D');
    await holds(t, page, await rsi(), 'with another symbol');
    const { now, values } = await page.evaluate((p) => {
      const c = window.__chartwick.chart();
      const r = c.scales.api(p).getVisibleRange();
      return { now: r.to - r.from, values: c.data.last.close };
    }, await rsi());
    console.log(`    the pane showed ${was}, shows ${now}, at a price of ${values}`);
    await t.shot(page, 'other-symbol');
  });
}

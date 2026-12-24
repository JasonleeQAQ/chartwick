import { chartChecks, compareChecks } from '../checks.mjs';
import { PHONE, ready, until } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, longPress, readMenu, rightClick, spot } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const run = (page, id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
const state = (page) =>
  page.evaluate(() => {
    const c = window.__chartwick.chart();
    const m = c.plugin('compare');
    return { mode: c.scales.get().mode ?? 'normal', second: c.scales.hasSecond(), panes: c.panes.ids(), list: m.list().map((s) => [s.key, s.symbol, s.scale, s.pane]) };
  });
/** Every compared symbol has bars. */
const loaded = (page) =>
  page.waitForFunction(() => {
    const c = window.__chartwick.chart();
    const l = c.plugin('compare').list();
    return l.length > 0 && l.every((s) => c.plugin('compare').view(s.key).valueAt(c.data.length - 20) !== null);
  });

async function start(page, tf = '1D') {
  await page.evaluate((x) => { window.__chartwick.workspace.setSymbol('US:TEST'); window.__chartwick.workspace.setInterval(x); }, tf);
  await page.waitForTimeout(400);
  await ready(page);
}

/** Adds from the dialog, with the button of one place. */
async function add(page, text, symbol, where) {
  await run(page, 'compare.add');
  await page.fill('.search-dialog input', text);
  await page.locator(`.search-row[data-symbol="${symbol}"] [data-where="${where}"]`).click();
  await page.waitForSelector('.compare-btns .done');
  await page.keyboard.press('Escape');
}

export default async function (t) {
  const page = await t.open();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await start(page);

  await t.step('same % scale: percent comes on, and goes with the last one', async () => {
    await add(page, 'AAPL', 'US:AAPL', 'same');
    await loaded(page);
    t.equal((await state(page)).mode, 'percent', 'mode with one compared');
    await t.shot(page, 'percent');
    await run(page, 'edit.undo');
    t.equal((await state(page)).mode, 'normal', 'mode after undo');
    await run(page, 'edit.redo');
    await run(page, 'compare.remove', { ids: ['c1'] });
    t.equal((await state(page)).mode, 'normal', 'mode after the last was removed');
  });

  await t.step('new price scale and new pane', async () => {
    await add(page, 'AAPL', 'US:AAPL', 'second');
    await add(page, 'NVDA', 'US:NVDA', 'pane');
    await loaded(page);
    const s = await state(page);
    t.equal(s.mode, 'normal', 'mode');
    t.ok(s.second, 'no second scale');
    t.equal(s.panes, ['main', 'cmp:c2'], 'panes');
    await t.shot(page, 'second-scale-and-pane');
  });

  await t.step('older bars and another interval', async () => {
    const n = await page.evaluate(() => window.__chartwick.chart().data.length);
    await page.evaluate(() => window.__chartwick.chart().lwc.timeScale().setVisibleLogicalRange({ from: 0, to: 120 }));
    await page.waitForFunction((k) => window.__chartwick.chart().data.length > k, n);
    await page.waitForFunction(() => window.__chartwick.chart().plugin('compare').view('c1').valueAt(5) !== null);
    await page.evaluate(() => window.__chartwick.workspace.setInterval('1h'));
    await page.waitForTimeout(500);
    await ready(page);
    await loaded(page);
  });

  await t.step('a reload brings all of it back', async () => {
    const before = await state(page);
    await page.waitForTimeout(2500);
    await page.reload();
    await ready(page);
    await loaded(page);
    t.equal(await state(page), before, 'after the reload');
  });

  const seen = { clicked: [], disabled: [], failures: [] };
  await t.step('every entry of the compare menu', async () => {
    await run(page, 'compare.removeAll');
    await run(page, 'chart.reset');
    await run(page, 'compare.add', { symbol: 'US:AAPL', where: 'second' });
    await loaded(page);
    await page.waitForTimeout(300);
    const open = async () => rightClick(page, await spot(page, 'compare', 'c1'));
    await open();
    await t.shot(page, 'menu');
    await closeMenus(page);
    await clickEvery(t, page, 'compare', open, { ...chartChecks, ...compareChecks }, seen);
  });
  await t.step('an alert from that menu is on the compared symbol, at its price', async () => {
    const open = async () => rightClick(page, await spot(page, 'compare', 'c1'));
    const item = (await readMenu(page, open)).find((x) => x.id === 'alert.create');
    await clickItem(page, open, item);
    await page.waitForSelector('.dialog [data-f="symbol"]');
    t.equal(await page.inputValue('.dialog [data-f="symbol"]'), 'US:AAPL', 'symbol of the alert');
    const [price, seen] = await page.evaluate(() => {
      const v = window.__chartwick.chart().plugin('compare').view('c1');
      const all = Array.from({ length: window.__chartwick.chart().data.length }, (_, i) => v.valueAt(i)).filter((x) => x !== null);
      return [Array.from(document.querySelectorAll('.dialog input'), (e) => Number(e.value.replace(/,/g, ''))).filter((x) => x > 0), [Math.min(...all), Math.max(...all)]];
    });
    t.ok(price.some((p) => p >= seen[0] * 0.8 && p <= seen[1] * 1.2), `no price of AAPL (${seen}) among ${price}`);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.dialog', { state: 'detached' });
  });
  await t.step('shown on some intervals, it is really away on the others', async () => {
    const tf = await page.evaluate(() => window.__chartwick.chart().tf);
    const shown = () => window.__chartwick.chart().plugin('compare').view('c1').series.options().visible;
    const at = async (x, want, mode) => {
      await page.evaluate((i) => window.__chartwick.workspace.setInterval(i), x);
      await until(page, (i) => window.__chartwick.chart().tf === i, x);
      await ready(page);
      t.equal(await page.evaluate(shown), want, `${mode}: shown at ${x}`);
    };
    for (const [mode, below, own, above] of [['above', false, true, true], ['below', true, true, false], ['only', false, true, false], ['all', true, true, true]]) {
      await at('1h', await page.evaluate(shown), mode);
      await run(page, 'compare.intervals', { ids: ['c1'], mode });
      await at('15m', below, mode);
      await at('1D', above, mode);
      await at('1h', own, mode);
    }
    await at(tf, true, 'all');
    await loaded(page);
  });
  await t.step('an indicator on the compared symbol: its values, and the source in its settings', async () => {
    await run(page, 'indicator.removeAll');
    await run(page, 'indicator.add', { id: 'lib:sma', name: 'SMA', on: 'symbol:US:AAPL' });
    const last = async () => {
      await page.waitForFunction(() => { const m = window.__chartwick.chart().plugin('indicators'); const i = m.list()[0]; return i && (m.result(i.key) || m.problem(i.key)); });
      return page.evaluate(() => { const c = window.__chartwick.chart(); const m = c.plugin('indicators'); const v = c.plugin('compare').view('c1'); const { sources, key } = m.list()[0]; return { sources, scale: m.scaleOf(key), avg: m.result(key)?.plots[0].values.at(-1), theirs: v.last().close, ours: c.data.last.close }; });
    };
    const x = await last();
    t.ok(Math.abs(x.avg / x.theirs - 1) < 0.25 && Math.abs(x.avg / x.ours - 1) > 0.25, `the average is not of the compared symbol: ${JSON.stringify(x)}`);
    t.equal(x.scale, 'second', 'scale of the average');
    await run(page, 'indicator.settings', { ids: [await page.evaluate(() => window.__chartwick.chart().plugin('indicators').list()[0].key)] });
    const source = page.locator('.dialog select').filter({ has: page.locator('option[value="@symbol:US:AAPL:0"]') }).first();
    t.equal(await source.evaluate((el) => el.selectedOptions[0].textContent), 'AAPL: close', 'source');
    await t.shot(page, 'source');
    await source.selectOption('@symbol:US:AAPL:2');
    await page.waitForFunction((was) => { const m = window.__chartwick.chart().plugin('indicators'); return m.result(m.list()[0].key)?.plots[0].values.at(-1) > was; }, x.avg);
    await page.locator('.dialog .btn.primary').click();
    t.equal(Object.values((await last()).sources), [{ key: 'symbol:US:AAPL', plot: 2 }], 'stored source');
    await run(page, 'indicator.removeAll');
  });
  await t.step('both price axes have their own menu', async () => {
    const box = await page.locator('.chart-canvas').first().boundingBox();
    await rightClick(page, { x: box.x + 15, y: box.y + 200 });
    await page.locator('.menu-item', { hasText: 'Logarithmic' }).click();
    t.equal(await page.evaluate(() => { const s = window.__chartwick.chart().scales; return [s.get('main').mode ?? 'normal', s.get('main@2').mode]; }), ['normal', 'log'], 'modes');
    await run(page, 'edit.undo');
  });
  await t.step('merged scales', async () => {
    await run(page, 'scale.merge', { side: 'right' });
    t.ok(!(await state(page)).second, 'a second scale is left');
  });
  t.save('clicked.txt', [...seen.clicked, '', 'Greyed out:', ...seen.disabled].join('\n'));
  if (seen.failures.length > 0) throw new Error(`${seen.failures.length} entries failed:\n    ${seen.failures.join('\n    ')}`);

  await t.step('expression as the symbol', async () => {
    await run(page, 'compare.removeAll');
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:TEST/US:AAPL'));
    await page.waitForTimeout(500);
    await ready(page);
    t.equal(await page.locator('.legend-symbol-name').first().textContent(), 'TEST/AAPL', 'title');
    await t.shot(page, 'expression');
  });

  await t.step('phone, light', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true, theme: 'light' });
    await start(phone);
    await run(phone, 'compare.removeAll');
    await run(phone, 'compare.add');
    await phone.fill('.search-dialog input', 'AAPL');
    await phone.waitForSelector('.compare-row[data-symbol="US:AAPL"]');
    await t.shot(phone, 'phone-search');
    await phone.locator('.compare-row[data-symbol="US:AAPL"] [data-where="same"]').click();
    await phone.keyboard.press('Escape');
    await loaded(phone);
    await phone.waitForTimeout(300);
    await longPress(phone, await spot(phone, 'compare', 'c1', true));
    await t.shot(phone, 'phone-menu');
  });
}

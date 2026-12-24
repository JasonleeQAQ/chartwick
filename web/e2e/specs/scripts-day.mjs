/** A day with scripts: indicators dragged to other panes and scales, Escape in the middle of a drag, a strategy written in the editor. */
import { openPine, run } from '../checks-panels.mjs';
import { DESKTOP, PHONE, ready, until } from '../lib.mjs';
import { account, spot } from '../trade.mjs';

export const serverArgs = ['-tick', '0'];

const LIBRARY = `//@version=6
library("Averages")
//@function The middle of two prices
export middle(float a, float b) => (a + b) / 2
export type Pair
    float a
`;
const STRATEGY = `//@version=6
strategy("My cross", overlay = true)
fast = ta.sma(close, 5)
slow = ta.sma(close, 20)
if ta.crossover(fast, slow)
    strategy.entry("L", strategy.long)
if ta.crossunder(fast, slow)
    strategy.close("L")
plot(fast)
`;

export default async function scriptsDay(t) {
  const page = await t.open({ viewport: DESKTOP });
  await page.evaluate(() => {
    window.__chartwick.workspace.setSymbol('US:AAPL');
    window.__chartwick.workspace.setInterval('1D');
  });
  await ready(page);
  const state = () =>
    page.evaluate(() => {
      const c = window.__chartwick.chart();
      const m = c.plugin('indicators');
      return { panes: c.panes.ids(), of: Object.fromEntries(m.list().map((i) => [i.id.split(':')[1], c.panes.ids().indexOf(m.paneOf(i.key))])), scale: Object.fromEntries(m.list().map((i) => [i.id.split(':')[1], m.scaleOf(i.key)])), selected: m.selection };
    });
  const calm = (n) =>
    until(page, (k) => {
      const m = window.__chartwick.chart().plugin('indicators');
      return m.entries.length === k && m.entries.every((e) => e.view && !e.loading);
    }, n);
  const title = async (id) => {
    const r = await page.evaluate((x) => {
      const key = window.__chartwick.chart().plugin('indicators').list().find((i) => i.id.endsWith(x)).key;
      const b = document.querySelector(`.legend-row[data-row="${key}"] .legend-title`).getBoundingClientRect();
      return { x: b.left + 12, y: b.top + b.height / 2 };
    }, id);
    return r;
  };
  /** A place in a pane: parts of its width and height. */
  const inPane = (index, fx, fy) =>
    page.evaluate(([i, x, y]) => {
      const c = window.__chartwick.chart();
      const r = c.panes.rects()[i];
      const b = c.root.getBoundingClientRect();
      return { x: b.left + r.left + r.width * x, y: b.top + r.top + r.height * y };
    }, [index, fx, fy]);
  const hold = async (from, to) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    for (let i = 1; i <= 6; i++) await page.mouse.move(from.x + ((to.x - from.x) * i) / 6, from.y + ((to.y - from.y) * i) / 6);
  };
  const undo = async (want, what) => {
    await run(page, 'edit.undo');
    t.equal(await state(), want, `undo: ${what}`);
    // The legend and the scales take their places with the next picture: pressed before that, the mouse is beside them and moves the chart.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  };

  await run(page, 'indicator.add', { id: 'lib:supertrend', name: 'Supertrend' });
  await run(page, 'indicator.add', { id: 'lib:rsi', name: 'RSI' });
  await calm(2);

  await t.step('an indicator by its name in the legend: a new pane, another pane, back', async () => {
    const was = await state();
    t.equal(was.of, { supertrend: 0, rsi: 1 }, 'at first');
    await hold(await title('supertrend'), await inPane(0, 0.5, 0.99));
    t.equal(await page.textContent('.ind-drop-text'), 'New pane', 'what is said');
    await t.shot(page, 'new-pane');
    await page.mouse.up();
    const apart = await state();
    t.equal(apart.of, { supertrend: 1, rsi: 2 }, 'between the two');
    t.equal(apart.selected, null, 'a drag does not choose it');
    await undo(was, 'a new pane');
    await hold(await title('supertrend'), await inPane(1, 0.5, 0.5));
    t.equal(await page.textContent('.ind-drop-text'), 'Into this pane', 'what is said');
    const seen = await page.evaluate(() => {
      const [mark, name] = ['.ind-drop', '.ind-drag-name'].map((s) => document.querySelector(s).getBoundingClientRect());
      const c = window.__chartwick.chart();
      const r = c.panes.rects()[1];
      const top = c.root.getBoundingClientRect().top + r.top;
      return [Math.abs(mark.top - top) < 2, Math.abs(mark.height - r.height) < 2, name.top > top && name.bottom < innerHeight && name.width > 20];
    });
    t.equal(seen, [true, true, true], 'the mark lies on the pane, the name beside the pointer');
    await t.shot(page, 'into-pane');
    await page.mouse.up();
    t.equal((await state()).of, { supertrend: 1, rsi: 1 }, 'beside the other');
    await undo(was, 'another pane');
  });

  await t.step('one that is alone takes its pane along, and undo puts that back', async () => {
    const was = await state();
    await hold(await title('rsi'), await inPane(0, 0.5, 0.01));
    await page.mouse.up();
    t.equal((await state()).of, { supertrend: 1, rsi: 0 }, 'over the prices');
    t.equal((await state()).panes.length, 2, 'as many panes');
    await undo(was, 'over the prices');
  });

  await t.step('to the left scale, and Escape on the way', async () => {
    const was = await state();
    // Without a left scale there is no room to let it go: the menu makes the first one.
    await hold(await title('supertrend'), await inPane(1, 0.5, 0.5));
    await page.keyboard.press('Escape');
    t.ok(await page.locator('.ind-drop').isHidden(), 'nothing is marked after Escape');
    await page.mouse.up();
    t.equal(await state(), was, 'Escape leaves it where it was');
    await run(page, 'indicator.scale', { ids: [(await page.evaluate(() => window.__chartwick.chart().plugin('indicators').list()[0].key))], scale: 'second' });
    await until(page, () => window.__chartwick.chart().panes.rects()[0].left > 20);
    const left = await state();
    const edge = await inPane(0, 1, 0.4);
    await hold(await title('supertrend'), { x: edge.x + 25, y: edge.y });
    t.equal(await page.textContent('.ind-drop-text'), 'Right scale', 'what is said');
    await t.shot(page, 'scale');
    await page.mouse.up();
    t.equal((await state()).scale.supertrend, 'pane', 'at the right scale');
    await undo(left, 'the scale');
    await undo(was, 'the first scale');
  });

  await t.step('by its curve, once it is chosen', async () => {
    const was = await state();
    const key = await page.evaluate(() => window.__chartwick.chart().plugin('indicators').list()[1].key);
    const curve = () =>
      page.evaluate((k) => {
        const c = window.__chartwick.chart();
        const m = c.plugin('indicators');
        const p = m.raw(k).plots.find((x) => !x.hidden && x.values.at(-20) !== null);
        const r = c.panes.rects()[1];
        const b = c.root.getBoundingClientRect();
        return { x: b.left + r.left + c.time.logicalToX(c.data.length - 20), y: b.top + r.top + c.panes.priceToY(r.id, p.values.at(-20)) };
      }, key);
    const at = await curve();
    await page.mouse.click(at.x, at.y);
    t.equal((await state()).selected, key, 'chosen');
    await hold(at, await inPane(0, 0.6, 0.5));
    await t.shot(page, 'curve');
    await page.mouse.up();
    t.equal((await state()).of, { supertrend: 0, rsi: 0 }, 'over the prices');
    await run(page, 'edit.undo');
    t.equal((await state()).of, was.of, 'undo');
    await page.keyboard.press('Escape');
  });

  await t.step('Escape while an order, its take profit and an alert are dragged', async () => {
    const price = await page.evaluate(() => window.__chartwick.chart().data.last.close);
    const id = (await account(page)).id;
    await page.evaluate(([a, limit]) => fetch(`/api/paper/accounts/${a}/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol: 'US:AAPL', side: 'buy', type: 'limit', qty: 1, limit, tif: 'gtc', clientId: 'e2e-escape' }) }), [id, Number((price * 0.98).toFixed(2))]);
    await page.waitForSelector('.paper-line.order');
    const lines = () => page.evaluate(() => window.__chartwick.chart().plugin('paper-lines').items().map((l) => [l.key, l.price]));
    const before = await lines();
    const orders = JSON.stringify((await account(page)).orders);
    const middle = async (sel) => {
      const b = await page.locator(sel).first().boundingBox();
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    };
    const label = await middle('.paper-line.order .paper-line-text');
    await page.mouse.move(label.x, label.y);
    await page.waitForSelector('.plus-btn:not([hidden])');
    const [cross, plus] = [await page.locator('.paper-line.order [data-action="close"]').boundingBox(), await page.locator('.plus-btn').boundingBox()];
    t.ok(cross.x + cross.width <= plus.x, `the “+” at ${plus.x} leaves the button that cancels free, up to ${cross.x + cross.width}`);
    await hold(label, { x: label.x, y: label.y + 60 });
    await page.keyboard.press('Escape');
    await page.mouse.move(label.x, label.y + 90);
    await page.mouse.up();
    t.equal(await lines(), before, 'the order is where it was');
    const tp = await middle('.paper-line.order [data-action="tp"]');
    await hold(tp, { x: tp.x, y: tp.y - 80 });
    await until(page, () => document.querySelector('.paper-line[data-line="new"]'));
    await page.keyboard.press('Escape');
    await page.mouse.up();
    t.equal(await page.locator('.paper-line[data-line="new"], .dialog').count(), 0, 'no take profit, no question');
    t.equal(JSON.stringify((await account(page)).orders), orders, 'and the account knows of nothing');

    await page.evaluate(() => fetch('/api/alerts/bulk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'delete', filter: {} }) }));
    await page.evaluate((p) => fetch('/api/alerts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol: 'US:AAPL', tf: '1D', trigger: 'once', conditions: [{ left: { type: 'price' }, op: 'crossing', right: { type: 'value', value: p } }], notify: { popup: true }, enabled: true }) }), Number((price * 1.03).toFixed(2)));
    const value = () => page.evaluate(() => fetch('/api/alerts').then((r) => r.json()).then((r) => r.alerts[0]?.conditions[0].right.value));
    await until(page, () => fetch('/api/alerts').then((r) => r.json()).then((r) => r.alerts.length === 1));
    const level = await value();
    const from = await spot(page, { back: 40, price: level });
    await until(page, (p) => (window.__chartwick.chart().hitTest(window.__chartwick.chart().pointer.locate(p.x, p.y))?.target === 'alertLine'), from);
    await hold(from, { x: from.x, y: from.y + 50 });
    await t.shot(page, 'alert');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    t.equal(await value(), level, 'the alert is where it was');
    t.equal(await page.evaluate(([x, y]) => window.__chartwick.chart().hitTest(window.__chartwick.chart().pointer.locate(x, y))?.target, [from.x, from.y]), 'alertLine', 'and so is its line');
  });

  await t.step('the line between two panes: undo takes back the height, and nothing else', async () => {
    const was = await state();
    const heights = () => page.evaluate(() => window.__chartwick.chart().panes.rects().map((r) => Math.round(r.height)));
    const before = await heights();
    const from = await inPane(1, 0.4, 0);
    from.y -= 1;
    await hold(from, { x: from.x, y: from.y - 80 });
    await page.mouse.up();
    await until(page, (h) => window.__chartwick.chart().panes.rects()[1].height > h + 60, before[1]);
    await until(page, () => window.__chartwick.chart().undo.last?.label === 'Change pane height');
    await run(page, 'edit.undo');
    await until(page, (h) => Math.abs(window.__chartwick.chart().panes.rects()[1].height - h) <= 2, before[1]);
    t.equal(await state(), was, 'the indicators');
  });

  await t.step('Escape while a divider is dragged', async () => {
    await page.evaluate(() => window.__chartwick.panels.open('pine'));
    const height = () => page.evaluate(() => Math.round(document.querySelector('.dock-bottom').getBoundingClientRect().height));
    const was = await height();
    const b = await page.locator('.dock-bottom > .dock-split').boundingBox();
    const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    await hold(at, { x: at.x, y: at.y - 90 });
    t.ok((await height()) > was + 60, 'it follows');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    t.equal(await height(), was, 'as high as before');
  });

  const pine = (fn, arg) => page.evaluate(fn, arg);
  await t.step('a library: suggested behind import, its names behind the dot, looked up with its words', async () => {
    await openPine(page);
    await pine((s) => window.__chartwick.pine().reset(s, 'Averages'), LIBRARY);
    await run(page, 'pine.save');
    t.equal(await page.inputValue('.dialog input'), 'Averages', 'the name that is proposed');
    await page.click('.dialog .btn.primary');
    await until(page, () => window.__chartwick.pine().script.id !== null);
    await pine(() => window.__chartwick.pine().reset('//@version=6\nindicator("Uses it")\n', 'Uses it'));
    await pine(() => window.__chartwick.pine().goTo(3));
    await page.keyboard.type('import me/Av');
    await page.waitForSelector('.cm-tooltip-autocomplete');
    t.equal(await page.locator('.cm-tooltip-autocomplete .cm-completionLabel').allTextContents(), ['me/Averages/1'], 'the own libraries');
    await t.shot(page, 'import');
    await page.waitForTimeout(100);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.type('plot(Averages.');
    await page.waitForSelector('.cm-tooltip-autocomplete');
    t.equal(await page.locator('.cm-tooltip-autocomplete .cm-completionLabel').allTextContents(), ['middle', 'Pair'], 'what it gives');
    await t.shot(page, 'exports');
    await page.keyboard.press('Escape');
  });

  await t.step('a strategy: run, saved with the keys, and only then its report', async () => {
    await pine((s) => window.__chartwick.pine().reset(s, 'Unnamed'), STRATEGY);
    await page.click('.cm-content');
    await page.keyboard.press('Control+Enter');
    await page.waitForSelector('.pine-result:not([hidden])');
    t.ok(await page.evaluate(() => window.__chartwick.panels.isOpen('pine') && document.activeElement.closest('.pine') !== null), 'the text stays, with the cursor in it');
    await t.shot(page, 'strategy-run');
    await page.locator('.legend-row', { hasText: 'My cross' }).click({ button: 'right' });
    await page.waitForSelector('.menu');
    t.equal(await page.locator('.menu [data-item="indicator.copy"], .menu [data-item="indicator.about"], .menu [data-item="indicator.addOn"]').count(), 0, 'the menu of a script that is not saved');
    t.equal(await page.locator('.menu [data-item="indicator.source"], .menu [data-item="indicator.remove"]').count(), 2, 'what can be done with it');
    await t.shot(page, 'unsaved-menu');
    await page.keyboard.press('Escape');
    await page.click('.cm-content');
    await page.keyboard.press('Control+s');
    t.equal(await page.inputValue('.dialog input'), 'My cross', 'the name the script has');
    await page.keyboard.press('Enter');
    await until(page, () => window.__chartwick.pine().script.id !== null && !window.__chartwick.pine().script.dirty);
    t.ok(await page.evaluate(() => window.__chartwick.panels.isOpen('pine')), 'the editor is still there after saving');
    await page.keyboard.press('Control+Enter');
    await page.waitForSelector('.pine-result:not([hidden])');
    await page.click('.pine-result');
    await page.waitForSelector('[data-panel="tester"] .st-name');
    t.ok((await page.textContent('[data-panel="tester"] .st-name')).includes('My cross'), 'its report');
  });

  await t.step('the whole name is looked up from its first part', async () => {
    await openPine(page);
    await pine(() => window.__chartwick.pine().goTo(3, 9));
    t.equal(await pine(() => window.__chartwick.pine().term()), 'ta.sma', 'at ta');
    await pine(() => window.__chartwick.pine().goTo(3, 2));
    t.equal(await pine(() => window.__chartwick.pine().term()), null, 'a name of the script');
  });

  await t.step('an old version opens as a new script', async () => {
    await pine(() => window.__chartwick.pine().goTo(9, 1));
    await page.keyboard.type('// changed\n');
    await run(page, 'pine.save');
    await until(page, () => !window.__chartwick.pine().script.dirty);
    await run(page, 'pine.history');
    await page.waitForSelector('.pine-version[data-version="1"][aria-selected="true"]');
    await until(page, () => !document.querySelector('.pine-history .btn.primary').disabled);
    await t.shot(page, 'versions');
    await page.locator('.pine-history .btn', { hasText: 'Open as a new script' }).click();
    await page.waitForSelector('.pine-history', { state: 'detached' });
    const s = await pine(() => window.__chartwick.pine().script);
    t.equal([s.id, s.name, s.dirty, s.source.includes('changed')], [null, 'My cross, version 1', true, false], 'the text of the version');
  });

  await t.step('the look of the plots of the VWAP: one line each, a price line, no dashes in the legend', async () => {
    await page.evaluate(() => window.__chartwick.panels.close('bottom'));
    await page.evaluate(() => window.__chartwick.workspace.setInterval('5m'));
    await ready(page);
    await run(page, 'indicator.add', { id: 'lib:vwap', name: 'VWAP' });
    await until(page, () => window.__chartwick.chart().plugin('indicators').entries.at(-1).view);
    const key = await page.evaluate(() => window.__chartwick.chart().plugin('indicators').list().at(-1).key);
    await page.mouse.move(700, 500);
    const values = () => page.locator(`.legend-row[data-row="${key}"] .legend-value:not([hidden])`).allTextContents();
    await until(page, (k) => document.querySelectorAll(`.legend-row[data-row="${k}"] .legend-value:not([hidden])`).length > 0, key);
    t.ok(!(await values()).includes('—'), `the legend: ${await values()}`);
    await run(page, 'indicator.settings', { ids: [key], tab: 'style' });
    await page.waitForSelector('.ind-settings');
    await page.click('.ind-settings [role="tab"][data-tab="style"]');
    const rows = await page.locator('.ind-settings [data-tab="style"] .form-row').evaluateAll((l) => l.filter((r) => r.querySelector('select[aria-label]')).map((r) => Math.round(r.getBoundingClientRect().height)));
    t.ok(rows.length > 2 && Math.max(...rows) <= 44, `the height of the rows: ${rows}`);
    await t.shot(page, 'style');
    await page.locator('.ind-settings [aria-label="Price line"]').first().click();
    await until(page, (k) => Object.values(window.__chartwick.chart().plugin('indicators').get(k).styles?.items ?? {}).some((s) => s.trackPrice === true), key);
    await page.keyboard.press('Escape');
  });

  await t.step('on a phone', async () => {
    const phone = await t.open({ viewport: PHONE });
    await phone.evaluate(() => {
      window.__chartwick.workspace.setSymbol('US:AAPL');
      window.__chartwick.workspace.setInterval('5m');
    });
    await ready(phone);
    const key = await phone.evaluate(() => window.__chartwick.chart().plugin('indicators').list().at(-1).key);
    await run(phone, 'indicator.settings', { ids: [key] });
    await phone.click('.ind-settings [role="tab"][data-tab="style"]');
    t.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.ind-settings .form-controls > *')].every((e) => e.getBoundingClientRect().right <= innerWidth)), 'nothing sticks out');
    const lines = await phone.locator('.ind-settings [data-tab="style"] .form-row:has(select ~ select) .form-controls').evaluateAll((l) => l.map((r) => Math.round(r.getBoundingClientRect().height)));
    t.ok(lines.length > 2 && Math.max(...lines) <= 48, `the fields of a plot in one line: ${lines}`);
    await t.shot(phone, 'phone-style');
  });
}

import { chartChecks } from '../checks.mjs';
import { run, start } from '../chart.mjs';
import { PHONE, ready } from '../lib.mjs';
import { clickEvery, closeMenus, longPress, menuOpen, readLevel, rightClick, spot, touch } from '../menus.mjs';
import { at, click, draw, drawings, plot, still } from './drawing.mjs';
import { spot as onDrawing } from './drawing-menu.mjs';

export const serverArgs = ['-tick', '0'];

const list = (page) => page.evaluate(() => window.__chartwick.chart().plugin('indicators').list());
const results = (page, n) => page.waitForFunction((k) => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().length === k && m.list().every((i) => m.result(i.key)); }, n);
const sub = async (page, text) => {
  await page.click(`.menu-item[aria-haspopup="menu"]:has-text("${text}")`);
  await page.waitForFunction(() => document.querySelectorAll('.menu').length === 2);
};
const choose = (page, text) => page.locator('.menu').last().locator('.menu-item', { hasText: text }).first().click();

/** What the entries do beyond the one click `contextmenu` makes on each. */
export default async function (t) {
  const page = await t.open();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await start(page, 'US:TEST', '1h');
  const open = async (target, id) => rightClick(page, await spot(page, target, id));

  await t.step('a drag with the right button opens no menu; a right click ends a drawing first', async () => {
    const p = await spot(page, 'chart.empty');
    await page.mouse.move(p.x, p.y);
    await page.mouse.down({ button: 'right' });
    await page.mouse.move(p.x + 60, p.y + 20, { steps: 5 });
    await page.mouse.up({ button: 'right' });
    await page.waitForTimeout(150);
    // The system decides whether the menu belongs to the press or to the release; here it is the press.
    await closeMenus(page);
    await page.evaluate(({ x, y }) => {
      const el = document.elementFromPoint(x, y);
      const fire = (type, dx, C = PointerEvent) => el.dispatchEvent(new C(type, { bubbles: true, cancelable: true, composed: true, button: 2, buttons: 2, pointerType: 'mouse', pointerId: 1, clientX: x + dx, clientY: y }));
      fire('pointerdown', 0);
      fire('pointermove', 60);
      fire('pointerup', 60);
      fire('contextmenu', 60, MouseEvent);
    }, p);
    t.ok(!(await menuOpen(page)), 'a drag opens the menu');
    const r = await plot(page);
    await run(page, 'drawing.tool.trendline');
    await click(page, r, 0.4, 0.4);
    await click(page, r, 0.5, 0.5, { button: 'right' });
    t.ok(!(await menuOpen(page)), 'the menu opens in the middle of a drawing');
    t.equal((await drawings(page)).length, 0, 'drawings');
    t.ok(await page.evaluate(() => window.__chartwick.commands.get('drawing.cursor').checked()), 'the tool is still chosen');
    await open('chart.empty');
    await closeMenus(page);
  });

  await t.step('undo and redo', async () => {
    const grid = () => page.evaluate(() => window.__chartwick.chart().settings.get().canvas.vertGrid);
    const was = await grid();
    await run(page, 'chart.grid.vertical');
    for (const [id, want] of [['edit.undo', was], ['edit.redo', !was], ['edit.undo', was]]) {
      await open('chart.empty');
      await page.click(`.menu-item[data-item="${id}"]`);
      t.equal(await grid(), want, id);
    }
  });

  await t.step('a line at the place of the click, in the pane of an indicator too', async () => {
    await run(page, 'indicator.add', { id: 'lib:rsi', name: 'RSI' });
    await results(page, 1);
    const pane = await page.evaluate(() => window.__chartwick.chart().panes.ids()[1]);
    const p = await spot(page, 'chart.pane', pane);
    const price = await page.evaluate(([x, y]) => window.__chartwick.chart().pointer.locate(x, y).price, [p.x, p.y]);
    await rightClick(page, p);
    await page.locator('.menu-item[data-item="drawing.place"]', { hasText: 'Horizontal' }).click();
    const [d] = await drawings(page);
    t.equal([d.tool, d.pane], ['hline', pane], 'the line');
    t.ok(Math.abs(d.points[0].p - price) < 0.5, `at ${d.points[0].p}, not ${price}`);
    await page.keyboard.press('Escape');
    const top = await spot(page, 'chart.empty');
    const time = await page.evaluate(([x, y]) => window.__chartwick.chart().pointer.locate(x, y).time, [top.x, top.y]);
    await rightClick(page, top);
    await page.locator('.menu-item[data-item="drawing.place"]', { hasText: 'Vertical' }).click();
    await t.shot(page, 'lines-here');
    const v = (await drawings(page)).find((x) => x.tool === 'vline');
    t.ok(Math.abs(v.points[0].t - time) <= 1800, `at ${v.points[0].t}, not ${time}`);
    await run(page, 'drawing.removeAll');
  });

  await t.step('an indicator into the pane of the bars and out again', async () => {
    const pane = () => page.evaluate(() => { const c = window.__chartwick.chart(); return [c.plugin('indicators').list()[0].pane ?? 'main', c.panes.ids().length]; });
    const move = async (text) => {
      await page.locator('.legend-row[data-row^="ind-"] .legend-title').first().click({ button: 'right' });
      await sub(page, 'Move to');
      const all = (await readLevel(page, 1)).map((x) => x.label);
      const to = all.find((x) => text.test(x));
      t.ok(to, `${text} is not among ${all.join(', ')}`);
      await choose(page, to);
    };
    const [was] = await pane();
    await move(/above/i);
    t.equal(await pane(), ['main', 1], 'in the pane of the bars');
    await move(/new pane below/i);
    const now = await pane();
    t.ok(now[0] !== 'main' && now[1] === 2, `a pane of its own again: ${JSON.stringify([was, now])}`);
  });

  await t.step('indicators with a star have a button in the top bar', async () => {
    const button = page.locator('[data-open="indicator-favorites"]');
    const names = () => page.evaluate(() => window.__chartwick.chart().plugin('indicators').list().map((i) => i.id));
    await run(page, 'indicator.removeAll');
    t.ok(!(await button.isVisible()), 'a button without any star');
    await run(page, 'indicator.add', { id: 'lib:ema', name: 'EMA' });
    await results(page, 1);
    await run(page, 'indicator.favorite', { ids: [await page.evaluate(() => window.__chartwick.chart().plugin('indicators').list()[0].key)] });
    await run(page, 'indicator.removeAll');
    await button.click();
    await page.locator('.menu-pop .menu-item').first().waitFor();
    await t.shot(page, 'favorite-indicators');
    await page.locator('.menu-pop .menu-item').first().click();
    await results(page, 1);
    t.equal(await names(), ['lib:ema'], 'added from the top bar');
    await button.click();
    await page.locator('.menu-pop .menu-row button:not(.menu-item)').first().click();
    await button.waitFor({ state: 'hidden' });
    await closeMenus(page);
    await run(page, 'indicator.removeAll');
    await run(page, 'indicator.add', { id: 'lib:rsi', name: 'RSI' });
    await results(page, 1);
  });

  await t.step('all scales to one side', async () => {
    await run(page, 'compare.add', { symbol: 'US:AAPL', where: 'second' });
    const second = () => page.evaluate(() => window.__chartwick.chart().scales.hasSecond());
    await page.waitForFunction(() => window.__chartwick.chart().scales.hasSecond());
    for (const side of ['left', 'right']) {
      await open('chart.priceAxis');
      await page.locator('.menu-item[data-item="scale.merge"]').nth(side === 'left' ? 0 : 1).click();
      t.equal(await second(), false, `one scale (${side})`);
      t.equal(await page.evaluate(() => window.__chartwick.chart().settings.get().scales.side), side, 'its side');
      await run(page, 'edit.undo');
      await page.waitForFunction(() => window.__chartwick.chart().scales.hasSecond());
    }
    await run(page, 'compare.removeAll');
  });

  await t.step('the points of a script are set again', async () => {
    const source = '//@version=6\nindicator("Anchored", overlay = true)\nfrom = input.time(0, "Start", confirm = true)\nlevel = input.price(1, "Level", confirm = true)\nplot(time >= from ? level : na, "Line")\n';
    const id = await page.evaluate(async (s) => (await (await fetch('/api/scripts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Anchored', source: s }) })).json()).id, source);
    const before = (await list(page)).length;
    await run(page, 'indicator.add', { id, name: 'Anchored' });
    const r = await plot(page);
    const pick = async (fx, fy) => {
      for (const word of ['Start', 'Level']) {
        await page.waitForSelector(`.ind-pick:has-text("${word}")`);
        await click(page, r, fx, fy);
      }
      await page.waitForSelector('.ind-pick', { state: 'detached' });
      return (await list(page)).at(-1).inputs;
    };
    const first = await pick(0.6, 0.3);
    await results(page, before + 1);
    await page.locator('.legend-row', { hasText: 'Anchored' }).locator('.legend-title').click({ button: 'right' });
    await t.shot(page, 'points');
    await page.click('.menu-item[data-item="indicator.points"]');
    const second = await pick(0.3, 0.6);
    const [time, level] = Object.keys(first);
    t.ok(second[time] < first[time] && second[level] !== first[level], `${JSON.stringify([first, second])}`);
    await run(page, 'edit.undo');
    t.equal((await list(page)).at(-1).inputs, first, 'undone in one step');
    // An indicator without such inputs has no such entry.
    await page.locator('.legend-row', { hasText: 'Relative Strength' }).locator('.legend-title').click({ button: 'right' });
    t.equal(await page.locator('[data-item="indicator.points"]').count(), 0, 'entries at the RSI');
    await closeMenus(page);
    await run(page, 'indicator.removeAll');
  });

  await t.step('an alert at each price of a position', async () => {
    const r = await plot(page);
    await draw(page, r, 'long', [0.4, 0.5, 0.5, 0.5]);
    await page.keyboard.press('Escape');
    const [d] = await drawings(page);
    const names = ['Entry', 'Target', 'Stop'];
    for (const [i, name] of names.entries()) {
      await still(page);
      await page.mouse.click(...(await onDrawing(page, d.id)), { button: 'right' });
      await sub(page, 'Add alert at');
      if (i === 0) await t.shot(page, 'position-alerts');
      await choose(page, name);
      await page.waitForSelector('.alert-dialog');
      const want = await page.evaluate((p) => { const c = window.__chartwick.chart(); return c.roundToTick(p); }, d.points[i].p);
      const values = await page.locator('.alert-dialog input').evaluateAll((l) => l.map((x) => Number(x.value)));
      t.ok(values.some((v) => Math.abs(v - want) < 1e-9), `${name}: ${want} is not in ${values}`);
      await page.keyboard.press('Escape');
      await page.waitForSelector('.alert-dialog', { state: 'detached' });
    }
    await run(page, 'drawing.removeAll');
  });

  await t.step('an anchored VWAP as a script gives the same line', async () => {
    const r = await plot(page);
    await run(page, 'drawing.tool.avwap');
    await click(page, r, 0.4, 0.5);
    await page.keyboard.press('Escape');
    const [d] = await drawings(page);
    const want = await page.evaluate((from) => {
      let v = 0;
      let pv = 0;
      for (const b of window.__chartwick.chart().data.bars) if (b.time >= from) { v += b.volume; pv += (b.volume * (b.high + b.low + b.close)) / 3; }
      return pv / v;
    }, d.points[0].t);
    await still(page);
    await page.mouse.click(...(await onDrawing(page, d.id)), { button: 'right' });
    await page.click('.menu-item[data-item="drawing.asScript"]');
    await page.waitForFunction(() => window.__chartwick.pine()?.script.source.includes('anchor = input.time('));
    await t.shot(page, 'vwap-script');
    await run(page, 'pine.run');
    await page.waitForFunction(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().length === 1 && m.result(m.list()[0].key); });
    const got = await page.evaluate(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.result(m.list()[0].key).plots.map((p) => p.values.at(-1)); });
    t.ok(Math.abs(got[0] - want) < want * 1e-6, `${got[0]}, not ${want}`);
    t.ok(got.length === 3 && got[1] > got[0] && got[2] < got[0], `bands: ${got}`);
    await page.evaluate(() => window.__chartwick.panels.close('bottom'));
    await run(page, 'indicator.removeAll');
    await run(page, 'drawing.removeAll');
  });

  await t.step('remove all: the drawings with their number, or the indicators too; locked ones can stay', async () => {
    await run(page, 'indicator.add', { id: 'lib:ema', name: 'EMA' });
    await results(page, 1);
    const fill = async () => {
      await page.evaluate(() => {
        const c = window.__chartwick.chart();
        const m = c.plugin('drawings');
        m.add([0.3, 0.5, 0.7].map((f) => ({ ...m.blank('hline', 'main'), points: [{ t: c.data.last.time, p: m.context('main').p(m.context('main').h * f) }] })));
        m.select([]);
        window.__chartwick.commands.run('drawing.lock', { ids: [m.list()[0].id] });
      });
    };
    const left = () => page.evaluate(() => { const c = window.__chartwick.chart(); return [c.plugin('drawings').list().length, c.plugin('indicators').list().length]; });
    const keep = (on) => page.evaluate((x) => { const c = window.__chartwick.commands; if (c.get('drawing.keepLocked').checked() !== x) c.run('drawing.keepLocked'); }, on);
    await fill();
    for (const [on, n] of [[true, 2], [false, 3]]) {
      await keep(on);
      await open('chart.empty');
      await page.click(`.menu-item[data-item="drawing.removeAll"]:has-text("Remove ${n} drawings")`);
      t.equal(await left(), [3 - n, 1], `left, locked ones ${on ? 'stay' : 'go'}`);
      await run(page, 'edit.undo');
      t.equal(await left(), [3, 1], 'undone');
    }
    await page.click('[data-draw="remove"]');
    await page.click('.menu-item:has-text("Remove drawings and indicators")');
    t.equal(await left(), [0, 0], 'left after "drawings and indicators"');
    await run(page, 'edit.undo');
    t.equal(await left(), [3, 1], 'undone in one step');
    await run(page, 'drawing.removeAll');
    await run(page, 'indicator.removeAll');
  });

  await t.step('copied in one chart, pasted in another: an indicator, and the bars as a comparison', async () => {
    await run(page, 'indicator.add', { id: 'lib:ema', name: 'EMA' });
    await results(page, 1);
    await run(page, 'layout.grid', { id: '2h' });
    await page.waitForFunction(() => { const w = window.__chartwick.workspace; return w.count === 2 && w.all().length === 2 && w.all().every((c) => c.data.length > 0); });
    const n = () => page.evaluate(() => window.__chartwick.workspace.all().map((c) => [c.plugin('indicators').list().length, c.plugin('compare').list().map((s) => s.symbol).join()]));
    await page.evaluate(() => { const w = window.__chartwick.workspace; w.setActive(1); window.__chartwick.commands.run('indicator.removeAll'); w.setSymbol('US:MSFT'); });
    await ready(page);
    await page.evaluate(() => window.__chartwick.workspace.setActive(0));
    await open('indicator');
    await page.click('.menu-item[data-item="indicator.copy"]');
    await page.evaluate(() => window.__chartwick.workspace.setActive(1));
    await open('chart.empty');
    await page.click('.menu-item[data-item="indicator.paste"]');
    t.equal((await n()).map((x) => x[0]), [1, 1], 'indicators');
    await page.evaluate(() => window.__chartwick.workspace.setActive(0));
    await open('chart.series');
    await page.click('.menu-item[data-item="chart.series.copy"]');
    await page.evaluate(() => window.__chartwick.workspace.setActive(1));
    await open('chart.empty');
    await page.click('.menu-item[data-item="compare.paste"]');
    await page.waitForFunction(() => window.__chartwick.chart().plugin('compare').list().length === 1);
    t.equal((await n()).map((x) => x[1]), ['', 'US:TEST'], 'comparisons');
    await t.shot(page, 'pasted');
  });

  await page.context().close();
  const phone = await t.open({ viewport: PHONE, touch: true });
  await start(phone, 'US:TEST', '1h');
  // The other window has left its things in the layout.
  for (const id of ['drawing.removeAll', 'compare.removeAll', 'indicator.removeAll']) await run(phone, id);
  const tapped = { clicked: [], disabled: [], failures: [] };

  await t.step('phone: the + button', async () => {
    const p = await spot(phone, 'chart.empty', undefined, true);
    const press = async () => {
      // A finger that rests brings the crosshair, before the menu of the chart would open; it stays when the finger goes.
      if ((await phone.locator('.plus-btn:visible').count()) === 0) await touch(phone, p, 330);
      t.ok(!(await menuOpen(phone)), 'the menu of the chart opened');
      await phone.waitForSelector('.plus-btn:not([hidden])');
      await phone.locator('.plus-btn').tap();
      await phone.waitForSelector('.menu-sheet .menu');
    };
    await press();
    await t.shot(phone, 'phone-plus');
    await closeMenus(phone);
    await clickEvery(t, phone, 'chart.plus on a phone', press, chartChecks, tapped);
    t.equal(tapped.failures, [], 'entries of the + menu');
  });

  await t.step('phone: a drawing is chosen by a tap, a long press opens its menu', async () => {
    await phone.evaluate(() => {
      const c = window.__chartwick.chart();
      const m = c.plugin('drawings');
      m.add([{ ...m.blank('hline', 'main'), points: [{ t: c.data.last.time, p: m.context('main').p(m.context('main').h / 2) }] }]);
      m.select([]);
    });
    const [d] = await drawings(phone);
    await still(phone);
    const r = await plot(phone);
    const [x] = at(r, 0.3, 0.5);
    const y = r.y + r.h / 2;
    await phone.touchscreen.tap(x, y);
    await phone.waitForFunction((id) => window.__chartwick.chart().plugin('drawings').selected.includes(id), d.id);
    await longPress(phone, { x, y });
    await t.shot(phone, 'phone-drawing');
    await phone.locator('.menu-item[data-item="drawing.remove"]').tap();
    await phone.waitForFunction(() => window.__chartwick.chart().plugin('drawings').list().length === 0);
  });

  await t.step('phone: a star keeps a tool at hand', async () => {
    await phone.tap('[data-open="drawing"]');
    await phone.locator('.menu-item').filter({ hasText: 'Lines' }).tap();
    const row = phone.locator('.menu-row', { has: phone.locator('.menu-label:text-is("Trend line")') });
    await row.waitFor();
    await row.locator('.icon-btn').tap();
    await closeMenus(phone);
    await phone.tap('[data-open="drawing"]');
    await phone.waitForSelector('.menu-sheet .menu-label:text-is("Trend line")');
    await t.shot(phone, 'phone-star');
    await closeMenus(phone);
  });

  await t.step('phone: the name of an indicator', async () => {
    await run(phone, 'indicator.add', { id: 'lib:ema', name: 'EMA' });
    await results(phone, 1);
    const row = phone.locator('.legend-row[data-row^="ind-"]');
    // Folded on a small screen.
    if (!(await row.isVisible())) await phone.locator('.legend-summary').tap();
    const name = await row.locator('.legend-title').boundingBox();
    await phone.touchscreen.tap(name.x + 20, name.y + name.height / 2);
    const more = row.locator('[data-action="more"]');
    await more.waitFor();
    await t.shot(phone, 'phone-legend');
    await more.tap();
    await phone.waitForSelector('.menu-sheet [data-item="indicator.settings"]');
    await closeMenus(phone);
    await longPress(phone, { x: name.x + 20, y: name.y + name.height / 2 });
    await phone.waitForSelector('.menu-sheet [data-item="indicator.settings"]');
    await closeMenus(phone);
    await touch(phone, { x: name.x + 20, y: name.y + name.height / 2 }, 60);
    t.ok(!(await menuOpen(phone)), 'a tap opens the menu');
  });
  t.save('phone.txt', tapped.clicked.join('\n'));
}

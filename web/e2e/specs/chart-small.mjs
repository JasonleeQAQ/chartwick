/** Small things of the chart: a crosshair of one line, marks that share a place, cut and paste in the object tree, intervals in seconds. */
import { chartChecks } from '../checks.mjs';
import { closeDialog, openSettings, setField } from '../chart.mjs';
import { PHONE, ready } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, drawn, longPress, pick, readMenu, rightClick, spot } from '../menus.mjs';
import { tradeChecks } from '../checks-trade.mjs';
import { draw, drawings, plot, run, still } from './drawing.mjs';

export const serverArgs = ['-tick', '0'];

const use = async (page, symbol, tf) => {
  await page.evaluate(([s, i]) => { window.__chartwick.workspace.setSymbol(s); window.__chartwick.workspace.setInterval(i); }, [symbol, tf]);
  await page.waitForFunction(([s, i]) => window.__chartwick.chart().symbol === s && window.__chartwick.chart().tf === i, [symbol, tf]);
  await ready(page);
};
const lines = (page) => page.evaluate(() => { const { horzLine, vertLine } = window.__chartwick.chart().lwc.options().crosshair; return [horzLine.visible, horzLine.labelVisible, vertLine.visible, vertLine.labelVisible]; });
const ONLY = { both: [true, true, true, true], horz: [true, true, false, false], vert: [false, false, true, true] };
const bunches = () => window.__chartwick.chart().plugin('event-marks').bunches().filter((b) => b.many).map((b) => ({ at: b.at, ids: b.parts.flatMap((m) => m.events.map((e) => e.id)) }));
const groupsOf = (page) => page.evaluate(() => { const m = window.__chartwick.chart().plugin('drawings'); return m.groups().map((g) => [g.name, m.groups().find((x) => x.id === g.parent)?.name ?? null, m.members(g.id).length]); });
const row = (page, id) => page.locator(`.tree-row[data-object="${id}"]`);

export default async function (t) {
  t.expected.push(/409/);
  const page = await t.open();
  await use(page, 'US:TEST', '1D');
  const seen = { clicked: [], disabled: [], failures: [] };
  const middle = async (p) => { const r = await plot(p); return { x: r.x + r.w / 2, y: r.y + r.h * 0.4 }; };

  await t.step('crosshair: one line only, from the menu of cursors, the right click and the settings', async () => {
    const cursors = async () => { await page.locator('.draw-slot:has([data-draw="cursor"]) .draw-more').click(); await page.waitForSelector('.menu-pop .menu-item'); };
    for (const [label, want] of [['Horizontal line only', 'horz'], ['Vertical line only', 'vert'], ['Both lines', 'both']]) {
      await cursors();
      if (want === 'horz') await t.shot(page, 'cursor-menu');
      await page.locator('.menu-pop .menu-item', { hasText: label }).click();
      t.equal(await lines(page), ONLY[want], label);
      const at = await middle(page);
      await page.mouse.move(at.x, at.y, { steps: 3 });
      await drawn(page);
      await t.shot(page, `crosshair-${want}`);
    }
    await clickEvery(t, page, 'chart.empty', async () => rightClick(page, await spot(page, 'chart.empty')), chartChecks, seen, (x) => x.id === 'chart.crosshair.lines');
    t.equal([seen.failures, seen.clicked.length], [[], 3], 'entries of the right click');
    await openSettings(page, 'canvas');
    await setField(page, 'canvas.crosshairLines', 'horz');
    await t.shot(page, 'settings');
    await closeDialog(page);
    t.equal(await lines(page), ONLY.horz, 'from the settings');
    // A line that is kept at a bar is there whatever was chosen.
    await page.evaluate(() => { const c = window.__chartwick.chart(); c.lockCrosshair(c.data.bars.at(-20).srcFrom); });
    t.equal(await lines(page), ONLY.both, 'locked');
    await page.evaluate(() => window.__chartwick.chart().lockCrosshair(null));
    t.equal(await lines(page), ONLY.horz, 'released');
    // Asked for while the crosshair is hidden, the line comes.
    await run(page, 'chart.crosshair', { mode: 'hidden' });
    await run(page, 'chart.crosshair.lines', { lines: 'vert' });
    t.equal(await page.evaluate(() => window.__chartwick.chart().settings.get().canvas.crosshair), 'normal', 'still hidden');
    await run(page, 'chart.crosshair.lines', { lines: 'both' });
  });

  await t.step('events that would cover each other: a number, the list, the menu of each', async () => {
    await page.waitForFunction(() => window.__chartwick.chart().plugin('event-marks').status === 'ok');
    t.equal(await page.evaluate(bunches), [], 'bunches where there is room');
    await page.evaluate(() => { const c = window.__chartwick.chart(); c.lwc.timeScale().setVisibleLogicalRange({ from: 0, to: c.data.length + 40 }); });
    await run(page, 'chart.events.economic');
    await page.waitForFunction(() => window.__chartwick.chart().plugin('event-marks').bunches().some((b) => b.many));
    await drawn(page);
    await t.shot(page, 'events-bunched');
    const p = await spot(page, 'chart.marks');
    await page.mouse.click(p.x, p.y);
    await page.waitForSelector('.mark-list .mark-row');
    const n = await page.locator('.mark-row').count();
    t.ok(n > 1 && (await page.locator('.mark-head').innerText()).startsWith(String(n)), `${n} rows`);
    await t.shot(page, 'events-list');
    const first = await page.locator('.mark-row span').first().innerText();
    await page.locator('.mark-row').first().click({ button: 'right' });
    await page.waitForSelector('.menu-pop .menu-item[data-item="chart.event.details"]');
    await t.shot(page, 'events-list-menu');
    await page.locator('.menu-pop .menu-item[data-item="chart.event.details"]').click();
    await page.waitForSelector('.event-card');
    t.ok((await page.locator('.event-card').innerText()).includes(first), 'the card of another event');
    t.equal(await page.locator('.mark-list').count(), 0, 'the list stays behind the card');
    await page.keyboard.press('Escape');
    await page.mouse.click(p.x, p.y);
    await page.locator('.mark-row').nth(1).click();
    await page.waitForSelector('.event-card');
    await page.keyboard.press('Escape');

    const open = async () => rightClick(page, await spot(page, 'chart.marks'));
    const items = await readMenu(page, open);
    await open();
    await page.locator('.menu-pop .menu-item[aria-haspopup="menu"]').first().click();
    await t.shot(page, 'events-menu');
    await closeMenus(page);
    const details = items.filter((x) => x.id === 'chart.event.details');
    t.ok(details.length > 1, 'no entry for each of them');
    await clickItem(page, open, details[1]);
    await page.waitForSelector('.event-card');
    await page.keyboard.press('Escape');
    await clickItem(page, open, items.find((x) => x.id === 'chart.marks.list'));
    await page.waitForSelector('.mark-list');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.mark-list', { state: 'detached' });
    const go = items.filter((x) => x.id === 'chart.event.goTo').at(-1);
    await clickItem(page, open, go);
    await run(page, 'chart.events.economic');
    await run(page, 'chart.reset');
  });

  await t.step('trades of one bar: a number, the list, the menu of each', async () => {
    await page.evaluate(async () => {
      const { accounts } = await (await fetch('/api/paper/accounts')).json();
      for (let i = 1; i <= 5; i++) await fetch(`/api/paper/accounts/${accounts[0].id}/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol: 'US:TEST', side: 'buy', type: 'market', qty: i }) });
    });
    await page.waitForFunction(() => window.__chartwick.chart().plugin('paper-marks').list().length === 5);
    const open = async () => rightClick(page, await spot(page, 'chart.marks'));
    const p = await spot(page, 'chart.marks');
    await page.mouse.click(p.x, p.y);
    await page.waitForSelector('.mark-list');
    t.equal(await page.locator('.mark-row').count(), 5, 'fills in the list');
    await t.shot(page, 'trades-list');
    await page.locator('.mark-row').first().click();
    await page.waitForSelector('.dialog .paper-info');
    await page.keyboard.press('Escape');
    const items = await readMenu(page, open);
    t.equal([items.filter((x) => x.id === 'paper.fill.details').length, items.filter((x) => x.id === 'price.copy').length, items.filter((x) => x.id === 'paper.marks').length], [5, 5, 1], 'entries');
    await clickItem(page, open, items.filter((x) => x.id === 'paper.fill.details')[3]);
    await page.waitForSelector('.dialog .paper-info');
    await page.keyboard.press('Escape');
    const bad = { clicked: [], disabled: [], failures: [] };
    await clickEvery(t, page, 'chart.marks', open, { ...chartChecks, ...tradeChecks }, bad, (x) => ['paper.marks', 'paper.hide'].includes(x.id));
    t.equal(bad.failures, [], 'entries for all');
  });

  await t.step('object tree: groups and several objects, cut, copied and pasted by keyboard and by right click', async () => {
    await run(page, 'panel.objects');
    await page.waitForSelector('.tree-row');
    await still(page);
    const r = await plot(page);
    for (const x of [0.2, 0.35, 0.5, 0.65]) await draw(page, r, 'trendline', [x, 0.35, x + 0.08, 0.6]);
    const ids = (await drawings(page)).map((d) => d.id);
    const group = await page.evaluate((x) => {
      const m = window.__chartwick.chart().plugin('drawings');
      const inner = m.group(x.slice(0, 2));
      const outer = m.group([x[2]], [inner]);
      m.editGroup(inner, { name: 'Inner' });
      m.editGroup(outer, { name: 'Outer' });
      m.select([]);
      return outer;
    }, ids);
    await row(page, group).locator('.tree-title').click();
    t.equal((await page.evaluate(() => window.__chartwick.chart().plugin('drawings').selected.length)), 3, 'chosen with the group');
    await page.keyboard.press('Control+c');
    await page.keyboard.press('Control+v');
    await page.waitForFunction(() => window.__chartwick.chart().plugin('drawings').list().length === 7);
    const two = [['Inner', 'Outer', 2], ['Inner', 'Outer', 2], ['Outer', null, 3], ['Outer', null, 3]];
    t.equal((await groupsOf(page)).sort(), two, 'groups after pasting');
    await t.shot(page, 'tree-pasted');
    await run(page, 'edit.undo');
    t.equal([(await drawings(page)).length, (await groupsOf(page)).length], [4, 2], 'one step back');

    // Cut and pasted: the same places as before.
    const places = async () => (await drawings(page)).map((d) => JSON.stringify(d.points)).sort();
    const before = await places();
    await row(page, group).locator('.tree-title').click();
    await page.keyboard.press('Control+x');
    await page.waitForFunction(() => window.__chartwick.chart().plugin('drawings').list().length === 1);
    t.equal(await groupsOf(page), [], 'groups after cutting');
    await row(page, ids[3]).click({ button: 'right' });
    await page.waitForSelector('.menu-pop .menu-item');
    await t.shot(page, 'tree-menu');
    await pick(page, 'drawing.paste');
    await page.waitForFunction(() => window.__chartwick.chart().plugin('drawings').list().length === 4);
    t.equal([await places(), (await groupsOf(page)).length], [before, 2], 'after cut and paste');

    // A group and a line chosen together, by the menu, into another chart and another symbol.
    await run(page, 'layout.grid', { id: '2v' });
    await page.waitForFunction(() => window.__chartwick.workspace.all().length === 2 && window.__chartwick.workspace.all().every((c) => c.data.length > 0));
    await page.evaluate(() => { window.__chartwick.workspace.setActive(1); window.__chartwick.workspace.setSymbol('US:MSFT'); });
    await page.waitForFunction(() => window.__chartwick.chart().symbol === 'US:MSFT' && window.__chartwick.chart().data.length > 0);
    await ready(page);
    await page.evaluate(() => window.__chartwick.workspace.setActive(0));
    await page.waitForFunction((id) => document.querySelector(`.tree-row[data-object="${id}"]`), ids[3]);
    await page.locator('.tree-row.group .tree-title', { hasText: 'Outer' }).click();
    await row(page, ids[3]).click({ modifiers: ['Control'] });
    await row(page, ids[3]).click({ button: 'right' });
    await page.locator('.menu-pop .menu-item[data-item="drawing.copy"]').click();
    await page.evaluate(() => window.__chartwick.workspace.setActive(1));
    await still(page);
    t.equal((await drawings(page)).length, 0, 'drawings of the other symbol');
    await page.keyboard.press('Control+v');
    await page.waitForFunction(() => window.__chartwick.chart().plugin('drawings').list().length === 4);
    t.equal((await groupsOf(page)).sort(), [['Inner', 'Outer', 2], ['Outer', null, 3]], 'groups on the other symbol');
    const inView = await page.evaluate(() => { const c = window.__chartwick.chart(); const h = c.panes.rect('main').height; return c.plugin('drawings').list().every((d) => d.points.every((p) => { const y = c.panes.priceToY('main', p.p); return y > 0 && y < h; })); });
    t.ok(inView, 'pasted where nobody sees it');
    await drawn(page);
    await t.shot(page, 'other-symbol');
    await run(page, 'edit.undo');
    t.equal((await drawings(page)).length, 0, 'undone');
    await page.evaluate(() => window.__chartwick.workspace.setActive(0));
    await run(page, 'layout.grid', { id: '1' });
  });

  await t.step('intervals in seconds: for coins that have them, not for stocks', async () => {
    const listed = async () => {
      await page.click('[data-open="intervals"]');
      await page.waitForSelector('.menu-pop .menu-item');
      const all = await page.locator('.menu-pop .menu-label').allTextContents();
      return all.filter((x) => /^\d+s$/.test(x));
    };
    t.equal(await listed(), [], 'for a stock');
    await closeMenus(page);
    // The made-up market has none: here one second bars are put together as the server does.
    await page.route(/\/api\/symbol\?/, async (route) => {
      // Asked for the lateness of 10 s, the made-up market would say that it has none.
      const r = await route.fetch({ url: route.request().url().replace(/&tf=\d+s$/, '') });
      await route.fulfill({ response: r, json: { ...(await r.json()), hasSeconds: !route.request().url().includes('NVDA') } });
    });
    const asked = [];
    await page.route(/\/api\/bars\?.*tf=\d+s/, async (route) => {
      const q = new URL(route.request().url()).searchParams;
      asked.push(q.get('symbol') === 'US:NVDA' ? `NVDA ${q.get('tf')}` : q.get('tf'));
      const step = parseInt(q.get('tf'), 10);
      const n = q.get('before') ? 0 : 300;
      const end = Math.floor(Date.UTC(2026, 11, 16, 14) / 1000 / step) * step;
      const ts = Array.from({ length: n }, (_, i) => end - (n - i) * step);
      const c = ts.map((_, i) => 90000 + Math.round(60 * Math.sin(i / 9)));
      await route.fulfill({ json: { symbol: q.get('symbol'), tf: q.get('tf'), session: 'rth', t: ts, o: c.map((x) => x - 5), h: c.map((x) => x + 12), l: c.map((x) => x - 14), c, v: c.map(() => 3), more: false } });
    });
    await use(page, 'BITSTAMP:BTCUSD', '1m');
    await page.waitForFunction(() => window.__chartwick.chart().info?.hasSeconds);
    t.equal(await listed(), ['1s', '5s', '10s', '15s', '30s', '45s'], 'for a coin');
    await t.shot(page, 'seconds-menu');
    await page.locator('.menu-pop [data-item="chart.interval"]').filter({ has: page.locator('.menu-label:text-is("10s")') }).click();
    await page.waitForFunction(() => window.__chartwick.chart().tf === '10s' && window.__chartwick.chart().data.length === 300);
    t.ok(asked.includes('10s'), `asked for ${asked}`);
    await t.shot(page, 'seconds');
    // A share beside the coin: told in the legend, without asking the server for bars it has not.
    await page.evaluate(() => window.__chartwick.commands.run('compare.add', { symbol: 'US:NVDA' }));
    await page.waitForSelector('.legend-row:has-text("no bars of 10 seconds")');
    t.ok(!asked.some((x) => x.startsWith('NVDA')), 'bars that do not exist were asked for');
    await page.evaluate(() => window.__chartwick.commands.run('compare.removeAll'));
    await page.unroute(/\/api\/symbol\?/);
    await use(page, 'US:TEST', '1D');
    await page.unroute(/\/api\/bars\?.*tf=\d+s/);
  });

  await t.step('phone, light, Chinese: by long press and by tap', async () => {
    await page.waitForTimeout(1500);
    await page.context().close();
    const phone = await t.open({ viewport: PHONE, touch: true, theme: 'light', lang: 'zh-CN' });
    await use(phone, 'US:TEST', '1D');
    await phone.waitForFunction(() => window.__chartwick.chart().plugin('event-marks').status === 'ok');
    await phone.evaluate(() => { const c = window.__chartwick.chart(); c.lwc.timeScale().setVisibleLogicalRange({ from: 0, to: c.data.length }); });
    await phone.waitForFunction(() => window.__chartwick.chart().plugin('event-marks').bunches().some((b) => b.many));
    const p = await spot(phone, 'chart.marks', undefined, true);
    await longPress(phone, p);
    await t.shot(phone, 'phone-marks-menu');
    await phone.locator('.menu-sheet .menu-item[aria-haspopup="menu"]').first().click();
    await phone.waitForSelector('.menu-back');
    await phone.locator('.menu-sheet .menu-item[data-item="chart.event.details"]').click();
    await phone.waitForSelector('.event-card');
    await phone.keyboard.press('Escape');
    await phone.waitForSelector('.event-card', { state: 'detached' });
    await phone.touchscreen.tap(p.x, p.y);
    await phone.waitForSelector('.mark-list');
    t.ok(/此处有 \d+ 个标记/.test(await phone.locator('.mark-head').innerText()), 'the heading');
    const wide = await phone.evaluate(() => { const r = document.querySelector('.mark-list').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; });
    t.ok(wide, 'the list is wider than the screen');
    await t.shot(phone, 'phone-marks-list');
    await phone.keyboard.press('Escape');
    await run(phone, 'chart.reset');
    await longPress(phone, await spot(phone, 'chart.empty', undefined, true));
    await closeMenus(phone);
    await run(phone, 'chart.crosshair.lines', { lines: 'horz' });
    t.equal(await lines(phone), ONLY.horz, 'on the phone');
  });
}

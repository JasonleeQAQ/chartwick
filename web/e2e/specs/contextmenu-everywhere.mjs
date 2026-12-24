import { TABS } from '../../src/features/markets/tabs.ts';
import { openPine, run, serverHelpers } from '../checks-panels.mjs';
import { walker } from '../everywhere.mjs';
import { PHONE, ready, TABLET, until } from '../lib.mjs';
import { closeMenus, longPress, menuOpen, pick, readLevel, rightClick, spot } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

/** The list of the time zones is as long as it is. */
const LONG = ['[clock]'];
const LAPTOP = { width: 1440, height: 700 };
const open = (page, id) => page.evaluate((x) => window.__chartwick.panels.open(x), id);
const still = (page, ms = 500) => page.waitForTimeout(ms);
const labels = async (page) => (await readLevel(page, 0)).map((x) => x.label);
const middle = async (page, selector) => {
  const b = await page.locator(selector).first().boundingBox();
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

/** A chart with one of everything on it */
async function prepare(page) {
  await ready(page);
  await serverHelpers(page);
  await page.evaluate(() => { window.__chartwick.workspace.setSymbol('US:TEST'); window.__chartwick.workspace.setInterval('1h'); });
  await still(page);
  await ready(page);
  // The windows after the first one get its chart from the server.
  const there = await page.evaluate(() => window.__chartwick.chart().plugin('indicators').list().length > 0);
  if (!there) for (const [id, name] of [['lib:ema', 'EMA'], ['lib:rsi', 'RSI']]) await run(page, 'indicator.add', { id, name });
  await until(page, () => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().length === 2 && m.list().every((i) => m.result(i.key)); });
  if (there) return;
  await run(page, 'compare.add', { symbol: 'US:AAPL', where: 'second' });
  await page.evaluate(async () => {
    const c = window.__chartwick.chart();
    for (const x of [c.lastClose * 1.01, 900, 910]) await window.makeAlert(Number(x.toFixed(2)), 'US:TEST');
    const m = c.plugin('drawings');
    const bar = (k) => c.data.bars[c.data.length - k].time;
    m.add([
      { ...m.blank('hline', 'main'), points: [{ t: bar(20), p: c.lastClose * 0.995 }] },
      { ...m.blank('trendline', 'main'), points: [{ t: bar(60), p: c.lastClose * 0.98 }, { t: bar(20), p: c.lastClose * 1.005 }] },
      { ...m.blank('fib', 'main'), points: [{ t: bar(150), p: c.lastClose * 0.97 }, { t: bar(120), p: c.lastClose }] },
    ]);
    m.select([m.list()[1].id]);
  });
  await run(page, 'drawing.favorite', { tool: 'trendline' });
  await still(page);
}

/** Asked for from the program, so that a new panel and a new page are walked over too. */
const panelsAt = async (t, page, place, least) => {
  const ids = await page.evaluate((p) => window.__chartwick.panels.list(p).map((d) => d.id), place);
  t.ok(ids.length >= least, `the panels at the ${place}: ${ids}`);
  return ids;
};

/** Everything on the screen answers a right click with a menu that fits and can be used. */
export default async function (t) {
  const walk = walker();
  const page = await t.open({ viewport: LAPTOP });
  await prepare(page);
  await t.step('the chart, the bars around it and the tools', async () => {
    await walk(page, 'the window', { long: LONG });
    await t.shot(page, 'window');
  });
  await t.step('the panels at the right', async () => {
    for (const id of await panelsAt(t, page, 'right', 10)) {
      await open(page, id);
      await still(page, 700);
      await walk(page, id, { region: '.dock-right', same: 5 });
    }
  });
  await t.step('the panels at the bottom', async () => {
    for (const id of await panelsAt(t, page, 'bottom', 4)) {
      await open(page, id);
      if (id === 'pine') await openPine(page);
      await still(page, 700);
      await walk(page, id, { region: '.dock-bottom' });
    }
    await page.evaluate(() => window.__chartwick.panels.close('bottom'));
  });
  await t.step('the pages of the markets', async () => {
    for (const id of TABS) {
      await run(page, `markets.${id}`);
      await page.waitForSelector('.mk-page');
      await still(page, 1200);
      await walk(page, `markets, ${id}`, { region: '.mk-page', step: 18 });
    }
    await run(page, 'markets.close');
  });

  await t.step('what the menus of the tools do', async () => {
    await open(page, 'watchlist');
    await run(page, 'drawing.cursor');
    const tools = () => page.evaluate(() => window.__chartwick.drawing?.session?.favorites?.() ?? [...document.querySelectorAll('.favbar [data-bar]')].map((x) => x.dataset.bar));
    await rightClick(page, await middle(page, '[data-draw="measure"]'));
    await t.shot(page, 'measure');
    await pick(page, 'drawing.favorite');
    await until(page, () => document.querySelector('.favbar [data-bar="measure"]') !== null);
    t.ok((await tools()).includes('measure'), 'the measure tool is in the bar of the favourites');
    await rightClick(page, await middle(page, '.favbar [data-bar="measure"]'));
    await pick(page, 'drawing.favorite');
    await until(page, () => document.querySelector('.favbar [data-bar="measure"]') === null);
    await rightClick(page, await middle(page, '.favbar .float-grip'));
    await pick(page, 'drawing.favbar');
    await until(page, () => document.querySelector('.favbar').hidden);
    await rightClick(page, await middle(page, '.draw-sep'));
    await pick(page, 'drawing.favbar');
    await until(page, () => !document.querySelector('.favbar').hidden);
    await rightClick(page, await middle(page, '[data-draw="remove"]'));
    t.ok((await labels(page)).length >= 3, 'the bin has its menu for the right button too');
    await closeMenus(page);
  });
  await t.step('the bar of a drawing has the menu of the drawing', async () => {
    await page.evaluate(() => { const m = window.__chartwick.chart().plugin('drawings'); m.select([m.list()[1].id]); });
    await page.waitForSelector('.quickbar:not([hidden])');
    await rightClick(page, await middle(page, '.quickbar .float-grip'));
    const got = await readLevel(page, 0);
    await t.shot(page, 'quickbar');
    t.ok(got.some((x) => x.id === 'drawing.remove') && got.some((x) => x.id === 'drawing.settings'), 'remove and settings');
    await pick(page, 'drawing.lock');
    t.ok(await page.evaluate(() => window.__chartwick.chart().plugin('drawings').list()[1].locked), 'locked by it');
    await run(page, 'drawing.lock');
  });
  await t.step('the menu key is about what is selected, and closes what it opened', async () => {
    const key = async () => { await page.keyboard.press('ContextMenu'); await page.waitForSelector('.menu-pop .menu-item'); return (await readLevel(page, 0)).map((x) => x.id); };
    await page.evaluate(() => window.__chartwick.chart().root.focus());
    const first = await key();
    t.ok(first.includes('drawing.clone'), `the drawing: ${first}`);
    await page.keyboard.press('ContextMenu');
    t.ok(!(await menuOpen(page)), 'pressed again it is closed');
    await page.evaluate(() => { const c = window.__chartwick.chart(); c.plugin('drawings').select([]); c.plugin('indicators').select(c.plugin('indicators').list()[0].key); c.root.focus(); });
    t.ok((await key()).includes('indicator.settings'), 'the indicator');
    await page.keyboard.press('ContextMenu');
    await page.evaluate(() => { const c = window.__chartwick.chart(); c.plugin('indicators').select(null); c.root.focus(); });
    t.equal((await key())[0], 'alert.create', 'the chart');
    await closeMenus(page);
  });
  await t.step('a shortcut stands only where it does the same', async () => {
    const keyed = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.menu-pop .menu-item')].map((x) => [x.dataset.item, x.querySelector('.menu-keys')?.textContent ?? ''])));
    await rightClick(page, await spot(page, 'indicator'));
    t.equal((await keyed())['indicator.remove'], 'Del', 'the indicator that was pressed is the selected one');
    await closeMenus(page);
    await page.keyboard.press('Delete');
    await until(page, () => window.__chartwick.chart().plugin('indicators').list().length === 1);
    await run(page, 'edit.undo');
    await rightClick(page, await middle(page, '.wl-row:not([data-symbol="US:TEST"])'));
    const row = await keyed();
    t.ok('alert.create' in row && row['alert.create'] === '' && (row['note.edit'] ?? '') === '', 'Alt+A and Alt+N are for the chart’s symbol');
    await closeMenus(page);
  });
  await page.context().close();

  await t.step('Chinese, light', async () => {
    const zh = await t.open({ viewport: LAPTOP, lang: 'zh-CN', theme: 'light' });
    await prepare(zh);
    const all = await walk(zh, 'the window, Chinese', { long: LONG });
    const latin = [...new Set(all.flatMap((p) => p.items ?? []))].filter((l) => /^[A-Za-z …]{6,}$/.test(l));
    console.log(`    without a Chinese letter: ${latin.join(', ') || 'none'}`);
    await zh.context().close();
  });
  await t.step('a tablet: the tools by a finger', async () => {
    const pad = await t.open({ viewport: TABLET, touch: true });
    await ready(pad);
    for (const name of ['measure', 'cursor']) {
      await longPress(pad, await middle(pad, `[data-draw="${name}"]`));
      t.ok((await readLevel(pad, 0)).length > 2, `the menu of ${name}`);
      t.ok(await pad.evaluate(() => document.querySelector('[data-draw="measure"]').getAttribute('aria-pressed') === 'false'), 'the finger did not take the tool as well');
      await closeMenus(pad);
    }
    await pad.context().close();
  });
  await t.step('a phone', async () => {
    const p = await t.open({ viewport: PHONE, touch: true });
    await prepare(p);
    await walk(p, 'the phone');
    await t.shot(p, 'phone');
    for (const id of ['watchlist', 'alerts', 'news', 'paper']) {
      await p.evaluate(() => { window.__chartwick.panels.close('right'); window.__chartwick.panels.close('bottom'); });
      await open(p, id);
      await still(p, 700);
      await walk(p, `the phone, ${id}`, { region: `[data-panel="${id}"]` });
    }
    await p.context().close();
  });
  walk.done();
}

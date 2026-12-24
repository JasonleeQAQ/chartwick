import { run } from '../checks-panels.mjs';
import { PHONE, ready } from '../lib.mjs';
import { closeMenus, drawn, longPress, rightClick, spot } from '../menus.mjs';
import { prepare } from './contextmenu.mjs';

export const serverArgs = ['-tick', '0'];

const FIRST = ['alert.create', 'paper.at', 'paper.at', 'paper.order', 'chart.settings'];

/** The long menus fit on the screen of a laptop, with all that can be in them. */
export default async function (t) {
  const fits = async (page, name) => {
    const m = await page.evaluate(() => {
      const el = document.querySelector('.menu-pop');
      const list = el.querySelector('.menu') ?? el;
      return { height: Math.round(el.getBoundingClientRect().height), window: innerHeight, inside: list.scrollHeight - list.clientHeight + el.scrollHeight - el.clientHeight, ids: [...el.querySelectorAll('.menu-item')].map((x) => x.dataset.item) };
    });
    console.log(`    ${name}: ${m.ids.length} entries, ${m.height} of ${m.window} px`);
    await t.shot(page, name);
    t.ok(m.inside <= 0 && m.height < m.window - 12, `${name} is taller than the window`);
    t.equal(m.ids.filter((x) => FIRST.includes(x)).slice(0, 5), FIRST, `the first entries of ${name}`);
    t.equal(m.ids.slice(0, 5), FIRST, `nothing stands before them in ${name}`);
    await closeMenus(page);
  };
  const page = await t.open({ viewport: { width: 1280, height: 700 } });
  await prepare(page);
  await t.step('a chart with little on it', async () => {
    for (const target of ['chart.empty', 'chart.series']) { await rightClick(page, await spot(page, target)); await fits(page, `${target}-plain`); }
  });
  await t.step('with everything that adds an entry', async () => {
    await run(page, 'indicator.copy', { ids: ['ind-1'] });
    await run(page, 'chart.series.copy');
    await run(page, 'layout.openInNewCell', { symbol: 'US:MSFT' });
    await ready(page);
    await page.evaluate(() => window.__chartwick.workspace.setActive(0));
    await run(page, 'compare.add', { symbol: 'US:AAPL', where: 'second' });
    await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const m = c.plugin('drawings');
      m.add([{ ...m.blank('hline', 'main'), points: [{ t: c.data.last.time, p: m.context('main').p(20) }] }]);
      window.__chartwick.commands.run('drawing.copy', { ids: [m.list()[0].id] });
      m.select([]);
    });
    await run(page, 'chart.pageLeft');
    await page.waitForTimeout(400);
    for (const target of ['chart.empty', 'chart.series']) { await rightClick(page, await spot(page, target)); await fits(page, `${target}-full`); }
    await page.locator('.cell.active .legend-main .legend-title').first().click({ button: 'right' });
    await page.waitForSelector('.menu-pop');
    await t.shot(page, 'legend');
    t.ok(await page.evaluate(() => { const m = document.querySelector('.menu-pop .menu'); return m.scrollHeight <= m.clientHeight; }), 'the menu of the legend is taller than the window');
    await closeMenus(page);
  });
  await t.step('the other long ones', async () => {
    const low = async (name, first) => {
      const m = await page.evaluate(() => {
        const el = document.querySelector('.menu-pop');
        const list = el.querySelector('.menu') ?? el;
        return { inside: list.scrollHeight - list.clientHeight + el.scrollHeight - el.clientHeight, ids: [...el.querySelectorAll('.menu-item')].map((x) => x.dataset.item) };
      });
      console.log(`    ${name}: ${m.ids.length} entries`);
      await t.shot(page, name);
      t.ok(m.inside <= 0, `the menu of ${name} is ${m.inside} px taller than the window`);
      if (first) t.equal(m.ids[0], first, `the first entry of ${name}`);
      await closeMenus(page);
      return m.ids;
    };
    const press = async (selector) => {
      await page.locator(selector).first().click({ button: 'right' });
      await page.waitForSelector('.menu-pop');
    };
    await press('.cell.active .legend-row:has-text("AAPL")');
    t.equal((await low('compared', 'alert.create')).slice(0, 4), ['alert.create', 'compare.settings', 'compare.visible', 'compare.remove'], 'what is used most is at the top, as for drawings and indicators');
    for (const side of ['left', 'right']) {
      const at = await page.evaluate((s) => {
        const c = window.__chartwick.chart();
        const r = c.root.getBoundingClientRect();
        return { x: s === 'left' ? r.left + 20 : r.right - 20, y: r.top + c.panes.rects()[0].height * 0.7 };
      }, side);
      await rightClick(page, at);
      await low(`priceAxis-${side}`, 'chart.scale.auto');
    }
    await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const m = c.plugin('drawings');
      const n = c.data.length;
      const bar = (k) => c.data.bars[n - k].time;
      const p = c.lastClose;
      m.remove(m.list().map((d) => d.id));
      for (const tool of ['trendline', 'fib', 'long']) m.add([{ ...m.blank(tool, 'main'), points: [{ t: bar(200), p: p * 0.98 }, { t: bar(170), p: p * 1.01 }, ...(tool === 'long' ? [{ t: bar(170), p: p * 0.97 }] : [])] }]);
      window.__chartwick.panels.open('objects');
    });
    // In the tree a drawing has all that it has on the chart, and its name and place too.
    await page.waitForFunction(() => document.querySelectorAll('.tree-row[data-object]').length > 3);
    for (const [k, tool] of ['trendline', 'fib', 'long'].entries()) {
      const id = await page.evaluate((i) => window.__chartwick.chart().plugin('drawings').list()[i].id, k);
      await press(`.tree-row[data-object="${id}"]`);
      await low(`tree-${tool}`, 'alert.create');
    }
    await page.evaluate(() => window.__chartwick.panels.open('watchlist'));
    await press('.wl-row');
    await low('watchlist-row');
    await press('.wl-header');
    await low('watchlist-head', 'watchlist.add');
    // That of the symbol cannot go: the last one can.
    await press('.wl-cols .wl-head [data-order] >> nth=-1');
    await low('watchlist-column', 'watchlist.column.move');
  });
  await page.context().close();

  await t.step('phone: alert and orders first', async () => {
    const p = await t.open({ viewport: PHONE, touch: true });
    await ready(p);
    // The compared symbol comes from the window before, and its line after the bars.
    await p.waitForFunction(() => { const c = window.__chartwick.chart(); const m = c.plugin('compare'); return m.list().every((s) => m.view(s.key).valueAt(c.data.length - 20) !== null); });
    await drawn(p);
    for (const target of ['chart.empty', 'chart.series']) {
      await longPress(p, await spot(p, target, undefined, true));
      t.equal(await p.evaluate(() => [...document.querySelectorAll('.menu-sheet .menu-item')].slice(0, 4).map((x) => x.dataset.item)), FIRST.slice(0, 4), target);
      await p.waitForTimeout(300);
      await t.shot(p, `phone-${target}`);
      await closeMenus(p);
    }
  });
}

import { run } from '../checks-panels.mjs';
import { PHONE, ready } from '../lib.mjs';
import { closeMenus, longPress, rightClick, spot } from '../menus.mjs';
import { prepare } from './contextmenu.mjs';

export const serverArgs = ['-tick', '0'];

const FIRST = ['alert.create', 'paper.at', 'paper.at', 'paper.order', 'chart.settings'];

/** The two long menus of the chart fit on the screen of a laptop, with all that can be in them. */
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
  await page.context().close();

  await t.step('phone: alert and orders first', async () => {
    const p = await t.open({ viewport: PHONE, touch: true });
    await ready(p);
    for (const target of ['chart.empty', 'chart.series']) {
      await longPress(p, await spot(p, target, undefined, true));
      t.equal(await p.evaluate(() => [...document.querySelectorAll('.menu-sheet .menu-item')].slice(0, 4).map((x) => x.dataset.item)), FIRST.slice(0, 4), target);
      await p.waitForTimeout(300);
      await t.shot(p, `phone-${target}`);
      await closeMenus(p);
    }
  });
}

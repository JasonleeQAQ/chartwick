/** A day with the phone: what is held, the sheets of intervals and places, Back, aiming, a position, an alert, sideways. */
import { hands } from '../hands.mjs';
import { PHONE, ready, until } from '../lib.mjs';

const SIDE = { width: 844, height: 390 };

export default async function (t) {
  const page = await t.open({ viewport: PHONE, touch: true });
  const u = hands(page);
  const run = (id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
  const closed = () => page.waitForFunction(() => !document.querySelector('.menu-sheet'));
  const back = async () => { await page.waitForTimeout(150); await u.back(); };
  const sheet = async (name) => {
    await page.waitForSelector('.menu-sheet .menu-item');
    const m = await page.evaluate(() => {
      const el = document.querySelector('.menu-sheet');
      const all = [el, ...el.querySelectorAll('*')];
      const items = [...el.querySelectorAll('.menu-item')];
      return {
        scroll: Math.max(...all.filter((e) => /auto|scroll/.test(getComputedStyle(e).overflowY)).map((e) => e.scrollHeight - e.clientHeight)),
        low: items.filter((e) => e.offsetHeight < 40).map((e) => e.textContent),
        ids: items.map((e) => e.dataset.item),
      };
    });
    await t.shot(page, name);
    t.equal(m.low, [], `${name}: entries lower than a finger`);
    return m;
  };
  const legend = () => page.evaluate(() => document.querySelector('.legend-values').textContent);

  await t.step('what is held has its menu without scrolling, and the crosshair goes with it', async () => {
    await run('indicator.add', { id: 'lib:rsi' });
    await page.waitForSelector('.legend-title:has-text("RSI")');
    const open = (s) => s.match(/^O[\d,.]+/)[0];
    const now = open(await legend());
    await u.hold({ x: 120, y: 420 });
    const chart = await sheet('hold-chart');
    t.ok(chart.scroll <= 1, `the chart's menu scrolls ${chart.scroll} px`);
    t.equal(chart.ids[0], 'alert.create', 'the first entry');
    await back();
    await closed();
    await page.waitForFunction((x) => document.querySelector('.legend-values').textContent.startsWith(x), now);
    await t.shot(page, 'let-go');

    await u.hold('.legend-title:has-text("RSI")');
    const rsi = await sheet('hold-indicator');
    t.ok(rsi.scroll <= 1, `the indicator's menu scrolls ${rsi.scroll} px`);
    t.equal(rsi.ids.slice(0, 3), ['indicator.settings', 'indicator.visible', 'indicator.remove'], 'what is done with an indicator');
    await back();
    await closed();
  });

  await t.step('all intervals are on one screen, and one tap changes to one', async () => {
    await u.tap('.interval-menu');
    const m = await sheet('intervals');
    t.ok(m.scroll <= 1, `it scrolls ${m.scroll} px`);
    await u.tap('.menu-sheet .menu-tile:has(.menu-label:text-is("15m"))');
    await page.waitForFunction(() => window.__chartwick.chart().tf === '15m');
    await closed();
    await run('chart.interval', { tf: '1D' });
    await ready(page);
  });

  await t.step('the menu shows the places at once; Back goes one submenu up, then out', async () => {
    await u.tap('[data-command="app.menu"] >> visible=true');
    const m = await sheet('app-menu');
    for (const id of ['markets.open', 'panel.news', 'panel.calendar', 'panel.screen']) t.ok(m.ids.indexOf(id) >= 0 && m.ids.indexOf(id) < 12, `${id} is among the tiles`);
    const cut = await page.evaluate(() => [...document.querySelectorAll('.menu-tile .menu-label')].filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent));
    t.equal(cut, [], 'names that are cut');
    await page.locator('.menu-sheet .menu-item:has-text("Look and language")').tap();
    await page.waitForSelector('.menu-back');
    await back();
    await page.waitForSelector('.menu-sheet .menu-tile');
    await back();
    await closed();
    t.ok(await page.evaluate(() => Boolean(window.__chartwick)), 'the program is still there');
  });

  await t.step('aiming with a finger: one cross, its price and time on the axes; Back puts the tool down', async () => {
    await run('drawing.tool.trendline');
    await page.waitForSelector('.aimbar:not([hidden])');
    await u.swipe({ x: 200, y: 500 }, { x: 150, y: 430 });
    const at = await page.evaluate(() => {
      const m = window.__chartwick.chart().plugin('drawings');
      const aim = m.aimed('main');
      const text = (l) => l.map((v) => v.text());
      return { aim, prices: text(m.layer('main').priceAxisViews()), times: text(m.layer('main').timeAxisViews()) };
    });
    t.ok(at.aim && at.prices.length === 1 && at.times.length === 1, `the labels: ${JSON.stringify(at)}`);
    t.ok(Math.abs(Number(at.prices[0].replace(/,/g, '')) - at.aim.p) < 0.01, `the price: ${JSON.stringify(at)}`);
    await t.shot(page, 'aim');
    await page.setViewportSize(SIDE);
    await until(page, () => { const c = window.__chartwick.chart(); const m = c.plugin('drawings'); const a = m.interact.aim; const r = c.panes.rect('main'); return innerWidth === 844 && m.aimed('main') && a.y < r.height && a.x < r.width; });
    await t.shot(page, 'aim-turned');
    await page.setViewportSize(PHONE);
    await page.waitForTimeout(350);
    await back();
    await page.waitForFunction(() => document.querySelector('.aimbar').hidden);
    t.equal(await page.evaluate(() => window.__chartwick.chart().plugin('drawings').list().length), 0, 'drawings');
  });

  await t.step('the label of a position is clear of the legend and of the buttons', async () => {
    await page.evaluate(async () => {
      const { accounts } = await (await fetch('/api/paper/accounts')).json();
      await fetch(`/api/paper/accounts/${accounts[0].id}/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol: window.__chartwick.chart().symbol, side: 'buy', type: 'market', qty: 1 }) });
    });
    await page.waitForSelector('.paper-line-text');
    // As if it had risen under them: the price itself is behind the legend.
    await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const p = c.data.last.close;
      c.lwc.priceScale('right').setVisibleRange({ from: p * 0.8, to: p * 1.008 });
    });
    await until(page, () => {
      const r = (e) => e.getBoundingClientRect();
      const label = r(document.querySelector('.paper-line-text').parentElement);
      const under = [...document.querySelectorAll('.legend-row, .legend-summary, .paper-quick-box')].filter((e) => e.checkVisibility()).some((e) => { const b = r(e); return b.width > 0 && b.bottom > label.top + 1 && b.top < label.bottom - 1 && b.right > label.left && b.left < label.right; });
      const c = window.__chartwick.chart();
      const line = c.root.getBoundingClientRect().top + c.panes.rects()[0].top + c.mainSeries().priceToCoordinate(c.plugin('paper-lines').items().find((l) => l.kind === 'position').price);
      const legend = r(document.querySelector('.legend-main'));
      return line > legend.top && line < legend.bottom && label.top >= legend.bottom && label.top < 260 && !under;
    });
    await t.shot(page, 'position');
    await run('chart.reset');
  });

  await t.step('an alert that is tapped shows its chart', async () => {
    await page.evaluate(() => fetch('/api/alerts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol: 'US:QQQ', conditions: [{ left: { type: 'price' }, op: 'crossing', right: { type: 'value', value: 1 } }], trigger: 'once', notify: { popup: true }, enabled: true }) }));
    await page.evaluate(() => window.__chartwick.panels.open('alerts'));
    await page.locator('[data-panel="alerts"] [data-row]:has-text("QQQ")').tap();
    await page.waitForFunction(() => window.__chartwick.panels.current('right') === null && window.__chartwick.chart().symbol === 'US:QQQ');
  });

  await t.step('sideways the picture of a payoff stands beside its legs', async () => {
    await page.setViewportSize(SIDE);
    await run('options.payoff', { symbol: 'US:AAPL' });
    await page.click('[data-plan="bullCall"]:not([disabled])');
    await page.waitForSelector('[data-leg="1"]');
    await page.locator('[data-leg="1"] input').last().scrollIntoViewIfNeeded();
    const [plot, leg] = await Promise.all(['.opt-box[data-chart="payoff"] .st-plot', '[data-leg="1"]'].map((s) => page.locator(s).boundingBox()));
    await t.shot(page, 'payoff-sideways');
    t.ok(plot.y > 40 && plot.y + plot.height <= SIDE.height && leg.x >= plot.x + plot.width, `picture ${JSON.stringify(plot)}, leg ${JSON.stringify(leg)}`);
    const wide = await page.evaluate(() => { const l = document.querySelector('[data-leg="1"]'); const r = l.getBoundingClientRect().right; return [...l.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > r + 1).length; });
    t.equal(wide, 0, 'fields beside the leg');
  });
}

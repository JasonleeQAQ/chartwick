import { openPine, run, saveAs, serverHelpers } from '../checks-panels.mjs';
import { PASSWORD, PHONE, ready } from '../lib.mjs';
import { closeMenus, longPress, readMenu, rightClick, spot } from '../menus.mjs';
import { prepare } from './contextmenu.mjs';
import { MACD, openTab, report } from './strategy.mjs';

export const serverArgs = ['-tick', '0'];

/** What stays as it is in Chinese: names the user gave, symbols, intervals, abbreviations. */
const NAMES = /^(English|Watchlist|Second list|[A-Z0-9:._ ()+-]+|\d+.*)$/;

/** Every menu in Chinese and in the light theme: no entry without a text, none left in English. Its pictures are for looking at. */
export default async function (t) {
  const left = [];
  const look = async (page, name, open, sub = true) => {
    for (const it of await readMenu(page, open)) {
      if (!it.label || /^[a-z]\w*(\.\w+)+$/.test(it.label)) left.push(`${name}: no text for ${it.id} (${it.label})`);
      else if (!/[\u4e00-\u9fff]/.test(it.label) && !NAMES.test(it.label)) left.push(`${name}: "${it.label}" [${it.id}]`);
    }
    await open();
    const more = page.locator('.menu-pop .menu-item[aria-haspopup="menu"]:not(:disabled)');
    if (sub && (await more.count()) > 0) {
      await more.first().hover();
      await page.waitForFunction(() => document.querySelectorAll('.menu-pop').length === 2);
    }
    await t.shot(page, name);
    await closeMenus(page);
  };

  const page = await t.open({ lang: 'zh-CN', theme: 'light' });
  await serverHelpers(page);
  await prepare(page);
  await run(page, 'chart.pageLeft');
  const at = (target, id) => async () => rightClick(page, await spot(page, target, id));
  const on = (selector) => async () => {
    await page.locator(selector).first().click({ button: 'right' });
    await page.waitForSelector('.menu-pop');
  };

  // The empty part of a bar has a width only: no element to click on for Playwright.
  const empty = (selector) => async () => {
    const b = await page.locator(selector).boundingBox();
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2, { button: 'right' });
    await page.waitForSelector('.menu-pop');
  };

  await t.step('charts', async () => {
    for (const target of ['chart.empty', 'chart.series', 'chart.priceAxis', 'chart.timeAxis']) await look(page, target, at(target));
    await look(page, 'indicator', at('indicator', 'ind-1'));
    await run(page, 'compare.add', { symbol: 'US:AAPL', where: 'second' });
    await look(page, 'compare', at('compare', 'c1'));
    await run(page, 'compare.removeAll');
    await look(page, 'chart.pane', at('chart.pane', await page.evaluate(() => window.__chartwick.chart().panes.ids()[1])));
    await look(page, 'legend.symbol', on('.legend-main .legend-title'));
  });
  await t.step('panels', async () => {
    await look(page, 'watchlist.row', on('.wl-row'));
    await look(page, 'watchlist.section', on('.wl-sec-header'));
    await look(page, 'watchlist.header', on('.wl-cols'));
    await run(page, 'watchlist.group', { group: 'industry' });
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.wl-sec-name')).some((x) => x.textContent === '半导体'));
    await look(page, 'watchlist.group', on('.wl-sec-header'));
    await run(page, 'watchlist.group', { group: 'section' });
    await look(page, 'panel.tab', on('.rail .panel-btn'));
    await look(page, 'layout.tab', on('.layout-btn'));
    await page.evaluate(() => window.__chartwick.panels.open('objects'));
    await look(page, 'objectTree.item', on('.tree-row[data-object="ind-2"]'));
    await page.evaluate(() => window.makeAlert());
    await page.evaluate(() => window.__chartwick.panels.open('alerts'));
    await page.waitForSelector('.alert-card[data-alert]');
    await look(page, 'alert.item', on('.alert-card[data-alert]'));
  });
  await t.step('both bars, the search and the trade buttons', async () => {
    for (const part of ['symbol', 'intervals', 'types', 'indicators', 'templates', 'alert', 'replay', 'markets', 'arrangement', 'theme', 'notices', 'account']) await look(page, `bar.${part}`, on(`.topbar [data-part="${part}"]`), false);
    await look(page, 'bar', empty('.topbar > .spacer'), false);
    await look(page, 'status', empty('.statusbar > .spacer'), false);
    await look(page, 'paper.quick', on('.paper-quick-box [data-side="buy"]'), false);
    await look(page, 'paper.quick.quantity', on('.paper-quick-box input'), false);
    await run(page, 'symbol.search', { text: 'nvda' });
    await page.waitForSelector('.search-row[data-symbol="US:NVDA"]');
    await look(page, 'search.hit', on('.search-row[data-symbol="US:NVDA"]'), false);
    while ((await page.locator('.dialog').count()) > 0) await page.keyboard.press('Escape');
  });
  await t.step('a drawing', async () => {
    await run(page, 'drawing.tool.hline');
    const p = await spot(page, 'chart.empty');
    await page.mouse.click(p.x, p.y);
    await page.waitForFunction(() => window.__chartwick.chart().plugin('drawings').list().length === 1);
    await look(page, 'drawing', at('drawing'));
  });
  await t.step('Pine editor', async () => {
    await openPine(page);
    await run(page, 'pine.new');
    for (const name of ['OLDER', 'NEWER']) await saveAs(page, name);
    await look(page, 'pine.editor', on('.pine-status'));
    await page.evaluate(() => { const e = window.__chartwick.pine(); e.reset('//@version=6\nindicator("Menus")\nif bar_index % 50 == 0\n    log.info("bar {0}", bar_index)\nplot(close)\n', 'MENUS'); e.drawer('console'); return e.run(); });
    await look(page, 'pine.text', on('.pine-text .cm-line'));
    await page.evaluate(() => window.__chartwick.panels.setSize('bottom', 420));
    // A row in view: scrolling closes menus.
    await look(page, 'pine.console', on('.pine-row.log:last-child'));
    await run(page, 'indicator.removeAll');
    await page.evaluate(() => window.saveScript());
    await look(page, 'pine.script', async () => {
      if ((await page.locator('.pine-open').count()) === 0) await run(page, 'pine.openDialog');
      await on('.pine-script')();
    });
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__chartwick.pine().drawer(null));
  });
  await t.step('strategy tester', async () => {
    await run(page, 'indicator.add', MACD);
    await report(page);
    await look(page, 'strategy', on('.st-name'));
    await look(page, 'strategy.chart', on('.st-body canvas'));
    await look(page, 'strategy.mark', at('strategy.mark'));
    await look(page, 'legend.strategy', on('.legend-row:has([data-action="report"]) .legend-title'));
    await openTab(page, 'trades');
    await look(page, 'strategy.trade', on('.st-row'));
    await look(page, 'strategy.header', on('.st-grid-head [data-column="pnl"]'));
    await openTab(page, 'optimize');
    await page.locator('[data-vary]').first().check();
    await page.click('.st-optimize .btn.primary');
    await page.waitForSelector('.st-optimize .st-row', { timeout: 60_000 });
    await look(page, 'strategy.trial', on('.st-optimize .st-row'));
    await page.evaluate(() => window.__chartwick.commands.run('alert.create', { chart: window.__chartwick.chart(), indicator: { key: window.__chartwick.chart().plugin('indicators').list().at(-1).key } }));
    t.ok(/[\u4e00-\u9fff]/.test(await page.locator('.dialog [data-hint="sizes"]').innerText()), 'the word about sizes is not in Chinese');
    await t.shot(page, 'strategy-alert');
    await page.keyboard.press('Escape');
  });
  await t.step('the key of the two-step sign-in', async () => {
    await run(page, 'account.twostep');
    await page.waitForSelector('.twostep-dialog input');
    await page.keyboard.type(PASSWORD);
    await page.keyboard.press('Enter');
    // It is not on before a code of the app was given, so nobody else needs one.
    await page.waitForSelector('.twostep-qr svg');
    await look(page, 'twostep', on('.twostep-qr'));
    await page.keyboard.press('Escape');
  });
  await page.context().close();

  await t.step('phone', async () => {
    // The light theme is stored by now.
    const p = await t.open({ lang: 'zh-CN', viewport: PHONE, touch: true });
    await ready(p);
    const press = async () => longPress(p, await spot(p, 'chart.empty', undefined, true));
    await look(p, 'phone', press, false);
    await press();
    await p.locator('.menu-sheet [aria-haspopup="menu"]').first().click();
    await p.waitForSelector('.menu-back');
    await t.shot(p, 'phone-submenu');
  });

  t.equal(left, [], 'entries that are not in Chinese');
}

import { checks, forget, plain, run, serverHelpers } from '../checks-panels.mjs';
import { PHONE, ready, until } from '../lib.mjs';
import { clickEvery, closeMenus, copies, dialog, longPress, readMenu } from '../menus.mjs';
import { prepare } from './contextmenu.mjs';

export const serverArgs = ['-tick', '0'];

const pageOf = { after: async (p) => { await p.waitForSelector('.mk-page'); await run(p, 'markets.close'); await p.waitForSelector('.mk-page', { state: 'detached' }); } };
const popover = (sel) => ({ after: async (p) => { await p.waitForSelector(sel); await p.keyboard.press('Escape'); await p.waitForSelector(sel, { state: 'detached' }); } });
const rightPanel = { ...plain(() => window.__chartwick.panels.current('right')), before: (p) => p.evaluate(() => window.__chartwick.panels.open('watchlist')), after: (p) => p.evaluate(() => window.__chartwick.panels.open('watchlist')) };
const bottomPanel = { ...plain(() => window.__chartwick.panels.current('bottom')), after: (p) => p.evaluate(() => window.__chartwick.panels.close('bottom')) };

const own = {
  'app.palette': dialog('.search-dialog'),
  'app.keys': dialog(''),
  'app.fullscreen': plain(() => document.fullscreenElement !== null, { after: (p) => p.evaluate(() => document.fullscreenElement && document.exitFullscreen()) }),
  'app.theme': plain(() => document.documentElement.dataset.theme, { after: (p) => run(p, 'app.theme') }),
  'panel.alerts': rightPanel,
  'panel.pine': bottomPanel,
  'panel.tester': bottomPanel,
  'alert.settings': dialog(''),
  'notices.open': popover('.notices'),
  ...Object.fromEntries(['start', 'world', 'screener', 'heatmap', 'movers', 'pine', 'list'].map((k) => [`markets.${k}`, pageOf])),
  'chart.volume.height': { read: () => window.__chartwick.chart().settings.get().volume.height, radio: true },
  'paper.qty': plain(() => document.querySelector('.paper-quick-qty').value, { radio: true }),
  'layout.divider': plain(() => window.__chartwick.workspace.uneven, { want: (_i, _b, now) => now === false }),
};

/** Menus of what lies around the charts: both bars, the search, the buttons on the chart, and the empty parts of panels. */
export default async function (t) {
  const page = await t.open();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await serverHelpers(page);
  await prepare(page);
  const seen = { clicked: [], disabled: [], failures: [] };
  const on = (selector, n = 0, at = undefined) => async () => {
    await page.locator(selector).nth(n).click({ button: 'right', position: at, force: true });
    await page.waitForSelector('.menu-pop');
  };
  const every = (name, open, only = undefined, more = {}) => t.step(name, () => clickEvery(t, page, name, open, { ...checks, ...own, ...more }, seen, only));
  const ids = async (open) => (await readMenu(page, open)).map((x) => x.id);
  const alive = (name, open, wanted) =>
    t.step(name, async () => {
      const all = await readMenu(page, open);
      t.equal(wanted.filter((id) => !all.some((x) => x.id === id)), [], `missing in ${name}`);
      // What cannot be used now has no place in these.
      t.equal(all.filter((x) => !x.label || /^[a-z]\w*(\.\w+)+$/.test(x.label)).map((x) => x.id), [], `without a text in ${name}`);
    });
  const top = (part, n = 0) => on(`.topbar [data-part="${part}"]`, n);
  const bar = (selector) => async () => {
    const b = await page.locator(selector).boundingBox();
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2, { button: 'right' });
    await page.waitForSelector('.menu-pop');
  };

  // --- The bar at the top -----------------------------------------------------------------------
  const PARTS = ['symbol', 'compare', 'intervals', 'types', 'indicators', 'templates', 'alert', 'replay', 'markets', 'undo', 'layouts', 'arrangement', 'camera', 'fullscreen', 'theme', 'settings', 'notices', 'account'];
  await t.step('every button of the top bar has a menu, and can go and come back', async () => {
    for (const part of PARTS) {
      const got = await ids(top(part));
      t.ok(got.length > 1, `the menu of ${part}`);
      t.equal(got.includes('bar.hide'), part !== 'symbol', `hide ${part}`);
    }
    const there = () => page.locator('.topbar [data-part="replay"]').isVisible();
    await top('replay')();
    await page.click('.menu-pop [data-item="bar.hide"]');
    await page.waitForFunction(() => document.querySelector('.topbar [data-part="replay"]').offsetWidth === 0);
    await t.shot(page, 'hidden');
    await page.reload();
    await ready(page);
    t.equal(await there(), false, 'after a reload');
    await bar('.topbar > .spacer')();
    await t.shot(page, 'menu-bar');
    await page.click('.menu-pop [data-item="bar.part"]:has-text("Replay")');
    await closeMenus(page);
    t.equal(await there(), true, 'brought back');
    await forget('bars.top')(page);
  });
  await serverHelpers(page);
  await every('bar', bar('.topbar > .spacer'), ['bar.part']);
  await page.evaluate(() => window.__chartwick.store.update((s) => { s.prefs['bars.top'] = ['replay', 'theme']; s.prefs.intervals = ['5m', '1D']; }));
  await every('bar, two hidden', bar('.topbar > .spacer'), ['bar.all']);
  await every('an interval, others chosen', on('.tf-btn', 0), ['bar.intervals.reset']);
  await every('an interval', on('.tf-btn', 1), ['bar.interval', 'chart.interval', 'bar.hide']);
  await t.step('an interval in the bar says that a click takes it out', async () => {
    const all = await readMenu(page, on('.tf-btn', 1));
    t.equal(['bar.interval', 'bar.hide'].map((id) => all.find((x) => x.id === id)?.label), ['Take 5m out of the bar', 'Hide all interval buttons'], 'names');
    t.equal(all.find((x) => x.id === 'bar.interval').checked, null, 'no tick beside words that say what happens');
  });
  await every('chart types', top('types'), ['bar.type', 'bar.hide']);
  await every('markets', top('markets'), (x) => x.id.startsWith('markets.'));
  await every('the theme', top('theme'), ['app.theme']);
  await every('the bell', top('notices'), ['notices.open', 'panel.alerts', 'alert.settings']);
  await alive('the symbol', top('symbol'), ['symbol.search', 'symbol.copy', 'symbol.info', 'watchlist.addTo', 'alert.create', 'symbol.openTab']);
  await alive('replay', top('replay'), ['replay.pick', 'replay.date', 'replay.first']);
  await alive('the account', top('account'), ['backup.open', 'account.sessions', 'account.logout']);

  // --- The bar at the bottom ----------------------------------------------------------------------
  await every('status bar', bar('.statusbar > .spacer'));
  await alive('ranges', on('.statusbar [data-part="ranges"] button'), ['chart.goTo', 'bar.hide']);
  await every('clock', on('.statusbar [data-part="clock"]'), ['chart.zone']);
  await every('scale', on('.statusbar [data-part="scale"]'), (x) => x.id.startsWith('chart.'));

  // --- Templates ----------------------------------------------------------------------------------
  await run(page, 'indicator.template.save');
  await page.fill('.dialog input', 'My set');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.toast:has-text("My set")');
  await page.waitForTimeout(300);
  const stored = () => page.evaluate(async () => (await (await fetch('/api/docs/indicator_template?full=1')).json()));
  const row = async () => {
    await page.click('.topbar [data-open="indicator-templates"]');
    await page.locator('.menu-item[data-item="indicator.template.apply"]').first().click({ button: 'right' });
    await page.waitForSelector('.context-menu');
  };
  await t.step('a template: renamed, brought up to date, deleted after a question', async () => {
    await row();
    await t.shot(page, 'template');
    await page.click('.context-menu [data-item="indicator.template.rename"]');
    await page.fill('.dialog input', 'Renamed set');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.querySelector('.dialog'));
    await page.waitForTimeout(300);
    t.ok(JSON.stringify(await stored()).includes('Renamed set'), 'the new name is stored');
    await run(page, 'indicator.removeAll');
    await run(page, 'indicator.add', { id: 'lib:sma', name: 'SMA' });
    await page.waitForFunction(() => window.__chartwick.chart().snapshot().indicators.length === 1);
    await row();
    await page.click('.context-menu [data-item="indicator.template.update"]');
    await page.waitForSelector('.toast:has-text("Renamed set")');
    const now = JSON.stringify(await stored());
    t.ok(now.includes('lib:sma') && !now.includes('lib:rsi'), 'it has what is on the chart now');
    await row();
    await page.click('.context-menu [data-item="indicator.template.delete"]');
    await page.waitForSelector('.dialog .btn.danger');
    await page.keyboard.press('Escape');
    t.ok(JSON.stringify(await stored()).includes('Renamed set'), 'Escape keeps it');
    await row();
    await page.click('.context-menu [data-item="indicator.template.delete"]');
    await page.click('.dialog .btn.danger');
    await page.waitForSelector('.toast:has-text("deleted")');
    t.ok(!JSON.stringify(await stored()).includes('Renamed set'), 'it is gone');
  });

  // --- The search -----------------------------------------------------------------------------------
  const hit = async () => {
    if ((await page.locator('.search-dialog').count()) === 0) await run(page, 'symbol.search', { text: 'nvda' });
    await page.waitForSelector('.search-row[data-symbol="US:NVDA"]');
    await on('.search-row[data-symbol="US:NVDA"]')();
  };
  const shut = async (p) => { while ((await p.locator('.dialog').count()) > 0) await p.keyboard.press('Escape'); };
  await t.step('a hit of the search', async () => {
    await alive('search.hit', hit, ['watchlist.open', 'layout.openInNewCell', 'symbol.openTab', 'symbol.info', 'alert.create', 'watchlist.compare', 'watchlist.addTo', 'symbol.copy']);
    await hit();
    await t.shot(page, 'search-hit');
    await page.click('.context-menu [data-item="watchlist.open"]');
    await page.waitForFunction(() => window.__chartwick.chart().symbol === 'US:NVDA' && !document.querySelector('.search-dialog'));
    await hit();
    await page.click('.context-menu [data-item="symbol.copy"]');
    await until(page, async () => (await navigator.clipboard.readText()) === 'US:NVDA');
    t.equal(await page.locator('.search-dialog').count(), 1, 'the search stays');
    await shut(page);
  });

  // --- On the chart ----------------------------------------------------------------------------------
  await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:TEST'));
  await ready(page);
  const quick = '.paper-quick-box';
  await every('the quantity', on(`${quick} input`), ['paper.qty']);
  await alive('Buy', on(`${quick} [data-side="buy"]`), ['paper.order', 'paper.qty', 'paper.confirm', 'paper.buttons', 'chart.settings']);
  await t.step('the quantity being written keeps the menu of the browser', async () => {
    await page.click(`${quick} input`);
    await page.click(`${quick} input`, { button: 'right' });
    await page.waitForTimeout(200);
    await page.keyboard.press('Escape');
    await page.evaluate(() => document.activeElement.blur());
  });

  // Alerts far above and one far below: a mark at each edge of the pane.
  await page.evaluate(async () => { for (const p of [900, 910, 920, 1]) await window.makeAlert(p, 'US:TEST'); });
  await page.waitForFunction(() => { const l = window.__chartwick.chart().plugin('alert-lines').layer('main')?.layout; return l?.above.length === 3 && l.below.length === 1; });
  const badge = (ids) => async () => {
    const p = await page.evaluate((n) => {
      const c = window.__chartwick.chart();
      const box = c.root.getBoundingClientRect();
      for (let x = box.width - 8; x > box.width * 0.6; x -= 4) for (let y = 2; y < box.height; y += 5) {
        const at = c.pointer.locate(box.left + x, box.top + y);
        const hit = at.area === 'pane' && c.hitTest(at);
        if (hit && hit.target === 'alertLine' && hit.ids.length === n) return { x: box.left + x - 4, y: box.top + y + 4 };
      }
      return null;
    }, ids);
    t.ok(p, `no mark of ${ids} alerts`);
    await page.mouse.move(p.x, p.y);
    await page.mouse.click(p.x, p.y, { button: 'right' });
    await page.waitForSelector('.menu-pop');
  };
  await badge(3)();
  await t.shot(page, 'badge');
  await closeMenus(page);
  await alive('the mark of three alerts', badge(3), ['alert.locate', 'alert.edit', 'alert.pause', 'alert.delete', 'chart.line.alerts', 'chart.settings']);
  await alive('the mark of one alert', badge(1), ['alert.locate', 'alert.edit', 'alert.toggle', 'alert.delete']);

  const column = async () => {
    const p = await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const box = c.root.getBoundingClientRect();
      for (let x = 60; x < box.width - 120; x += 5) for (let y = box.height - 60; y > box.height * 0.6; y -= 6) {
        const at = c.pointer.locate(box.left + x, box.top + y);
        if (at.area === 'pane' && at.pane === 'main' && c.hitTest(at)?.target === 'volume' && document.elementFromPoint(box.left + x, box.top + y)?.closest('[data-over-chart]') === null) return { x: box.left + x, y: box.top + y };
      }
      return null;
    });
    t.ok(p, 'no column of the volume was found');
    await page.mouse.click(p.x, p.y, { button: 'right' });
    await page.waitForSelector('.menu-pop');
  };
  await column();
  await t.shot(page, 'volume');
  await closeMenus(page);
  await every('the volume', column, undefined, {
    'chart.volume.copy': copies((text) => /^\d+(\.\d+)?$/.test(text)),
    'indicator.add': { read: () => window.__chartwick.chart().snapshot().indicators.length },
  });

  // --- Between charts, and beside the rows -------------------------------------------------------------
  await run(page, 'layout.openInNewCell', { symbol: 'US:MSFT' });
  await ready(page);
  await page.evaluate(() => { const s = document.querySelector('.grid > .splitter'); s.focus(); });
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => window.__chartwick.workspace.uneven);
  await t.shot(page, 'divider');
  await every('layout.divider', on('.grid > .splitter'), ['layout.divider']);
  await run(page, 'layout.single');

  await page.evaluate(() => window.__chartwick.panels.open('objects'));
  const under = (selector) => async () => {
    await page.waitForTimeout(250); // a panel that has just come takes its place
    const b = await page.locator(selector).boundingBox();
    await page.mouse.click(b.x + b.width / 2, b.y + b.height - 12, { button: 'right' });
    await page.waitForSelector('.menu-pop');
  };
  await alive('object tree, below the rows', under('[data-panel="objects"]'), ['indicator.add', 'compare.add']);
  await page.evaluate(() => window.__chartwick.panels.open('depth'));
  await page.waitForSelector('.depth');
  await alive('depth ladder of a stock', under('[data-panel="depth"]'), ['paper.order', 'panel.depth']);
  await page.evaluate(() => window.__chartwick.panels.open('watchlist'));
  await page.evaluate(() => window.__chartwick.panels.open('paper'));
  await page.waitForSelector('[data-panel="paper"] table');
  await alive('paper trading, no row', under('[data-panel="paper"]'), ['paper.order', 'paper.account.new', 'paper.export']);
  await run(page, 'indicator.removeAll');
  await page.evaluate(() => window.__chartwick.panels.open('tester'));
  await page.waitForSelector('[data-empty="tester"]');
  await every('strategy tester, empty', under('[data-panel="tester"]'), ['panel.pine', 'panel.tester'], { 'panel.tester': plain(() => window.__chartwick.panels.current('bottom'), { after: (p) => p.evaluate(() => window.__chartwick.panels.open('tester')) }), 'panel.pine': plain(() => window.__chartwick.panels.current('bottom'), { after: (p) => p.evaluate(() => window.__chartwick.panels.open('tester')) }) });
  await page.evaluate(() => window.__chartwick.panels.close('bottom'));
  await alive('notices', async () => {
    if ((await page.locator('.notices').count()) === 0) await run(page, 'notices.open');
    await page.waitForSelector('.notices');
    await on('.notices .notice-head', 0, { x: 330, y: 20 })(); // beside the tabs
  }, ['panel.alerts', 'alert.settings']);
  await page.keyboard.press('Escape');
  await run(page, 'markets.heatmap');
  await page.waitForSelector('.heat-area');
  await alive('the bar above the heatmap', on('.mk-bar', 0, { x: 775, y: 8 }), ['markets.heat']);
  await run(page, 'markets.close');
  await page.context().close();

  // --- With a finger ------------------------------------------------------------------------------------
  await t.step('phone: a long press on the bar', async () => {
    const p = await t.open({ viewport: PHONE, touch: true });
    await ready(p);
    for (const part of ['symbol', 'intervals', 'types', 'indicators']) {
      const b = await p.locator(`.topbar [data-part="${part}"]:visible`).first().boundingBox();
      const all = await readMenu(p, () => longPress(p, { x: b.x + b.width / 2, y: b.y + b.height / 2 }));
      t.ok(all.length > (part === 'indicators' ? 0 : 1), `the menu of ${part}`); // no indicators yet: only to add one
      t.ok(!all.some((x) => x.id === 'bar.hide'), 'nothing is taken out of the bar of a phone');
    }
    await p.locator('.topbar [data-part="symbol"]').boundingBox().then((b) => longPress(p, { x: b.x + 30, y: b.y + 15 }));
    await t.shot(p, 'phone-symbol');
  });

  t.save('clicked.txt', seen.clicked.join('\n'));
  console.log(`  ${seen.clicked.length} entries clicked, ${seen.disabled.length} greyed out`);
  if (seen.failures.length > 0) throw new Error(`${seen.failures.length} entries failed:\n    ${seen.failures.join('\n    ')}`);
}

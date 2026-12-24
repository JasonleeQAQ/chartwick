import { hands, habits } from '../hands.mjs';
import { PHONE } from '../lib.mjs';
import { drawn, spot, touch } from '../menus.mjs';

/** An ordinary day on the phone, with one hand and the Back button. See habits.mjs. */
export default async function (t) {
  const page = await t.open({ viewport: PHONE, touch: true });
  const u = hands(page);
  const { habit, save } = habits(t, page, u);
  const shows = ([symbol, tf]) => { const c = window.__chartwick.chart(); return c.symbol === symbol && (!tf || c.tf === tf) && c.data.length > 0 && !document.querySelector('.cell-notice.loading:not([hidden])'); };
  const bare = () => !document.querySelector('.dialog, .menu-sheet') && ['right', 'bottom'].every((a) => window.__chartwick.panels.current(a) === null) && !document.querySelector('.mk-page');
  const button = (id) => `[data-panel-button="${id}"] >> visible=true`;
  const row = (s) => `.wl-row[data-symbol="${s}"]`;
  const drawings = (n) => window.__chartwick.chart().plugin('drawings').list().length === n;
  const url = page.url();
  const sheet = async () => {
    await page.waitForSelector('.menu-sheet .menu-item');
    // It slides in.
    await page.waitForTimeout(300);
  };

  // --- The list and the symbol ---------------------------------------------------------------
  await habit('the list, a row: the chart is there', 2, async () => { await u.tap(button('watchlist')); await page.waitForSelector(row('US:QQQ')); await page.waitForTimeout(300); await u.tap(row('US:QQQ')); }, (x) => { const c = window.__chartwick.chart(); return c.symbol === x && c.data.length > 0 && window.__chartwick.panels.current('right') === null; }, 'US:QQQ');
  await t.shot(page, 'row');
  await habit('the next one', 2, async () => { await u.tap(button('watchlist')); await page.waitForTimeout(300); await u.tap(row('US:SPY')); }, shows, ['US:SPY']);
  await habit('Back closes the list, not the page', 2, async () => { await u.tap(button('watchlist')); await page.waitForTimeout(300); await u.back(); }, bare);
  await habit('the list is pulled down by its head', 2, async () => { await u.tap(button('watchlist')); await page.waitForTimeout(300); const b = await page.locator('.dock-right .panel-head >> visible=true').boundingBox(); await u.swipe({ x: 190, y: b.y + 20 }, { x: 190, y: b.y + 220 }); }, bare);
  // The tap that follows a pull at once is not lost: Chromium would swallow it after a throw.
  await t.step('a short pull lets it go back', async () => {
    await u.tap(button('watchlist'));
    await page.waitForTimeout(300);
    const at = await page.locator('.dock-right .panel-head >> visible=true').boundingBox();
    await touch(page, { x: 190, y: at.y + 20 }, 250, async (send) => { for (const d of [10, 20, 30, 40]) { await send('touchMove', [{ x: 190, y: at.y + 20 + d, id: 1 }]); await page.waitForTimeout(60); } await t.shot(page, 'pulled'); });
    await page.waitForTimeout(300);
    t.equal((await page.locator('.dock-right .panel-head >> visible=true').boundingBox()).y, at.y, 'where it is');
    await u.back();
    await page.waitForFunction(bare);
  });
  await habit('another symbol by typing', 3, async () => { await u.tap('.symbol-btn'); await page.waitForSelector('.search-dialog'); await u.type('nvda'); await page.waitForSelector('.search-dialog .search-row[data-symbol="US:NVDA"]'); await u.tap('.search-dialog .search-row[data-symbol="US:NVDA"]'); }, shows, ['US:NVDA']);
  await habit('another interval, without scrolling', 2, async () => { await u.tap('.interval-menu'); await sheet(); await t.shot(page, 'intervals'); const y = await page.locator('.menu-sheet .menu-item:has(.menu-label:text-is("1h"))').first().boundingBox(); t.ok(y.y + y.height < PHONE.height, 'it lies outside of the screen'); await u.tap('.menu-sheet .menu-item:has(.menu-label:text-is("1h"))'); }, shows, ['US:NVDA', '1h']);
  await habit('Back closes the sheet', 2, async () => { await u.tap('.interval-menu'); await sheet(); await u.back(); }, bare);
  t.equal(page.url(), url, 'the page');

  await habit('or a pull', 2, async () => { await u.tap('.interval-menu'); await sheet(); const b = await page.locator('.menu-sheet-title').boundingBox(); await u.swipe({ x: 190, y: b.y + 15 }, { x: 190, y: b.y + 200 }); }, bare);

  // --- The chart with a finger ------------------------------------------------------------------
  const range = () => { const r = window.__chartwick.chart().lwc.timeScale().getVisibleLogicalRange(); return [r.from, r.to]; };
  const [, to] = await page.evaluate(range);
  await habit('a swipe moves the chart', 1, () => u.swipe({ x: 120, y: 420 }, { x: 280, y: 425 }), (x) => window.__chartwick.chart().lwc.timeScale().getVisibleLogicalRange().to < x - 5, to);
  await page.waitForTimeout(900);
  await habit('and back to the newest bar with the button', 1, () => u.tap('.nav-latest >> visible=true'), () => window.__chartwick.chart().atLatest);
  await habit('a finger that rests opens the menu of the place', 1, () => u.hold({ x: 200, y: 400 }), () => document.querySelector('.menu-sheet [data-item="alert.create"]') !== null);
  await t.shot(page, 'held');
  await habit('from there an alert at this price', 2, async () => { await sheet(); await u.tap('.menu-sheet [data-item="alert.create"]'); await page.waitForSelector('.alert-dialog'); await page.waitForTimeout(300); await t.shot(page, 'alert'); await u.tap('.alert-dialog .btn.primary'); }, bare);

  // --- A line -----------------------------------------------------------------------------------
  await habit('a trend line: tap, drag the cross, tap', 5, async () => { await u.tap('[data-open="drawing"]'); await sheet(); await t.shot(page, 'tools'); await u.tap('.menu-sheet .menu-item:has(.menu-label:text-is("Trend line"))'); await page.waitForSelector('.aimbar:not([hidden])'); await u.tap({ x: 110, y: 500 }); await u.swipe({ x: 200, y: 550 }, { x: 300, y: 450 }); await u.tap({ x: 270, y: 380 }); }, drawings, 1);
  await page.waitForTimeout(300);
  await t.shot(page, 'line');
  await habit('gone with the bin of its bar', 1, () => u.tap('[data-bar="trash"], [data-bar="remove"]'), drawings, 0);
  await habit('and back with undo', 1, () => u.tap('.topbar [data-command="edit.undo"].only-phone'), drawings, 1);

  const from = await page.evaluate(() => window.__chartwick.chart().plugin('drawings').list()[0].points[0].p);
  await habit('it is touched and moved up', 2, async () => { const at = await spot(page, 'drawing', undefined, true); await u.tap(at); await u.swipe(at, { x: at.x, y: at.y - 60 }); }, (p) => window.__chartwick.chart().plugin('drawings').list()[0].points[0].p > p, from);

  // The message about the alert is still there, as no person is that fast; it would lie on the legend of the new pane.
  await page.waitForFunction(() => !document.querySelector('.toast'), null, { timeout: 20_000 });

  // --- An indicator ------------------------------------------------------------------------------
  await habit('an indicator', 3, async () => { await u.tap('.topbar [data-command="indicator.add"]'); await page.waitForSelector('.ind-row'); await u.type('rsi'); await page.waitForFunction(() => document.querySelector('.ind-row')?.dataset.id === 'lib:rsi'); await page.waitForTimeout(300); await u.tap('.ind-row[data-id="lib:rsi"] .ind-row-text'); }, () => !document.querySelector('.dialog') && window.__chartwick.chart().snapshot().indicators.length === 1);
  await drawn(page);
  await t.shot(page, 'indicator');

  await habit('its settings: the name, the gear', 2, async () => { await u.tap('.legend-row:has-text("RSI") .legend-title'); await u.tap('.legend-row:has-text("RSI") [data-action="settings"]'); }, () => document.querySelector('.ind-settings') !== null);
  await page.waitForTimeout(300);
  await t.shot(page, 'settings');
  await habit('and away with a pull', 1, async () => { const b = await page.locator('.dialog-head').boundingBox(); await u.swipe({ x: 150, y: b.y + 20 }, { x: 150, y: b.y + 220 }); }, bare);

  // --- Back ---------------------------------------------------------------------------------------
  for (const [what, open] of [
    ['a dialog', () => u.tap('.symbol-btn')],
    ['the alerts', () => u.tap(button('alerts'))],
    ['the figures of the symbol', () => u.tap(button('details'))],
    ['the page of the markets', async () => { await u.tap('[data-command="app.menu"]'); await sheet(); await u.tap('.menu-sheet .menu-item:has(.menu-label:text-is("Markets"))'); }],
  ]) {
    await t.step(`Back closes ${what}`, async () => {
      await open();
      await page.waitForFunction(() => document.querySelector('.dialog, .mk-page') || window.__chartwick.panels.current('right') !== null);
      await page.waitForTimeout(500);
      await u.back();
      await page.waitForFunction(bare);
      t.equal(page.url(), url, 'the page');
    });
  }
  await t.step('Back ends the choice of a start, and the replay', async () => {
    const off = () => !document.querySelector('.replay-bar') && !window.__chartwick.chart().replay;
    await page.evaluate(() => window.__chartwick.commands.run('replay.toggle'));
    await page.waitForSelector('.replay-bar');
    await page.waitForTimeout(300);
    await u.back();
    await page.waitForFunction(off);
    await page.evaluate(() => window.__chartwick.commands.run('replay.toggle'));
    await page.waitForSelector('.replay-bar');
    await u.tap({ x: 150, y: 350 });
    await page.waitForFunction(() => Boolean(window.__chartwick.chart().replay));
    await page.waitForTimeout(300);
    await u.back();
    await page.waitForFunction(off);
    t.equal(page.url(), url, 'the page');
  });
  await t.step('with nothing open Back leaves the page, as everywhere', async () => {
    await page.waitForTimeout(300);
    const state = await page.evaluate(() => history.state);
    t.ok(!state?.back, `an entry is left: ${JSON.stringify(state)}`);
  });

  await t.step('every button of the bars is large enough for a thumb', async () => {
    const small = await page.evaluate(() => [...document.querySelectorAll('.topbar button, .bottom-nav button, [data-panel-button]')].filter((e) => e.offsetWidth > 0).map((e) => ({ name: e.getAttribute('aria-label') ?? e.textContent, r: e.getBoundingClientRect() })).filter(({ r }) => r.width < 34 || r.height < 40).map(({ name, r }) => `${name} ${Math.round(r.width)}×${Math.round(r.height)}`));
    t.equal(small, [], 'too small');
  });
  save();
}

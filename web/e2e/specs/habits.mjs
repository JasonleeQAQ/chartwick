import { hands, habits } from '../hands.mjs';
import { ready } from '../lib.mjs';
import { drawn } from '../menus.mjs';

/**
 * What a person who knows such programs does without thinking, on a desktop: the watchlist, typing, moving about and
 * drawing. The numbers are the steps that each may take.
 */
export default async function (t) {
  const page = await t.open();
  const u = hands(page);
  const { habit, save } = habits(t, page, u);
  const shows = ([symbol, tf]) => { const c = window.__chartwick.chart(); return c.symbol === symbol && (!tf || c.tf === tf) && c.data.length > 0 && !document.querySelector('.cell-notice.loading:not([hidden])'); };
  const drawings = () => page.evaluate(() => window.__chartwick.chart().plugin('drawings').list().map((d) => ({ tool: d.tool, p: d.points.map((x) => x.p), color: d.style?.color, width: d.style?.width })));
  const listed = () => page.evaluate(() => { const s = window.__chartwick.store.get(); return s.watchlists.find((w) => w.id === s.activeWatchlist).sections.flatMap((x) => x.symbols.map((y) => y.symbol ?? y)); });
  const focus = () => page.evaluate(() => document.activeElement?.className ?? '');
  const row = (s) => `.wl-row[data-symbol="${s}"]`;
  const count = (n) => window.__chartwick.chart().plugin('drawings').list().length === n;
  const A = { x: 480, y: 540 };
  const B = { x: 780, y: 400 };
  const mid = { x: 630, y: 470 };

  await t.step('the page opens with the chart of the last time and nothing in the way', async () => {
    t.equal(await page.locator('.dialog, .menu-pop, .toast').count(), 0, 'something is open');
    t.equal(await page.evaluate(() => window.__chartwick.chart().symbol), 'TVC:SPX', 'the chart');
  });

  // --- Typing ---------------------------------------------------------------------------
  await habit('type a symbol and Enter', 2, async () => { await u.type('nvda'); await u.key('Enter'); }, shows, ['US:NVDA']);
  await habit('type an interval and Enter', 2, async () => { await u.type('60'); await u.key('Enter'); }, shows, ['US:NVDA', '1h']);
  await habit('"1d" and Enter', 2, async () => { await u.type('1d'); await u.key('Enter'); }, shows, ['US:NVDA', '1D']);
  await t.step('what is no symbol leaves the chart and says so', async () => {
    const was = await page.evaluate(() => window.__chartwick.chart().symbol);
    await u.type('zzzzqq');
    await u.key('Enter');
    await page.waitForFunction(() => { const s = document.querySelector('.search-status'); return s && !s.hidden && s.textContent; });
    t.equal(await page.evaluate(() => window.__chartwick.chart().symbol), was, 'the chart');
    await u.key('Escape');
  });

  // --- The watchlist ----------------------------------------------------------------------
  await habit('a click on a row of the watchlist', 1, () => u.click(row('US:SPY')), shows, ['US:SPY']);
  await habit('the arrow goes on in the list', 1, () => u.key('ArrowDown'), shows, ['US:QQQ']);
  await habit('the space bar too', 1, () => u.key('Space'), shows, ['US:VTI']);
  await habit('a toolbar button in between, then the arrow', 3, async () => { await u.click('.topbar [data-open="types"]'); await page.waitForSelector('.menu-pop'); await u.key('Escape'); await u.key('ArrowUp'); }, shows, ['US:QQQ']);
  await t.step('and the button keeps nothing: no menu, the list has the focus', async () => {
    t.equal(await page.locator('.menu-pop').count(), 0, 'menus');
    t.ok(/wl-/.test(await focus()), `the focus: ${await focus()}`);
  });
  await habit('the space bar while the chart has the focus', 2, async () => { await u.click(mid); await u.key('Space'); }, shows, ['US:VTI']);
  await t.step('there the chart keeps it: the arrows move the chart', async () => t.ok(/chart-root/.test(await focus()), `the focus: ${await focus()}`));
  await habit('Shift and the space bar go back', 1, () => u.key('Shift+Space'), shows, ['US:QQQ']);
  await habit('another interval on the way through the list, and on', 3, async () => { await u.type('15'); await u.key('Enter'); await page.waitForFunction(() => window.__chartwick.chart().tf === '15m'); await u.key('Space'); }, shows, ['US:VTI', '15m']);
  await u.type('1d');
  await u.key('Enter');
  await page.waitForFunction(shows, ['US:VTI', '1D']);
  await habit('the space bar pressed quickly runs through the list and loads the last one only', 3, async () => { for (let i = 0; i < 3; i++) await u.key('Space'); }, shows, ['US:SLV']);

  const before = await listed();
  await habit('several symbols with the "+" of the list', 6, async () => {
    await u.click('.wl-header [data-command="watchlist.addSymbol"]');
    await page.waitForSelector('.search-dialog');
    await u.type('test');
    await u.key('Enter');
    await page.waitForSelector('.search-dialog .search-row[data-symbol="US:TEST"] [aria-pressed="true"]');
    await u.type('us:abc');
    await u.key('Enter');
    await page.waitForFunction((n) => { const s = window.__chartwick.store.get(); return s.watchlists.find((w) => w.id === s.activeWatchlist).sections.flatMap((x) => x.symbols).length === n; }, before.length + 2);
    await u.key('Escape');
  }, () => !document.querySelector('.dialog'));
  await t.step('the chart did not follow them; undo takes them out one by one', async () => {
    t.equal(await page.evaluate(() => window.__chartwick.chart().symbol), 'US:SLV', 'the chart');
    t.equal((await listed()).filter((s) => !before.includes(s)).sort(), ['US:ABC', 'US:TEST'], 'added');
    await u.key('Control+z');
    t.equal((await listed()).length, before.length + 1, 'after one undo');
    await u.key('Control+z');
    t.equal(await listed(), before, 'after two');
  });

  const rows = () => [...document.querySelectorAll('.wl-row[data-symbol]')].map((e) => e.dataset.symbol).join();
  const own = await page.evaluate(rows);
  const order = (o) => [...document.querySelectorAll('.wl-row[data-symbol]')].map((e) => e.dataset.symbol).join() === o;
  await habit('sorted by the change of the day', 1, () => u.click('.wl-cols >> text="Chg%"'), (o) => [...document.querySelectorAll('.wl-row[data-symbol]')].map((e) => e.dataset.symbol).join() !== o, own);
  await habit('the other way round, and back to the own order', 2, async () => { await u.click('.wl-cols >> text="Chg%"'); await u.click('.wl-cols >> text="Chg%"'); }, order, own);
  await u.click(row('US:SPY'));
  await page.waitForFunction(shows, ['US:SPY']);
  const flags = (n) => Object.values(window.__chartwick.store.get().prefs['watch.flags'] ?? {}).flat().includes('US:SPY') === n;
  await habit('Alt+Enter flags the row', 1, () => u.key('Alt+Enter'), flags, true);
  await habit('Delete takes a row out, the next one gets the keyboard', 1, () => u.key('Delete'), () => !document.querySelector('.wl-row[data-symbol="US:SPY"]') && document.activeElement?.dataset.symbol === 'US:QQQ');
  await habit('Ctrl+Z puts it back in its place', 1, () => u.key('Control+z'), order, own);

  // --- Moving about -------------------------------------------------------------------------
  const range = () => { const r = window.__chartwick.chart().lwc.timeScale().getVisibleLogicalRange(); return [r.from, r.to]; };
  const [from, to] = await page.evaluate(range);
  await habit('the wheel zooms', 1, async () => { await u.move(mid); await u.wheel(-500); }, (w) => { const r = window.__chartwick.chart().lwc.timeScale().getVisibleLogicalRange(); return r.to - r.from < w; }, (to - from) * 0.95);
  await habit('the chart is dragged', 1, () => u.drag(mid, { x: 900, y: 480 }), (x) => window.__chartwick.chart().lwc.timeScale().getVisibleLogicalRange().to < x, to - 10);
  await habit('Alt+R puts it back', 1, () => u.key('Alt+r'), () => window.__chartwick.chart().atLatest);
  const axis = await page.evaluate(() => { const r = window.__chartwick.chart().root.getBoundingClientRect(); return { x: r.right - 25, y: r.top + 300 }; });
  await habit('the price axis is dragged', 1, () => u.drag(axis, { x: axis.x, y: axis.y + 100 }), () => window.__chartwick.chart().lwc.priceScale('right').options().autoScale === false);
  await habit('and set right by a double click', 1, () => u.double(axis), () => window.__chartwick.chart().lwc.priceScale('right').options().autoScale === true);
  await habit('Alt+G and a date typed as it is written', 3, async () => { await u.key('Alt+g'); await page.waitForSelector('.dialog .datetime'); await u.type('2025-03-14'); await u.key('Enter'); }, () => { const r = window.__chartwick.chart().visibleTimeRange(); const at = Date.UTC(2025, 2, 14) / 1000; return r.from < at && r.to > at; });
  await u.key('Alt+r');
  await page.waitForFunction(() => window.__chartwick.chart().atLatest);
  await habit('a range of the status bar', 1, () => u.click('.statusbar button >> text="1Y"'), () => { const r = window.__chartwick.chart().visibleTimeRange(); return Math.abs(r.to - r.from - 365 * 86400) < 40 * 86400; });
  await u.key('Alt+r');

  // --- Drawing ------------------------------------------------------------------------------
  await u.click(row('US:QQQ'));
  await page.waitForFunction(shows, ['US:QQQ']);
  await habit('Alt+T and two clicks: a trend line', 3, async () => { await u.key('Alt+t'); await u.click(A); await u.move(mid); await u.click(B); }, count, 1);
  await t.step('it is chosen, with its bar', async () => {
    await page.waitForSelector('[data-bar="width"]');
    await t.shot(page, 'line');
  });
  const symbols = await listed();
  await habit('Delete takes the line, not the symbol of the list', 1, () => u.key('Delete'), count, 0);
  t.equal(await listed(), symbols, 'the watchlist after Delete');
  await habit('Ctrl+Z brings it back', 1, () => u.key('Control+z'), count, 1);
  await habit('a click chooses it, Ctrl+C and Ctrl+V copy it', 3, async () => { await u.click(mid); await u.key('Control+c'); await u.move({ x: 700, y: 300 }); await u.key('Control+v'); }, count, 2);
  await u.key('Control+z');
  await page.waitForFunction(count, 1);
  await habit('dragged with Ctrl it leaves a copy', 1, async () => { await page.keyboard.down('Control'); await u.drag(mid, { x: mid.x, y: mid.y - 90 }); await page.keyboard.up('Control'); }, count, 2);
  await u.key('Control+z');
  await page.waitForFunction(count, 1);
  const [line] = await drawings();
  await habit('its end is dragged', 2, async () => { await u.click(mid); await u.drag(B, { x: 840, y: 330 }); }, (p) => window.__chartwick.chart().plugin('drawings').list()[0].points[1].p > p, line.p[1]);
  await habit('the arrow moves the chosen line', 1, () => u.key('ArrowUp'), (p) => window.__chartwick.chart().plugin('drawings').list()[0].points[0].p > p, line.p[0]);
  await habit('its width in the bar', 2, async () => { await u.click('[data-bar="width"]'); await page.waitForSelector('.menu-pop .menu-item, .popover'); await u.click('.menu-pop .menu-item >> nth=2'); }, (w) => window.__chartwick.chart().plugin('drawings').list()[0].style.width !== w, line.width);

  await habit('a text: the button, a click, the words, a click elsewhere', 4, async () => { await u.click('[data-draw="text"]'); await u.click({ x: 480, y: 250 }); await page.waitForFunction(() => document.activeElement?.matches('textarea, [contenteditable]')); await u.type('support here'); await u.click({ x: 900, y: 620 }); }, () => window.__chartwick.chart().plugin('drawings').list().some((d) => d.text === 'support here'));
  await u.key('Control+z');
  await page.waitForFunction(count, 1);
  for (const [key, tool] of [['Alt+h', 'hline'], ['Alt+v', 'vline'], ['Alt+j', 'hray'], ['Alt+c', 'cross']]) {
    await u.key('Escape');
    const n = (await drawings()).length;
    await habit(`${key}: at the mouse, at once`, 1, async () => { await u.move({ x: 700, y: 300 }); await u.move({ x: 702, y: 302 }); await u.key(key); }, count, n + 1);
    t.equal((await drawings()).at(-1).tool, tool, 'the tool');
  }
  await t.shot(page, 'levels');
  for (let i = 0; i < 4; i++) await u.key('Control+z');
  await page.waitForFunction(count, 1);
  await habit('Shift and two clicks measure', 2, async () => { await page.keyboard.down('Shift'); await u.click({ x: 420, y: 330 }); await page.keyboard.up('Shift'); await u.move({ x: 500, y: 300 }); await u.click({ x: 620, y: 260 }); }, () => window.__chartwick.chart().plugin('drawings').interact.creator.ruler === 'fixed');
  await t.shot(page, 'measured');
  await habit('and the next click takes it away', 1, () => u.click({ x: 900, y: 620 }), () => window.__chartwick.chart().plugin('drawings').interact.creator.ruler === null);
  await habit('Ctrl+Alt+H hides all drawings', 1, () => u.key('Control+Alt+h'), () => window.__chartwick.commands.get('drawing.hideAll').checked());
  await u.key('Control+Alt+h');
  await drawn(page);
  await ready(page);
  save();
}

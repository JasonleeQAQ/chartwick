import { checks, plain, run, serverHelpers } from '../checks-panels.mjs';
import { PHONE, until } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, copies, longPress } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const HOT = '.dock-right [data-panel="hot"]';
const CAL = '.dock-right [data-panel="calendar"]';
const openPanel = (page, id) => page.evaluate((x) => window.__chartwick.panels.open(x), id);
const rows = (page, top) => page.locator(`${HOT} [data-top="${top}"] .hot-row`).evaluateAll((l) => l.map((x) => x.dataset.symbol));
const symbolNow = (page) => page.evaluate(() => window.__chartwick.chart().symbol);

/** The hot lists and the calendar in the bar at the right, and the hot lists among all lists */
export default async function (t) {
  const page = await t.open();
  await serverHelpers(page);
  await until(page, async () => (await (await fetch('/api/markets/stocks?limit=1')).json()).state === 'ok', undefined, { timeout: 60_000 });

  await t.step('the button in the bar opens the hot lists: three are open, a click shows a stock', async () => {
    await page.click('[data-command="panel.hot"], [data-open="hot"], [aria-label="Hot lists"]');
    await page.waitForSelector(`${HOT} [data-top="gainers"] .hot-row`, { timeout: 20_000 });
    const want = await page.evaluate(async () => (await (await fetch('/api/markets/lists?market=stocks&n=10')).json()).tops.find((x) => x.id === 'gainers').rows.map((r) => r.symbol));
    t.equal(await rows(page, 'gainers'), want, 'the gainers of the server');
    t.equal(await page.locator(`${HOT} .hot-title[aria-expanded="true"]`).count(), 3, 'open ones');
    await t.shot(page, 'hot');
    await page.click(`${HOT} [data-top="gainers"] [data-symbol="${want[2]}"]`);
    await page.waitForFunction((s) => window.__chartwick.chart().symbol === s, want[2]);
    await page.waitForSelector(`${HOT} [data-symbol="${want[2]}"].current`);
  });

  await t.step('a list is folded and another unfolded, the coins have their own; kept for the next time', async () => {
    await page.click(`${HOT} [data-top="gainers"] .hot-title`);
    await page.waitForSelector(`${HOT} [data-top="gainers"] .hot-row`, { state: 'detached' });
    await page.click(`${HOT} [data-top="oversold"] .hot-title`);
    await page.waitForSelector(`${HOT} [data-top="oversold"] .hot-title[aria-expanded="true"]`);
    await page.click(`${HOT} [data-market="coins"]`);
    await page.waitForSelector(`${HOT} [data-top="active"] .hot-row[data-symbol*="BTC"]`, { timeout: 20_000 });
    t.ok(!(await rows(page, 'active')).some((s) => s.startsWith('US:')), 'coins');
    await t.shot(page, 'hot-coins');
    await page.click(`${HOT} [data-market="stocks"]`);
    await page.click(`${HOT} [data-top="gainers"] .hot-title`);
    await page.waitForSelector(`${HOT} [data-top="gainers"] .hot-row`);
    t.equal(await page.evaluate(() => window.__chartwick.store.get().prefs['panel.hot']), { market: 'stocks', open: ['losers', 'active', 'oversold', 'gainers'] }, 'kept');
  });

  await t.step('the same list in the watchlist', async () => {
    await page.click(`${HOT} [data-top="losers"] .hot-head .icon-btn`);
    await page.waitForFunction(() => document.querySelector('.wl-name-text')?.textContent === 'Top losers');
    await page.waitForSelector('.wl-row');
    await run(page, 'watchlist.switch', { id: 'l1' });
    await openPanel(page, 'hot');
  });

  await t.step('Shift+W: the hot lists are among all lists, found by name and opened', async () => {
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('Shift+W');
    await page.waitForSelector('.wl-dialog');
    t.ok(await page.locator('.wl-list[data-list^="hot:"]').count() > 15, 'all of them');
    await page.fill('.wl-dialog .search-input', 'top gainers');
    await page.waitForFunction(() => [...document.querySelectorAll('.wl-list')].every((x) => x.dataset.list.endsWith(':gainers')));
    await t.shot(page, 'dialog');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.wl-dialog', { state: 'detached' });
    await openPanel(page, 'watchlist');
    await page.waitForFunction(() => document.querySelector('.wl-name-text')?.textContent === 'Top gainers');
    await run(page, 'watchlist.switch', { id: 'l1' });
    await openPanel(page, 'hot');
  });

  await t.step('the calendar in the bar, and the whole one from there', async () => {
    await openPanel(page, 'calendar');
    await page.waitForSelector(`${CAL} .wd-event`, { timeout: 20_000 });
    await t.shot(page, 'calendar');
    await page.click(`${CAL} [data-command="calendar.open"]`);
    await page.waitForSelector('.mk-page .cal-row');
    t.equal(await page.locator(`${CAL} .wd-event`).count() > 0, true, 'both are there at once');
    await run(page, 'markets.start');
    await page.waitForSelector('.mk-page .wd-event');
    await run(page, 'markets.close');
  });

  const seen = { clicked: [], disabled: [], failures: [] };
  const right = (panel, selector) => async () => {
    if (await page.locator('.mk-page').count()) await run(page, 'markets.close');
    await openPanel(page, panel);
    await page.locator(selector).first().click({ button: 'right', position: { x: 40, y: 10 } });
    await page.waitForSelector('.menu-pop');
  };
  const calendarView = () => window.__chartwick.store.get().prefs['calendar.view'] ?? null;
  const reset = async (p) => { await run(p, 'calendar.reset'); await p.waitForSelector(`${CAL} .wd-event`); };
  let figures = 0;
  const own = {
    ...checks,
    'calendar.details': { after: async (p) => { await p.waitForSelector('.cal-row.found'); await run(p, 'markets.close'); } },
    'calendar.remind': { after: (p) => p.evaluate(async () => {
      for (const a of (await (await fetch('/api/alerts')).json()).alerts.filter((x) => x.conditions[0].left.type === 'time')) await fetch(`/api/alerts/${a.id}`, { method: 'DELETE' });
    }) },
    'calendar.copy': copies((text) => text.includes(' · ')),
    'calendar.only': plain(calendarView, { after: reset }),
    'calendar.level': plain(calendarView, { radio: true, after: reset }),
    'calendar.reset': plain(calendarView, { before: async (p) => { await run(p, 'calendar.only', { country: 'US' }); }, after: reset }),
    'calendar.copyAll': copies((text) => text.split('\n').length > 1 && text.split('\n').length === figures + 1),
    'calendar.export': { click: async (p, open, item) => { await Promise.all([p.waitForEvent('download'), clickItem(p, open, item)]); } },
  };
  await t.step('every entry: a row of the hot lists', async () => {
    await right('hot', `${HOT} [data-top="losers"] .hot-row`)();
    await t.shot(page, 'menu-row');
    await closeMenus(page);
    await clickEvery(t, page, 'hot.row', right('hot', `${HOT} [data-top="losers"] .hot-row`), own, seen);
  });
  await t.step('the head of a list has the menu of the list', async () => {
    await right('hot', `${HOT} [data-top="losers"] .hot-head`)();
    await page.click('.menu-item >> nth=0');
    await page.waitForFunction(() => document.querySelector('.wl-name-text')?.textContent === 'Top losers');
    await run(page, 'watchlist.switch', { id: 'l1' });
  });
  await t.step('every entry: a figure of the calendar and its list', async () => {
    await clickEvery(t, page, 'calendar.event, panel', right('calendar', `${CAL} .wd-event:not(.past)`), own, seen, (x) => x.id !== 'chart.events.economic');
    await openPanel(page, 'calendar');
    figures = await page.locator(`${CAL} .wd-event`).count();
    await clickEvery(t, page, 'calendar.list, panel', right('calendar', `${CAL} .wd-day`), own, seen);
  });
  await page.context().close();

  await t.step('on a phone, in Chinese, light: from the menu, by long press', async () => {
    const zh = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await openPanel(zh, 'hot');
    await zh.waitForSelector(`${HOT} .hot-row`, { timeout: 20_000 });
    await t.shot(zh, 'phone-hot');
    const b = await zh.locator(`${HOT} .hot-row`).first().boundingBox();
    await longPress(zh, { x: b.x + 60, y: b.y + b.height / 2 });
    await t.shot(zh, 'phone-menu');
    await closeMenus(zh);
    const want = await zh.locator(`${HOT} .hot-row`).nth(1).getAttribute('data-symbol');
    await zh.locator(`${HOT} .hot-row`).nth(1).tap();
    await zh.waitForFunction((s) => window.__chartwick.chart().symbol === s, want);
    t.equal(await symbolNow(zh), want, 'the chart');
    await openPanel(zh, 'calendar');
    await zh.waitForSelector(`${CAL} .wd-event`, { timeout: 20_000 });
    await t.shot(zh, 'phone-calendar');
  });
  console.log(`    ${seen.clicked.length} entries clicked`);
  t.equal(seen.failures, [], 'entries that failed');
}

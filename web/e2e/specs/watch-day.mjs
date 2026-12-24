import { PHONE, ready, until } from '../lib.mjs';
import { closeMenus, drawn } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const run = (page, id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
const symbols = (page) => page.evaluate(() => window.__chartwick.workspace.all().map((c) => c.symbol));
const allReady = (page, n) => until(page, (want) => { const w = window.__chartwick?.workspace; return w && w.count === want && w.all().length === want && w.all().every((c) => c.data.length > 0); }, n, { timeout: 30_000 });
const rows = (page) => page.locator('.search-row[data-symbol]').evaluateAll((l) => l.map((e) => e.dataset.symbol));
/** The open menu needs no scrolling. */
const fits = (page) => page.evaluate(() => {
  const el = document.querySelector('.menu-pop, .menu-sheet');
  const list = el.querySelector('.menu') ?? el;
  const r = el.getBoundingClientRect();
  return { over: list.scrollHeight - list.clientHeight + el.scrollHeight - el.clientHeight, out: Math.max(0, -r.top, r.bottom - innerHeight), height: Math.round(r.height) };
});

/** A day with the watchlist and the search: own symbols without waiting, numbers that stay readable, menus that fit, charts that come back. */
export default async function (t) {
  const page = await t.open();
  await ready(page);

  await t.step('search: symbols of the lists are there before the answer', async () => {
    let answer = () => undefined;
    const held = new Promise((done) => (answer = done));
    const late = async (r) => { await held; await r.continue().catch(() => undefined); };
    await page.route('**/api/search?*', late);
    await page.mouse.move(600, 400);
    await run(page, 'symbol.search');
    await page.waitForSelector('.search-input');
    const question = page.waitForRequest('**/api/search?*');
    await page.fill('.search-input', 'nvd');
    await until(page, () => document.querySelector('.search-row')?.dataset.symbol === 'US:NVDA');
    await until(page, () => document.querySelector('.search-row .search-name')?.textContent.includes('NVIDIA'));
    await t.shot(page, 'search-before');
    const first = await page.locator('.search-row').first().elementHandle();
    await question;
    const came = page.waitForResponse('**/api/search?*');
    answer();
    await came;
    await drawn(page);
    await page.unroute('**/api/search?*', late);
    t.ok(await first.evaluate((e) => e.isConnected && e === document.querySelector('.search-row')), 'the row stays the same one');
    await t.shot(page, 'search-after');
    await page.keyboard.press('Escape');
  });

  await t.step('search: Enter goes at once for the very code of an own symbol, and waits for others', async () => {
    let open = () => undefined;
    const held = new Promise((done) => (open = done));
    const late = async (r) => { await held; await r.continue().catch(() => undefined); };
    await page.route('**/api/search?*', late);
    const before = await symbols(page);
    await run(page, 'symbol.search');
    await page.fill('.search-input', 'ADB');
    await until(page, () => document.querySelector('.search-row')?.dataset.symbol === 'US:ADBE');
    await page.keyboard.press('Enter');
    await drawn(page);
    t.equal(await symbols(page), before, 'a beginning alone is a guess');
    t.equal(await page.locator('.search-dialog').count(), 1, 'the window waits');
    await page.fill('.search-input', 'adbe');
    await until(page, () => document.querySelector('.search-row')?.dataset.symbol === 'US:ADBE');
    await page.keyboard.press('Enter');
    await until(page, () => window.__chartwick.chart().symbol === 'US:ADBE' && !document.querySelector('.search-dialog'));
    open();
    await page.unroute('**/api/search?*', late);
    await ready(page);
  });

  await t.step('the button that removes a row covers no number', async () => {
    const row = page.locator('.wl-row').nth(1);
    await row.hover();
    const box = await row.evaluate((e) => {
      const b = e.querySelector('.wl-acts').getBoundingClientRect();
      const range = document.createRange();
      const right = [...e.querySelectorAll('.wl-price, .wl-chg')].map((x) => { range.selectNodeContents(x); return range.getBoundingClientRect().right; });
      return { left: b.left, width: b.width, right: Math.max(...right) };
    });
    t.ok(box.width > 8 && box.left >= box.right, `the button at ${box.left} lies over a number that ends at ${box.right}`);
    await t.shot(page, 'row-hover', { x: 1000, y: 0, width: 440, height: 500 });
    const inList = () => page.evaluate(() => window.__chartwick.store.get().watchlists[0].sections.reduce((k, x) => k + x.symbols.length, 0));
    const n = await inList();
    await row.locator('[data-act="remove"]').click();
    t.equal(await inList(), n - 1, 'symbols after a click on it');
    await page.keyboard.press('Control+z');
    await until(page, (want) => window.__chartwick.store.get().watchlists[0].sections.reduce((k, x) => k + x.symbols.length, 0) === want, n);
  });

  await t.step('groups made by the sorting offer nothing to rename', async () => {
    await run(page, 'watchlist.group', { group: 'kind' });
    await page.waitForSelector('.wl-sec-header.by-kind');
    await page.locator('.wl-sec-header.by-kind').first().hover();
    t.equal(await page.locator('.wl-sec-header.by-kind .wl-acts').first().evaluate((e) => getComputedStyle(e).visibility), 'hidden', 'its buttons');
    await run(page, 'watchlist.group', { group: 'section' });
  });

  await t.step('the menus of the list fit into a window 800 px high, with many lists too', async () => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(() => window.__chartwick.store.update((s) => {
      for (let i = 0; i < 14; i++) s.watchlists.push({ id: `m${i}`, name: `List ${i + 1}`, sections: [{ name: '', symbols: [] }] });
      s.prefs['watch.favorites'] = ['m1', 'm2', 'm3'];
    }));
    await run(page, 'watchlist.flag', { symbols: ['US:AAPL'], colour: 'red' });
    await run(page, 'watchlist.flag', { symbols: ['US:NVDA'], colour: 'blue' });
    await page.click('.wl-name');
    await page.waitForSelector('.menu-pop');
    await t.shot(page, 'menu-lists');
    const lists = await fits(page);
    t.ok(lists.over <= 0 && lists.out === 0, `menu of the lists: ${JSON.stringify(lists)}`);
    const ids = await page.locator('.menu-pop .menu-item').evaluateAll((l) => l.map((e) => e.dataset.item));
    t.ok(!ids.includes('markets.list') && !ids.includes('details.below') && ids.includes('watchlist.openDialog'), `entries: ${ids.join(' ')}`);
    await closeMenus(page);
    for (const [name, press] of [['dots', () => page.click('.wl-header [data-command="watchlist.menu"]')], ['column', () => page.locator('.wl-cols > span').nth(1).click({ button: 'right' })], ['row', () => page.locator('.wl-row').nth(1).click({ button: 'right' })], ['section', () => page.locator('.wl-sec-header').first().click({ button: 'right' })]]) {
      await press();
      await page.waitForSelector('.menu-pop');
      await t.shot(page, `menu-${name}`);
      const m = await fits(page);
      t.ok(m.over <= 0 && m.out === 0, `menu ${name}: ${JSON.stringify(m)}`);
      await closeMenus(page);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  await t.step('a closed chart comes back as it was, with the steps before it', async () => {
    await run(page, 'layout.grid', { id: '3l' });
    await allReady(page, 3);
    await page.evaluate(() => { const w = window.__chartwick.workspace; window.before = w.all().map((c) => c.data.last); ['US:AAPL', 'US:MSFT', 'US:NVDA'].forEach((s, i) => { w.setActive(i); w.setSymbol(s); }); w.setActive(1); });
    await until(page, () => window.__chartwick.workspace.all().map((c) => c.symbol).join() === 'US:AAPL,US:MSFT,US:NVDA');
    // Their own bars, not those of the symbol before, which stand until the new ones are asked for.
    await until(page, () => window.__chartwick.workspace.all().every((c) => c.data.last && !window.before.includes(c.data.last)), null, { timeout: 30_000 });
    await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const m = c.plugin('drawings');
      m.add([{ ...m.blank('hline', 'main'), points: [{ t: c.data.last.time, p: c.data.last.close * 0.97 }] }]);
      window.first = c;
    });
    await t.shot(page, 'charts-3');
    await run(page, 'layout.closeCell');
    await allReady(page, 2);
    t.equal(await symbols(page), ['US:AAPL', 'US:NVDA'], 'after closing');
    t.ok(await page.evaluate(() => window.__chartwick.workspace.snapshot().charts.length === 2), 'the layout stores what is seen');
    await t.shot(page, 'charts-closed');
    await run(page, 'edit.undo');
    await allReady(page, 3);
    t.equal(await symbols(page), ['US:AAPL', 'US:MSFT', 'US:NVDA'], 'after the step back');
    t.equal(await page.evaluate(() => [window.__chartwick.workspace.all()[1] === window.first, window.first.plugin('drawings').list().length, window.__chartwick.workspace.arrangement]), [true, 1, '3l'], 'the same chart, its drawing, the arrangement');
    await drawn(page);
    await t.shot(page, 'charts-back');
    await run(page, 'edit.undo');
    t.equal(await page.evaluate(() => window.first.plugin('drawings').list().length), 0, 'the step before it: the drawing');
    await run(page, 'edit.redo');
    await run(page, 'edit.redo');
    await allReady(page, 2);
    await run(page, 'edit.undo');
    await allReady(page, 3);
    // One chart alone and back
    await run(page, 'layout.single');
    await allReady(page, 1);
    await run(page, 'layout.grid', { id: '3l' });
    await allReady(page, 3);
    t.equal(await symbols(page), ['US:AAPL', 'US:MSFT', 'US:NVDA'], 'one chart and the arrangement before it');
    // What a reload shows is the same.
    await page.evaluate(() => window.__chartwick.workspace.flush());
    await page.waitForTimeout(500);
    await page.reload();
    await allReady(page, 3);
    t.equal(await symbols(page), ['US:AAPL', 'US:MSFT', 'US:NVDA'], 'after a reload');
    await until(page, () => window.__chartwick.workspace.all()[1].plugin('drawings')?.list().length === 1);
    // Another symbol in a new chart is that symbol, and not the chart that was closed just before.
    await run(page, 'layout.closeCell');
    await allReady(page, 2);
    await run(page, 'layout.openInNewCell', { symbol: 'US:ADBE' });
    await allReady(page, 3);
    const now = await symbols(page);
    t.ok(now.includes('US:ADBE') && new Set(now).size === 3, `a new chart after closing one: ${now}`);
    t.equal(await page.evaluate(() => window.__chartwick.workspace.snapshot().charts.length), 3, 'none is stored unseen');
  });

  await t.step('values of a chosen study stay in one place in a small chart', async () => {
    await run(page, 'layout.grid', { id: '8' });
    await allReady(page, 8);
    await run(page, 'indicator.add', { id: 'lib:macd', name: 'MACD' });
    await until(page, () => window.__chartwick.chart().plugin('indicators').list().every((i) => window.__chartwick.chart().plugin('indicators').result(i.key)));
    const row = page.locator('.cell.active .legend-row:not(.legend-main)').first();
    await row.waitFor();
    await drawn(page);
    await page.mouse.move(700, 880);
    const height = () => row.locator('.legend-values').evaluate((e) => e.getBoundingClientRect().height);
    const plain = await height();
    t.ok(plain < 26, `three values in one line, not ${plain} px high`);
    await row.hover();
    await drawn(page);
    t.equal(await height(), plain, 'under the pointer');
    await t.shot(page, 'small-hover');
    await row.locator('.legend-title').click();
    await drawn(page);
    t.equal(await height(), plain, 'chosen');
    await t.shot(page, 'small-chosen');
    t.ok(await page.evaluate(() => {
      const cell = document.querySelector('.cell.active');
      const [a, b] = ['.nav-buttons', '.legend-row.selected'].map((s) => cell.querySelector(s).getBoundingClientRect());
      return a.bottom <= b.top || b.bottom <= a.top;
    }), 'the buttons to zoom lie over the study');
    await run(page, 'layout.grid', { id: '1' });
    await allReady(page, 1);
  });

  await t.step('phone: the page of the list lies over the panel, and its menu fits', async () => {
    const p = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN' });
    await ready(p);
    await run(p, 'panel.watchlist').catch(() => undefined);
    await p.evaluate(() => window.__chartwick.panels?.open?.('watchlist'));
    await p.waitForSelector('.wl-header [data-command="watchlist.menu"]');
    await p.locator('.wl-header [data-command="watchlist.menu"]').tap();
    await p.waitForSelector('.menu-sheet');
    await p.waitForTimeout(300);
    await t.shot(p, 'phone-menu');
    const m = await fits(p);
    t.ok(m.over <= 0 && m.out <= 1, `menu: ${JSON.stringify(m)}`);
    await p.locator('.menu-sheet [data-item="markets.list"]').tap();
    await p.waitForSelector('.mk-page, .markets, .wt-name');
    await p.waitForTimeout(400);
    await t.shot(p, 'phone-table');
    t.ok(await p.evaluate(() => { const e = document.querySelector('.wt-name'); const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }), 'something lies over the page');
  });
}

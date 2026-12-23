import { readFileSync } from 'node:fs';
import { checks, plain, run, serverHelpers } from '../checks-panels.mjs';
import { PHONE, until } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, copies, dialog, longPress, readMenu } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const prefs = () => Object.fromEntries(Object.entries(window.__chartwick.store.get().prefs).filter(([k]) => k.startsWith('markets.')));
const pageOpen = () => document.querySelector('.mk-page') !== null;
const calm = (page) => page.waitForFunction(() => document.querySelector('.mk-grid:not(.busy) .mk-row'));
const calmHeat = async (page) => {
  await page.waitForFunction(() => document.querySelector('.heat-canvas') && !document.querySelector('.heat-area.busy') && document.querySelector('.heat-canvas').getAttribute('aria-label'));
  await page.waitForTimeout(80);
};
const calmMovers = (page) => page.waitForSelector('.mv-card .mv-row');
const settle = async (page) => {
  await page.waitForSelector('.mk-grid, .heat-canvas, .mv-scroll');
  if (await page.locator('.mk-grid').count()) await calm(page);
  else if (await page.locator('.heat-canvas').count()) await calmHeat(page);
  else await calmMovers(page);
};
const reset = (page) => page.evaluate(() => window.__chartwick.store.update((s) => { for (const k of Object.keys(s.prefs)) if (k.startsWith('markets.')) delete s.prefs[k]; }));
const api = (page, path) => page.evaluate(async (p) => (await fetch(`/api/markets/${p}`)).json(), path);
const filled = (page, path) => until(page, async (p) => { const r = await (await fetch(`/api/markets/${p}`)).json(); return r.state === 'ok' && r.count > 0; }, path, { timeout: 60_000 });
const viewNow = () => ({ market: document.querySelector('.mk-market.active')?.dataset.market, tab: document.querySelector('.mk-top .tab.active')?.dataset.tab });

/** ETFs, coins, their heatmaps, and the movers of all three */
export default async function (t) {
  const page = await t.open();
  await serverHelpers(page);
  const seen = { clicked: [], disabled: [], failures: [] };
  // An entry that leads elsewhere: back to where the menu was.
  let home = { market: 'stocks', tab: 'movers' };
  const goHome = async (p) => {
    await reset(p);
    await run(p, 'markets.view', home);
    await settle(p);
  };
  const back = { after: goHome };
  const opensChart = (read, after = () => undefined) =>
    plain(read, {
      after: async (p, _item, _before, tt) => {
        tt.ok(!(await p.evaluate(pageOpen)), 'the page is closed');
        await after(p);
        await p.evaluate(() => window.__chartwick.workspace.setSymbol('TVC:SPX'));
        await goHome(p);
      },
    });
  const downloads = (name, look) => ({
    click: async (p, open, item, tt) => {
      const [file] = await Promise.all([p.waitForEvent('download'), clickItem(p, open, item)]);
      tt.ok(name.test(file.suggestedFilename()), `the file is called ${file.suggestedFilename()}`);
      await file.saveAs(`${tt.out}/${file.suggestedFilename()}`);
      look(readFileSync(`${tt.out}/${file.suggestedFilename()}`), tt);
    },
  });
  const moved = plain(() => [window.__chartwick.store.get().prefs, document.querySelector('.mk-top .tab.active')?.dataset.tab], back);
  const own = {
    ...checks,
    'markets.chart': opensChart(() => window.__chartwick.workspace.places().map((c) => c.symbol)),
    'markets.newCell': opensChart(() => window.__chartwick.workspace.count, (p) => run(p, 'layout.single')),
    'markets.compare': opensChart(() => window.__chartwick.chart().plugin('compare').list().map((c) => c.symbol), (p) => run(p, 'compare.removeAll')),
    'alert.create': dialog('.alert-dialog'),
    'symbol.info': dialog(''),
    'note.edit': dialog(''),
    'symbol.copy': copies((text) => /^[A-Z:.-]+$/.test(text)),
    'markets.copyRow': copies((text) => text.split('\t').length > 5),
    'markets.copyList': copies((text) => [6, 10].includes(text.split('\n').length)),
    'markets.copyGroup': copies((text) => text.split('\t').length === 6),
    'markets.showAll': moved,
    'markets.toScreener': moved,
    'markets.toHeatmap': moved,
    'markets.asHeatmap': moved,
    'markets.bar': plain(() => document.querySelector('.mk-bar').hidden, { after: (p) => run(p, 'markets.bar') }),
    'markets.sector': plain(prefs, back),
    'markets.sort': plain(prefs, back),
    'markets.column': plain(prefs, back),
    'markets.columnMove': plain(prefs, back),
    'markets.columnSet': plain(prefs, { ...back, radio: true }),
    'markets.heat': plain(prefs, back),
    'markets.condition': { after: async (p) => { await p.waitForSelector('.mk-cond'); await p.keyboard.press('Escape'); await p.waitForSelector('.mk-cond', { state: 'detached' }); } },
    'markets.export': downloads(/^(crypto|etfs)-.*\.csv$/, (file, tt) => {
      const lines = file.toString('utf8').trim().split('\r\n');
      tt.ok(lines.length > 400 && !lines.some((l) => l.includes('undefined')), `${lines.length} lines, the first ${lines[1]}`);
    }),
    'markets.heatSave': downloads(/^heatmap-.*\.png$/, (file, tt) => tt.ok(file.length > 5_000, 'a picture')),
    'markets.heatCopy': { after: (p) => p.waitForSelector('.toast:has-text("Picture copied")') },
  };
  const every = (name, p, open, only = undefined) => t.step(`every entry: ${name}`, () => clickEvery(t, p, name, open, own, seen, only));
  const right = (selector, position) => async () => {
    await page.locator(selector).first().click({ button: 'right', position });
    await page.waitForSelector('.menu-pop');
  };
  const empties = () => page.evaluate(() => {
    const by = {};
    document.querySelectorAll('.mk-row .mk-cell').forEach((c) => { (by[c.dataset.col ?? 'symbol'] ??= []).push(c.textContent); });
    return Object.keys(by).filter((k) => by[k].every((x) => x === '—' || x === ''));
  });

  await t.step('movers of the stocks', async () => {
    await run(page, 'markets.movers');
    await filled(page, 'stocks?limit=1');
    // Two of the lists need the daily bars of all stocks.
    await until(page, async () => { const r = await (await fetch('/api/markets/stocks?limit=1&cols=rsi')).json(); return r.technical.stocks > 1000 && !r.technical.left; }, undefined, { timeout: 240_000 });
    await page.click('.mk-top [data-tip="Load again"]');
    await calmMovers(page);
    const want = await api(page, 'lists?market=stocks&n=10');
    await page.waitForFunction((n) => document.querySelectorAll('.mv-card').length === n, want.tops.filter((x) => x.rows.length > 0).length);
    const shown = await page.locator('[data-list="gainers"] .mv-row').evaluateAll((els) => els.map((e) => e.dataset.symbol));
    t.equal(shown, want.tops[0].rows.map((r) => r.symbol), 'the gainers of the server');
    t.ok(want.tops[0].rows.every((r, i, all) => i === 0 || r.pct <= all[i - 1].pct), 'in order');
    t.ok((await page.textContent('.mv-breadth')).includes(`${want.breadth.up} up`), 'how many rose');
    t.equal(await page.locator('[data-group]').count(), want.groups.length, 'all sectors');
    await page.waitForTimeout(200);
    await t.shot(page, 'movers');
    await page.evaluate(() => { const el = document.querySelector('.mv-scroll'); el.scrollTop = el.scrollHeight; });
    await page.click('.mv-th [data-col="pct"] .mk-sort');
    const by = await page.locator('[data-group]').evaluateAll((els) => els.map((e) => e.dataset.group));
    t.equal(by, [...want.groups].sort((a, b) => b.pct - a.pct).map((g) => g.id), 'sectors by their change');
    await t.shot(page, 'sectors');
    await page.evaluate(() => { document.querySelector('.mv-scroll').scrollTop = 0; });
  });

  await t.step('the breadth by index and sector, and its course', async () => {
    await until(page, async () => (await (await fetch('/api/markets/breadth')).json()).course !== undefined, undefined, { timeout: 60_000 });
    await page.click('.mk-top [data-tip="Load again"]');
    await page.waitForSelector('.br .br-chart');
    const want = await api(page, 'breadth?group=500');
    t.equal(await page.locator('[data-breadth]').evaluateAll((els) => els.map((e) => e.dataset.breadth)), want.groups.map((g) => g.id), 'all groups');
    t.ok(want.groups.length === 16 && want.course.days.length >= 252, `${want.groups.length} groups, ${want.course.days.length} days`);
    await page.click('[data-breadth="500"]');
    await page.waitForFunction(() => document.querySelector('.br-chart')?.getAttribute('aria-label').endsWith('S&P 500'));
    const row = await page.locator('[data-breadth="500"]').textContent();
    const of = want.groups.find((g) => g.id === '500');
    t.ok(row.includes(`${of.above50.toFixed(1)}%`) && row.endsWith(String(of.count)), row);
    t.equal(await page.locator('.br-line').count(), 3, 'a line for each average');
    t.ok((await page.textContent('.br-told')).includes(want.course.days.at(-1)), 'the last day is told');
    const box = await page.locator('.br-chart').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + 60);
    await page.waitForFunction((last) => !document.querySelector('.br-told').textContent.includes(last), want.course.days.at(-1));
    await page.locator('.br').scrollIntoViewIfNeeded();
    await t.shot(page, 'breadth');
    await page.click('.br [data-mode="moves"]');
    await page.waitForSelector('.br-chart .br-up');
    await t.shot(page, 'breadth-moves');
    await reset(page);
    await page.evaluate(() => { document.querySelector('.mv-scroll').scrollTop = 0; });
    await run(page, 'markets.movers');
    await calmMovers(page);
  });

  await t.step('a size leaves the small ones out, also in the screener', async () => {
    await page.click('[data-pill="floor"]');
    await page.click('.menu-item:has-text("≥ 50B")');
    const want = await api(page, 'lists?market=stocks&n=10&f=cap:50000000000:');
    await page.waitForFunction((s) => document.querySelector('[data-list="gainers"] .mv-row')?.dataset.symbol === s, want.tops[0].rows[0].symbol);
    await page.click('[data-list="losers"] .mv-title');
    await calm(page);
    t.equal(await page.evaluate(viewNow), { market: 'stocks', tab: 'screener' }, 'the screener');
    t.equal(await page.locator('[data-cond]').evaluateAll((els) => els.map((e) => e.dataset.cond)), ['pct', 'cap'], 'with both conditions');
    t.equal(await page.locator('.mk-row[aria-rowindex="2"]').getAttribute('data-symbol'), want.tops[1].rows[0].symbol, 'the same at the top');
    await reset(page);
    await run(page, 'markets.view', { tab: 'movers' });
    await calmMovers(page);
  });

  await t.step('movers of one exchange, industries, and what of them the screener shows', async () => {
    await page.click('[data-pill="venue"]');
    await page.click('.menu-item:has(.menu-label:text-is("NYSE"))');
    const want = await api(page, 'lists?market=stocks&n=10&venue=NYSE&by=industry');
    await page.waitForFunction((s) => document.querySelector('[data-list="gainers"] .mv-row')?.dataset.symbol === s, want.tops[0].rows[0].symbol);
    t.ok(want.tops.some((x) => x.id === 'overbought' && x.rows.length > 0), 'overbought ones');
    t.ok(await page.locator('[data-list="overbought"] .mv-row').count() > 0, 'are shown');
    await page.click('.mv-groups [data-by="industry"]');
    await page.waitForFunction((n) => document.querySelectorAll('[data-group]').length === n, want.groups.length);
    await page.locator('.mv-groups-head').scrollIntoViewIfNeeded();
    await t.shot(page, 'industries');
    const one = want.groups.find((g) => g.id.includes(',')) ?? want.groups[1];
    await page.click(`[data-group="${one.id}"]`);
    await calm(page);
    await page.waitForFunction((n) => document.querySelector('.mk-count').textContent.startsWith(`${n} `), one.count);
    t.equal(await page.locator('[data-cond]').evaluateAll((els) => els.map((e) => e.dataset.cond)), ['venue', 'industry'], 'both conditions');
    await t.shot(page, 'industry-screener');
    await page.click('[data-cond="industry"] .mk-pill-main');
    await page.waitForSelector('.menu-item:has-text("Copper")');
    await t.shot(page, 'menu-industries');
    await closeMenus(page);
    await page.click('[data-cond="industry"] .mk-pill-x');
    await page.waitForSelector('[data-cond="industry"]', { state: 'detached' });
    await run(page, 'markets.view', { tab: 'movers' });
    await calmMovers(page);
  });
  home = { market: 'stocks', tab: 'movers' };
  await every('markets.group, an industry', page, right('[data-group]'));
  await reset(page);
  await calmMovers(page);

  await t.step('a click shows a stock beside the page, a double click opens it; a sector opens in the screener', async () => {
    const row = page.locator('[data-list="gainers"] .mv-row').nth(2);
    const symbol = await row.getAttribute('data-symbol');
    await row.click();
    await page.waitForFunction((s) => window.__chartwick.chart().symbol === s, symbol);
    t.ok(await page.evaluate(pageOpen), 'the page stays');
    await page.waitForSelector('[data-list="gainers"] .mv-row.current');
    await row.dblclick();
    await page.waitForFunction(() => !document.querySelector('.mk-page'));
    await run(page, 'markets.open');
    await calmMovers(page);
    await page.click('[data-group="energy"]');
    await calm(page);
    t.ok((await page.locator('.mk-row .mk-cell[data-col="sector"]').allTextContents()).every((x) => x === 'Energy'), 'only energy');
    await goHome(page);
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('TVC:SPX'));
  });
  await t.step('pictures of the menus', async () => {
    await right('[data-list="active"] .mv-head')();
    await t.shot(page, 'menu-list');
    await closeMenus(page);
    await right('[data-group="tech"]', { x: 40, y: 10 })();
    await t.shot(page, 'menu-group');
    await closeMenus(page);
  });
  await every('markets.list', page, right('[data-list="active"] .mv-head'));
  await every('markets.group', page, right('[data-group="tech"]', { x: 40, y: 10 }));
  await every('markets.stock, movers', page, right('[data-list="active"] .mv-row'));

  await t.step('ETFs', async () => {
    await page.click('[data-market="funds"]');
    await run(page, 'markets.funds');
    await page.waitForSelector('.mk-grid');
    await filled(page, 'funds?limit=1');
    await page.click('.mk-top [data-tip="Load again"]');
    await calm(page);
    await page.waitForSelector('.mk-notice', { state: 'hidden' });
    t.equal(await page.evaluate(viewNow), { market: 'funds', tab: 'screener' }, 'the ETF screener');
    t.equal(await empties(), [], 'columns without a value');
    t.ok((await page.textContent('.mk-count')).includes('ETFs'), 'counts ETFs');
    t.equal(await page.locator('[data-pill="index"]').count(), 0, 'no index');
    await page.waitForTimeout(200);
    await t.shot(page, 'funds');
    await page.click('[data-pill="sector"]');
    await page.click('.menu-item:has-text("Bonds")');
    await closeMenus(page);
    await calm(page);
    await page.waitForFunction(() => [...document.querySelectorAll('.mk-row [data-col="sector"]')].every((x) => x.textContent === 'Bonds'));
    await reset(page);
    await run(page, 'markets.heatmap');
    await calmHeat(page);
    await page.waitForTimeout(200);
    await t.shot(page, 'funds-heatmap');
    await run(page, 'markets.movers');
    await calmMovers(page);
    await t.shot(page, 'funds-movers');
  });
  home = { market: 'funds', tab: 'screener' };
  await goHome(page);
  await every('markets.header, ETFs', page, right('.mk-head [data-col="volume"]'));

  await t.step('coins', async () => {
    await page.click('[data-market="coins"]');
    await filled(page, 'coins?limit=1');
    await until(page, async () => (await (await fetch('/api/markets/coins?limit=1')).json()).count === 1000, undefined, { timeout: 60_000 });
    await page.click('.mk-top [data-tip="Load again"]');
    await calm(page);
    t.equal(await empties(), [], 'columns without a value');
    t.equal((await page.locator('.mk-row .mk-code').allTextContents()).slice(0, 3), ['BTC', 'ETH', 'USDT'], 'called by their codes');
    t.ok(await page.locator('.mk-from:has-text("CoinGecko")').isVisible(), 'names its source');
    await page.waitForTimeout(200);
    await t.shot(page, 'coins');
    for (const name of ['Up most in 7 days', 'Down most in 7 days', 'Near the all-time high', 'Largest coins']) {
      await page.click('[data-pill="screens"]');
      await page.click(`.menu-item:has-text("${name}")`);
      await page.waitForTimeout(60);
      await calm(page);
      if (name.startsWith('Near')) await t.shot(page, 'coins-top');
    }
    // A saved screen belongs to its market.
    await page.click('[data-pill="screens"]');
    await page.click('.menu-item:has-text("Save screen as")');
    await page.fill('.dialog input', 'My coins');
    await page.keyboard.press('Enter');
    await until(page, async () => (await fetch('/api/docs/screener?full=1').then((r) => r.text(), () => '')).includes('My coins'));
    await page.click('[data-pill="screens"]');
    await page.waitForSelector('.menu-item:has-text("My coins")');
    await closeMenus(page);
    await page.click('[data-market="stocks"]');
    await calm(page);
    await page.click('[data-pill="screens"]');
    t.equal(await page.locator('.menu-item:has-text("My coins")').count(), 0, 'not among those of the stocks');
    await closeMenus(page);
    await page.click('[data-market="coins"]');
    await calm(page);
    await reset(page);
    await calm(page);
  });
  await t.step('a coin with a chart, and one without', async () => {
    await page.click('.mk-row[data-symbol="BTCUSDT"]');
    await page.waitForFunction(() => window.__chartwick.chart().symbol === 'BTCUSDT');
    await page.dblclick('.mk-row[data-symbol="COIN:tether"]');
    await page.waitForSelector('.toast:has-text("there is no chart")');
    t.ok(await page.evaluate(pageOpen), 'the page stays');
    t.equal(await page.evaluate(() => window.__chartwick.chart().symbol), 'BTCUSDT', 'and so does the chart');
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('TVC:SPX'));
  });
  home = { market: 'coins', tab: 'screener' };
  await goHome(page);
  await every('markets.stock, a coin', page, right('.mk-row[data-symbol="BTCUSDT"]', { x: 40, y: 10 }));
  await every('markets.stock, a coin without a chart', page, right('.mk-row[data-symbol="COIN:tether"]', { x: 40, y: 10 }));
  await every('markets.header, coins', page, right('.mk-head [data-col="pct7d"]'));

  await t.step('the heatmap of the coins', async () => {
    await run(page, 'markets.heatmap');
    await calmHeat(page);
    await t.shot(page, 'coins-heatmap');
    for (const arg of [{ set: 'noBitcoin' }, { set: 'noStable', color: 'pct7d' }, { set: '300', color: 'pct1y', group: 'sector' }, { set: 'defi', color: 'pct', group: 'none' }, { set: 'all', layout: 'equal', color: 'fromTop' }]) {
      await run(page, 'markets.heat', arg);
      await calmHeat(page);
      await t.shot(page, `coins-heat-${Object.values(arg).join('-')}`);
    }
  });
  home = { market: 'coins', tab: 'heatmap' };
  await goHome(page);
  const tile = async () => { const b = await page.locator('.heat-canvas').boundingBox(); await page.mouse.click(b.x + 60, b.y + 80, { button: 'right' }); await page.waitForSelector('.menu-pop'); };
  await every('markets.stock, heatmap of coins', page, tile);
  await run(page, 'markets.movers');
  await calmMovers(page);
  await t.shot(page, 'coins-movers');
  await t.step('new coins', async () => {
    const want = (await api(page, 'lists?market=coins&n=10&f=cap:100000000:')).tops.find((x) => x.id === 'newest');
    t.equal(await page.locator('[data-list="newest"] .mv-row').evaluateAll((els) => els.map((e) => e.dataset.symbol)), want.rows.map((r) => r.symbol), 'as the server has them');
    t.ok(want.rows.length > 0 && want.rows.every((r, i, all) => r.age < 90 && (i === 0 || r.age >= all[i - 1].age)), 'the newest first');
  });

  await t.step('a source that refuses is named, and what was read before stays', async () => {
    const soon = Math.floor(Date.now() / 1000) + 3600;
    await page.route('**/api/markets/lists?*', async (r) => {
      const answer = await r.fetch();
      await r.fulfill({ response: answer, json: { ...(await answer.json()), state: 'unavailable', next: soon } });
    });
    await page.click('.mk-top [data-tip="Load again"]');
    await page.waitForSelector('.mk-notice:has-text("does not answer")');
    t.ok((await page.locator('.mv-row').count()) > 20, 'the lists are still there');
    await t.shot(page, 'refused');
    await page.unroute('**/api/markets/lists?*');
  });
  await run(page, 'markets.view', { market: 'stocks', tab: 'screener' });
  await run(page, 'markets.close');

  await t.step('light theme', async () => {
    const light = await t.open({ theme: 'light' });
    await run(light, 'markets.movers');
    await calmMovers(light);
    await t.shot(light, 'light-movers');
    await run(light, 'markets.coins');
    await calm(light);
    await t.shot(light, 'light-coins');
    await light.context().close();
  });

  await page.evaluate(() => window.__chartwick.store.update((s) => { s.watchlists = s.watchlists.filter((w) => w.id !== 'wl-second'); }));
  await until(page, async () => !JSON.stringify(await (await fetch('/api/state')).json()).includes('wl-second'));
  await page.context().close();
  const zh = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN' });
  await serverHelpers(zh);
  const finger = (selector) => async () => {
    const el = zh.locator(selector).first();
    await el.scrollIntoViewIfNeeded();
    const b = await el.boundingBox();
    await longPress(zh, { x: b.x + Math.min(40, b.width / 2), y: b.y + b.height / 2 });
  };
  const untranslated = async (open) => (await readMenu(zh, open)).map((x) => x.label).filter((x) => !/[\u4e00-\u9fff]/.test(x) && !/^[A-Z0-9:._/ ()+×%-]+$/.test(x) && !/^(Watchlist|Second list)/.test(x));
  const fits = () => zh.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  await t.step('on a phone, in Chinese', async () => {
    await run(zh, 'markets.movers');
    await calmMovers(zh);
    await zh.waitForTimeout(200);
    await t.shot(zh, 'phone-movers');
    t.ok(await fits(), 'the page is not wider than the screen');
    t.equal(await untranslated(finger('.mv-head')), [], 'English in the menu of a list');
    t.equal(await untranslated(finger('[data-group="tech"]')), [], 'English in the menu of a sector');
    await t.shot(zh, 'phone-sectors');
    await zh.tap('[data-market="coins"]');
    await calmMovers(zh);
    await run(zh, 'markets.coins');
    await calm(zh);
    await zh.waitForTimeout(200);
    await t.shot(zh, 'phone-coins');
    t.ok(await fits(), 'the coins neither');
    t.equal(await untranslated(finger('.mk-row[data-symbol="COIN:tether"]')), [], 'English in the menu of a coin');
    t.equal(await untranslated(finger('.mk-head [data-col="pct"]')), [], 'English in the menu of a column');
    await run(zh, 'markets.heatmap');
    await calmHeat(zh);
    await t.shot(zh, 'phone-coins-heatmap');
    await run(zh, 'markets.view', { market: 'funds', tab: 'screener' });
    await calm(zh);
    await t.shot(zh, 'phone-funds');
  });
  home = { market: 'stocks', tab: 'movers' };
  await goHome(zh);
  await zh.evaluate(() => window.__chartwick.workspace.setSymbol('TVC:SPX'));
  await every('markets.list, long press', zh, finger('[data-list="active"] .mv-head'));
  await every('markets.group, long press', zh, finger('[data-group="tech"]'));
  await every('markets.stock, long press in the movers', zh, finger('[data-list="active"] .mv-row'), ['markets.chart', 'markets.toScreener', 'markets.copyRow', 'watchlist.addTo', 'alert.create']);

  console.log(`  ${seen.clicked.length} entries clicked, ${seen.disabled.length} greyed out`);
  t.equal(seen.disabled, [], 'entries greyed out');
  t.equal(seen.failures, [], 'entries that do not work');
}

/** The pairs of the exchanges and the pools of decentralised ones, as tables of the screener */
import { readFileSync } from 'node:fs';
import { checks, plain, run, serverHelpers } from '../checks-panels.mjs';
import { PHONE, until } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, copies, dialog, longPress, readMenu } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const prefs = () => Object.fromEntries(Object.entries(window.__chartwick.store.get().prefs).filter(([k]) => k.startsWith('markets.')));
const pageOpen = () => document.querySelector('.mk-page') !== null;
const calm = (page) => page.waitForFunction(() => document.querySelector('.mk-grid:not(.busy) .mk-row'));
const reset = (page) => page.evaluate(() => window.__chartwick.store.update((s) => { for (const k of Object.keys(s.prefs)) if (k.startsWith('markets.')) delete s.prefs[k]; }));
const api = (page, path) => page.evaluate(async (p) => (await fetch(`/api/markets/${p}`)).json(), path);
const filled = (page, path) => until(page, async (p) => { const r = await (await fetch(`/api/markets/${p}`)).json(); return r.state === 'ok' && r.count > 0; }, path, { timeout: 60_000 });
const rows = (page) => page.locator('.mk-row').evaluateAll((l) => l.sort((a, b) => a.ariaRowIndex - b.ariaRowIndex).map((e) => e.dataset.symbol));
const market = () => document.querySelector('.mk-market.active')?.dataset.market;
const POOL = '.mk-row[data-symbol^="POOL:"]';

export default async function (t) {
  const page = await t.open();
  await serverHelpers(page);
  const seen = { clicked: [], disabled: [], failures: [] };
  let home = 'markets.pairs';
  const goHome = async (p) => {
    await reset(p);
    await run(p, home);
    await calm(p);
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
  const own = {
    ...checks,
    'markets.chart': opensChart(() => window.__chartwick.workspace.places().map((c) => c.symbol)),
    'markets.newCell': opensChart(() => window.__chartwick.workspace.count, (p) => run(p, 'layout.single')),
    'markets.compare': opensChart(() => window.__chartwick.chart().plugin('compare').list().map((c) => c.symbol), (p) => run(p, 'compare.removeAll')),
    'alert.create': dialog('.alert-dialog'),
    'symbol.info': dialog(''),
    'note.edit': dialog(''),
    'symbol.copy': copies((text) => /^[A-Z0-9:.-]+$/.test(text)),
    'markets.copyRow': copies((text) => text.split('\t').length > 5),
    'markets.poolAddress': copies((text) => /^0x[0-9a-f]+$/.test(text)),
    'markets.poolPage': {
      click: async (p, open, item, tt) => {
        await p.context().route('https://www.geckoterminal.com/**', (r) => r.fulfill({ body: 'a pool' }));
        const [popup] = await Promise.all([p.waitForEvent('popup'), clickItem(p, open, item)]);
        await popup.waitForLoadState();
        tt.ok(/^https:\/\/www\.geckoterminal\.com\/[a-z_-]+\/pools\/0x[0-9a-f]+$/.test(popup.url()), popup.url());
        await popup.close();
      },
    },
    'markets.bar': plain(() => document.querySelector('.mk-bar').hidden, { after: (p) => run(p, 'markets.bar') }),
    'markets.sector': plain(prefs, back),
    'markets.sort': plain(prefs, back),
    'markets.column': plain(prefs, back),
    'markets.columnMove': plain(prefs, back),
    'markets.columnSet': plain(prefs, { ...back, radio: true }),
    'markets.condition': { after: async (p) => { await p.waitForSelector('.mk-cond'); await p.keyboard.press('Escape'); await p.waitForSelector('.mk-cond', { state: 'detached' }); } },
    'markets.export': {
      click: async (p, open, item, tt) => {
        const [file] = await Promise.all([p.waitForEvent('download'), clickItem(p, open, item)]);
        const name = file.suggestedFilename();
        tt.ok(/^(crypto-pairs|dex-pools)-.*\.csv$/.test(name), `the file is called ${name}`);
        await file.saveAs(`${tt.out}/${name}`);
        const lines = readFileSync(`${tt.out}/${name}`, 'utf8').trim().split('\r\n');
        tt.ok(lines.length > 200 && !lines.some((l) => l.includes('undefined')), `${lines.length} lines, the first ${lines[1]}`);
      },
    },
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
  const preset = async (name) => {
    await page.click('[data-pill="screens"]');
    await page.click(`.menu-item:has-text("${name}")`);
    await page.waitForTimeout(80);
    await calm(page);
  };

  await t.step('the pairs of the exchanges, by what is traded', async () => {
    await run(page, 'markets.pairs');
    await filled(page, 'pairs?limit=1');
    await page.click('.mk-top [data-tip="Load again"]');
    await calm(page);
    const want = await api(page, 'pairs?limit=100');
    t.ok(want.rows.every((r, i, all) => i === 0 || (r.turnover ?? 0) <= (all[i - 1].turnover ?? 0)), 'in order');
    t.equal((await rows(page)).slice(0, 5), want.rows.slice(0, 5).map((r) => r.symbol), 'as the server has them');
    t.equal(await empties(), [], 'columns without a value');
    t.ok((await page.locator('.mk-code').first().textContent()).includes('/'), 'a pair is written with a stroke');
    t.ok((await page.textContent('.mk-notice')).includes('Bitget'), 'the exchange that refuses is named');
    t.equal(await page.locator('[data-command="markets.asHeatmap"]').count(), 0, 'no way to a heatmap that is not there');
    await t.shot(page, 'pairs');
  });

  await t.step('one coin, one currency, one exchange', async () => {
    await page.fill('.mk-search', 'eth/t');
    await until(page, () => [...document.querySelectorAll('.mk-row .mk-code')].every((e) => e.textContent.startsWith('ETH/')));
    await page.fill('.mk-search', '');
    await page.click('[data-pill="add"]');
    await page.click('.menu-item:has-text("Priced in")');
    await page.click('.menu-item:has-text("TRY")');
    await closeMenus(page);
    await until(page, () => { const l = [...document.querySelectorAll('.mk-row .mk-code')]; return l.length > 0 && l.every((e) => e.textContent.endsWith('/TRY')); });
    t.ok(await page.locator('[data-cond="industry"]:has-text("TRY")').isVisible(), 'the condition is shown');
    await t.shot(page, 'pairs-lira');
    await goHome(page);
    await page.click('[data-pill="sector"]');
    await page.click('.menu-item:has(:text-is("Perpetual"))'); // not "Spot and perpetual"
    await closeMenus(page);
    await until(page, () => { const l = [...document.querySelectorAll('.mk-row')]; return l.length > 0 && l.every((e) => e.dataset.symbol.endsWith('.P')); });
    for (const name of ['Top gainers', 'Top losers', 'Widest range', 'Most active']) await preset(name);
    await goHome(page);
  });
  await every('markets.stock, a pair', page, right('.mk-row[data-symbol="BTCUSDT"]', { x: 40, y: 10 }));
  // Not the column that is in order already: to sort by that again changes nothing.
  await every('markets.header, pairs', page, right('.mk-head [data-col="pct"]'));

  await t.step('the pools, those traded most first', async () => {
    home = 'markets.pools';
    await run(page, 'markets.pools');
    await filled(page, 'pools?limit=1');
    await page.click('.mk-top [data-tip="Load again"]');
    await calm(page);
    const want = await api(page, 'pools?limit=500');
    t.ok(want.rows[0].turnover > 1e6 && want.rows.every((r, i, l) => !i || (r.turnover ?? 0) <= (l[i - 1].turnover ?? 0)), 'by what was traded');
    t.equal((await api(page, 'pools?limit=500&sort=liquidity')).rows.at(-1).code, 'SCAM/SOL', 'by liquidity the empty ones are last');
    t.equal((await rows(page)).slice(0, 5), want.rows.slice(0, 5).map((r) => r.symbol), 'as the server has them');
    t.equal(await empties(), [], 'columns without a value');
    t.ok(await page.locator('.mk-from:has-text("GeckoTerminal")').isVisible(), 'names its source');
    await t.shot(page, 'pools');
    for (const name of ['Most trades', 'Top gainers', 'Top losers', 'Most active', 'New pools']) {
      await preset(name);
      t.equal(await page.locator('.mk-code:has-text("SCAM")').count(), 0, `${name}: none without liquidity`);
      if (name === 'Most trades') await t.shot(page, 'pools-trades');
    }
    await goHome(page);
    await page.locator(POOL).first().dblclick();
    await page.waitForSelector('.toast:has-text("no bars of pools")');
    t.ok(await page.evaluate(pageOpen), 'the page stays');
  });
  await every('markets.stock, a pool', page, right(POOL, { x: 40, y: 10 }));
  await every('markets.header, pools', page, right('.mk-head [data-col="liquidity"]'));

  await t.step('the other pages have the coins instead', async () => {
    for (const tab of ['heatmap', 'movers', 'start']) {
      await run(page, 'markets.pools');
      await calm(page);
      await page.click(`.mk-top [data-tab="${tab}"]`);
      await until(page, (x) => document.querySelector('.mk-top .tab.active')?.dataset.tab === x, tab);
      await until(page, () => document.querySelector('.mk-market.active')?.dataset.market === 'coins'); // a moment after the tab
      t.equal(await page.locator('.mk-market[data-market="pairs"]:visible, .mk-market[data-market="pools"]:visible').count(), 0, 'no button that leads nowhere');
    }
  });
  await run(page, 'markets.close');

  const light = await t.open({ theme: 'light' });
  await run(light, 'markets.pools');
  await calm(light);
  await t.shot(light, 'light-pools');
  await light.context().close();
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
  await t.step('on a phone, in Chinese', async () => {
    for (const [command, row] of [['markets.pairs', '.mk-row'], ['markets.pools', POOL]]) {
      await run(zh, command);
      await calm(zh);
      await zh.waitForTimeout(200);
      await t.shot(zh, `phone-${command.split('.')[1]}`);
      t.ok(await zh.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the page is not wider than the screen');
      t.equal(await untranslated(finger(row)), [], `${command}: English in the menu of a row`);
      t.equal(await untranslated(finger('.mk-head [data-col="pct"]')), [], `${command}: English in the menu of a column`);
    }
  });
  await every('markets.stock, long press on a pool', zh, finger(POOL), ['markets.poolPage', 'markets.poolAddress', 'markets.copyRow', 'markets.sector']);

  console.log(`  ${seen.clicked.length} entries clicked, ${seen.disabled.length} greyed out`);
  t.equal(seen.disabled, [], 'entries greyed out');
  t.equal(seen.failures, [], 'entries that do not work');
}

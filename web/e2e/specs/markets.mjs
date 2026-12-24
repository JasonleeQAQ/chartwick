import { readFileSync } from 'node:fs';
import { checks, plain, run, serverHelpers } from '../checks-panels.mjs';
import { PHONE, until } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, copies, dialog, longPress, readMenu } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const symbolNow = () => window.__chartwick.chart().symbol;
const screenNow = () => window.__chartwick.store.get().prefs['markets.screen'] ?? null;
const heatNow = () => window.__chartwick.store.get().prefs['markets.heat'] ?? null;
const pageOpen = () => document.querySelector('.mk-page') !== null;
/** Codes in the order they are seen, whatever their order in the document is */
const codes = () =>
  Array.from(document.querySelectorAll('.mk-row'), (r) => [Number(r.getAttribute('aria-rowindex')), r.dataset.symbol])
    .sort((a, b) => a[0] - b[0])
    .map((x) => x[1]);
const calm = (page) => page.waitForFunction(() => document.querySelector('.mk-grid:not(.busy) .mk-row') && !document.querySelector('.mk-grid.busy'));
const calmHeat = async (page) => {
  await page.waitForFunction(() => document.querySelector('.heat-canvas') && !document.querySelector('.heat-area.busy') && document.querySelector('.heat-canvas').getAttribute('aria-label'));
  await page.waitForTimeout(80);
};
const api = (page, query) => page.evaluate(async (q) => (await fetch(`/api/markets/stocks?${q}`)).json(), query);
/** The server has a saved screen of this name, or none any more. A request that a change of the network drops is asked again. */
const stored = (page, name, there = true) =>
  until(page, async ([n, want]) => { const text = await fetch('/api/docs/screener?full=1').then((r) => r.text(), () => null); return text !== null && text.includes(n) === want; }, [name, there]);
const reset = (page) => page.evaluate(() => window.__chartwick.store.update((s) => { delete s.prefs['markets.screen']; delete s.prefs['markets.heat']; }));

/** The page is closed by what opens a chart: it comes back for the next entry. */
const again = (page) => run(page, 'markets.open');
const opensChart = (read, more = {}) =>
  plain(read, {
    after: async (page, _item, _before, t) => {
      t.ok(!(await page.evaluate(pageOpen)), 'the page is closed');
      await more.after?.(page);
      await page.evaluate(() => window.__chartwick.workspace.setSymbol('TVC:SPX'));
      await again(page);
      await page.waitForSelector('.mk-row, .heat-canvas');
      await (await page.locator('.mk-grid').count() ? calm(page) : calmHeat(page));
    },
    ...(more.before ? { before: more.before } : {}),
  });
const back = { after: (page) => reset(page).then(() => page.waitForTimeout(150)) };
const downloads = (name, look) => ({
  click: async (page, open, item, t) => {
    const [file] = await Promise.all([page.waitForEvent('download'), clickItem(page, open, item)]);
    t.ok(name.test(file.suggestedFilename()), `the file is called ${file.suggestedFilename()}`);
    await file.saveAs(`${t.out}/${file.suggestedFilename()}`);
    look(readFileSync(`${t.out}/${file.suggestedFilename()}`), t);
  },
});

const marketChecks = {
  ...checks,
  'markets.chart': opensChart(() => window.__chartwick.workspace.places().map((c) => c.symbol)),
  'markets.newCell': opensChart(() => window.__chartwick.workspace.count, { after: (page) => run(page, 'layout.single') }),
  'markets.compare': opensChart(() => window.__chartwick.chart().plugin('compare').list().map((c) => c.symbol), { after: (page) => run(page, 'compare.removeAll') }),
  'alert.create': dialog('.alert-dialog'),
  'symbol.info': dialog(''),
  'symbol.copy': copies((text) => /^US:[A-Z.-]+$/.test(text)),
  'note.edit': dialog(''),
  'markets.copyRow': copies((text) => text.split('\t').length > 5),
  'markets.sector': plain(screenNow, { want: (_i, _b, now) => now.sectors.length === 1, ...back }),
  'markets.country': plain(screenNow, { want: (_i, _b, now) => now.countries.length === 1, ...back }),
  'markets.sort': plain(screenNow, { ...back }),
  'markets.column': plain(screenNow, { ...back }),
  'markets.columnMove': plain(screenNow, { ...back }),
  'markets.columnSet': plain(screenNow, { ...back, radio: true }),
  'markets.condition': { after: async (page) => { await page.waitForSelector('.mk-cond'); await page.keyboard.press('Escape'); await page.waitForSelector('.mk-cond', { state: 'detached' }); } },
  'markets.export': downloads(/^stocks-.*\.csv$/, (file, t) => {
    const lines = file.toString('utf8').trim().split('\r\n');
    t.ok(lines.length > 1000 && lines[0].includes('Symbol') && !lines.some((l) => l.includes('undefined')), `${lines.length} lines`);
  }),
  'markets.asHeatmap': plain(heatNow, { want: (_i, _b, now) => now.set === 'screen', after: async (page) => { await calmHeat(page); await reset(page); await run(page, 'markets.view', { tab: 'screener' }); await calm(page); } }),
  'markets.bar': plain(() => document.querySelector('.mk-bar').hidden, { after: (page) => run(page, 'markets.bar') }),
  'markets.heat': plain(heatNow, { ...back }),
  'markets.toScreener': plain(screenNow, { after: async (page) => { await page.waitForSelector('.mk-grid'); await reset(page); await run(page, 'markets.heatmap'); await calmHeat(page); } }),
  'markets.heatSave': downloads(/^heatmap-.*\.png$/, (file, t) => t.ok(file.length > 10_000 && file.subarray(1, 4).toString() === 'PNG', 'a picture')),
  'markets.heatCopy': { after: async (page) => { await page.waitForSelector('.toast:has-text("Picture copied")'); const types = await page.evaluate(async () => (await navigator.clipboard.read())[0].types); if (!types.includes('image/png')) throw new Error(`the clipboard has ${types}`); } },
};

/** The stock screener and the heatmap over made-up prices of real symbols. */
export default async function (t) {
  const page = await t.open();
  await serverHelpers(page);
  const seen = { clicked: [], disabled: [], failures: [] };
  const every = (name, p, open, own = {}, only = undefined) => t.step(`every entry: ${name}`, () => clickEvery(t, p, name, open, { ...marketChecks, ...own }, seen, only));
  const row = (n) => `.mk-row[aria-rowindex="${n + 2}"]`;
  const right = (selector, at) => async () => {
    await page.locator(selector).first().click({ button: 'right', position: at });
    await page.waitForSelector('.menu-pop');
  };

  await t.step('opens from the top bar, with the largest companies', async () => {
    await page.click('.topbar [data-command="markets.open"]');
    // The first time it is the start page.
    t.equal((await page.locator('.mk-top .tab').allTextContents()).filter((x) => x === '' || x.includes('mkt.')), [], 'tabs without a name');
    await page.click('.mk-top [data-tab="screener"]');
    // The table fills while the page is looked at.
    await until(page, async () => (await (await fetch('/api/markets/stocks?limit=1')).json()).state === 'ok', undefined, { timeout: 40_000 });
    await page.waitForSelector('.mk-notice', { state: 'hidden' });
    await page.click('.mk-top [data-tip="Load again"]');
    await calm(page);
    const want = await api(page, 'sort=cap&dir=desc&limit=20');
    t.equal((await page.evaluate(codes)).slice(0, 10), want.rows.slice(0, 10).map((r) => r.symbol), 'the order of the server');
    t.ok((await page.textContent('.mk-count')).includes(want.count.toLocaleString('en-US')), 'says how many stocks it covers');
    t.ok(/prices/.test(await page.textContent('.mk-age')), 'says how old they are');
    await page.waitForTimeout(300);
    await t.shot(page, 'screener');
    const empty = await page.evaluate(() => {
      const by = {};
      document.querySelectorAll('.mk-row .mk-cell').forEach((c) => { (by[c.dataset.col ?? 'symbol'] ??= []).push(c.textContent); });
      return Object.keys(by).filter((k) => by[k].every((x) => x === '—' || x === ''));
    });
    t.equal(empty, [], 'columns without a value');
  });

  await t.step('says which market values are not borne out, and which source does not answer', async () => {
    await until(page, async () => (await (await fetch('/api/markets/stocks?q=CVNA')).json()).rows[0]?.capFrom === 'unsure', undefined, { timeout: 20_000 });
    const cap = async (code, text = code) => {
      await page.fill('.mk-search', text);
      const cell = page.locator(`.mk-row[data-symbol="US:${code}"] [data-col="cap"]`);
      await until(page, (c) => document.querySelectorAll('.mk-row').length < 12 && document.querySelector(`.mk-row[data-symbol="US:${c}"]`), code);
      return [await cell.textContent(), await cell.getAttribute('data-tip')];
    };
    const [none, why] = await cap('CVNA');
    t.ok(none === '—' && /differ/.test(why), `left out where the sources contradict each other: ${none}, ${why}`);
    const [filed, from] = await cap('COR', 'COR Corporation');
    t.ok(filed !== '—' && /filed with the SEC/.test(from), `corrected by the filing: ${filed}, ${from}`);
    t.equal((await cap('AAPL'))[1], null, 'a value that is borne out');
    const soon = Math.floor(Date.now() / 1000) + 3600;
    await page.route('**/api/markets/stocks?*', async (r) => {
      const answer = await r.fetch();
      await r.fulfill({ response: answer, json: { ...(await answer.json()), filingsNext: soon, countsNext: soon } });
    });
    await page.fill('.mk-search', '');
    await page.waitForSelector('.mk-notice:has-text("The SEC does not answer")');
    t.ok((await page.locator('.mk-row').count()) > 10, 'what was read before is still there');
    await t.shot(page, 'refused');
    await page.unroute('**/api/markets/stocks?*');
    await page.click('.mk-top [data-tip="Load again"]');
    await page.waitForSelector('.mk-notice', { state: 'hidden' });
    await calm(page);
  });

  await t.step('scrolls through all rows, asking for parts', async () => {
    await page.evaluate(() => { const g = document.querySelector('.mk-grid'); g.scrollTop = g.scrollHeight; });
    const { total } = await api(page, 'sort=cap&limit=1');
    await page.waitForFunction((n) => document.querySelector(`.mk-row[aria-rowindex="${n + 1}"]`), total);
    t.ok((await page.locator('.mk-row').count()) < 80, 'only the rows near the visible ones are in the page');
    await page.evaluate(() => { document.querySelector('.mk-grid').scrollTop = 0; });
    await page.waitForSelector(row(0));
  });

  await t.step('sorts, searches, filters', async () => {
    await page.click('.mk-head [data-col="pct"] .mk-sort');
    await calm(page);
    const top = await api(page, 'sort=pct&dir=desc&limit=5');
    t.equal((await page.evaluate(codes)).slice(0, 5), top.rows.map((r) => r.symbol), 'by change');
    await page.fill('.mk-search', 'apple');
    await page.waitForFunction(() => document.querySelectorAll('.mk-row').length < 10);
    t.ok((await page.evaluate(codes)).includes('US:AAPL'), 'found by its name');
    await page.fill('.mk-search', '');
    await page.waitForFunction(() => document.querySelectorAll('.mk-row').length > 10);
    await page.click('[data-pill="sector"]');
    await page.click('.menu-item:has-text("Energy")');
    await page.click('.menu-item:has-text("Utilities")');
    await closeMenus(page);
    await calm(page);
    t.ok((await page.locator('.mk-row .mk-cell[data-col="sector"]').allTextContents()).every((x) => x === 'Energy' || x === 'Utilities'), 'two sectors');
    await page.click('[data-pill="add"]');
    await page.click('.menu-item:has-text("Market cap")');
    await page.fill('.mk-cond input >> nth=0', 'ten');
    await page.click('.mk-cond .btn.primary[type="submit"]');
    t.equal(await page.textContent('.mk-wrong'), 'Not a number', 'a wrong number');
    await page.fill('.mk-cond input >> nth=0', '50B');
    await t.shot(page, 'condition');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-cond="cap"]');
    await calm(page);
    const want = await api(page, 'sort=pct&dir=desc&limit=100&sector=energy,utilities&f=cap:50000000000:');
    t.ok((await page.textContent('.mk-count')).startsWith(`${want.total} of`), `${want.total} found`);
    await t.shot(page, 'filtered');
    await page.click('[data-cond="cap"] .mk-pill-x');
    await page.waitForSelector('[data-cond="cap"]', { state: 'detached' });
    await page.click('.mk-bar [data-command="markets.reset"]');
    await page.fill('.mk-search', 'nothing like this');
    await page.waitForSelector('.mk-none:not([hidden])');
    await t.shot(page, 'none');
    await page.click('.mk-none .btn');
    await page.waitForSelector(row(0));
    t.equal(await page.inputValue('.mk-search'), '', 'the field is empty again');
  });

  await t.step('screens: ready-made, saved, deleted', async () => {
    const names = ['Top gainers', 'Top losers', 'Most active', 'Unusual volume', 'Gap up', 'Gap down', 'Near the 52-week high', 'Near the 52-week low', 'Low P/E', 'Largest companies'];
    for (const name of names) {
      await page.click('[data-pill="screens"]');
      await page.click(`.menu-item:has-text("${name}")`);
      await page.waitForTimeout(60);
      await page.waitForFunction(() => !document.querySelector('.mk-grid.busy'));
      t.ok((await page.locator('.mk-row').count()) > 0, `${name} finds something`);
    }
    await page.click('[data-pill="screens"]');
    await page.click('.menu-item:has-text("Top losers")');
    await page.click('[data-pill="screens"]');
    await page.click('.menu-item:has-text("Save screen as")');
    await page.fill('.dialog input', 'Falling');
    await page.keyboard.press('Enter');
    await stored(page, 'Falling');
    await run(page, 'markets.screen', { preset: 'largest' });
    await page.click('[data-pill="screens"]');
    await page.waitForSelector('.menu-item:has-text("Falling")');
    await t.shot(page, 'screens');
    await page.click('.menu-item:has-text("Falling")');
    t.equal(await page.evaluate(() => window.__chartwick.store.get().prefs['markets.screen'].sort), 'pct', 'the saved screen is back');
    await page.click('[data-pill="screens"]');
    await page.hover('.menu-item:has-text("Falling")');
    await page.click('.menu-pop [aria-label="Rename screen"]');
    await page.fill('.dialog input', 'Sinking');
    await page.keyboard.press('Enter');
    await stored(page, 'Sinking');
    await page.click('[data-pill="screens"]');
    await page.hover('.menu-item:has-text("Sinking")');
    await page.click('.menu-pop [aria-label="Delete screen"]');
    await page.click('.dialog .btn.danger');
    await stored(page, 'Sinking', false);
    await reset(page);
    await calm(page);
  });

  await t.step('a click shows the stock beside the page, a double click opens its chart', async () => {
    const symbols = await page.evaluate(codes);
    await page.click(row(3));
    await page.waitForFunction((s) => window.__chartwick.chart().symbol === s, symbols[3]);
    t.ok(await page.evaluate(pageOpen), 'the page stays');
    await page.waitForSelector(`${row(3)}.current`);
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction((s) => window.__chartwick.chart().symbol === s, symbols[4]);
    await page.waitForTimeout(500);
    await t.shot(page, 'followed');
    await page.dblclick(row(1));
    await page.waitForFunction(() => !document.querySelector('.mk-page'));
    t.equal(await page.evaluate(symbolNow), symbols[1], 'the chart');
    await run(page, 'markets.open');
    await calm(page);
    await page.keyboard.press('Escape');
    t.ok(!(await page.evaluate(pageOpen)), 'Escape closes it');
    await run(page, 'markets.open');
    await calm(page);
  });

  await t.step('only a watchlist, only a flag; full screen', async () => {
    await page.click('[data-pill="list"]');
    await page.click('.menu-item:has(.menu-label:text-is("Watchlist"))');
    await page.waitForFunction(() => /^\d+ of/.test(document.querySelector('.mk-count').textContent));
    await calm(page);
    const mine = await page.evaluate(() => window.__chartwick.store.get().watchlists[0].sections.flatMap((s) => s.symbols.map((x) => x.symbol)));
    const shown = await page.evaluate(codes);
    t.ok(shown.length > 3 && shown.every((s) => mine.includes(s)), `${shown.length} of the list`);
    await run(page, 'watchlist.flag', { symbol: shown[1], colour: 'red' });
    await page.waitForTimeout(400);
    await page.click('[data-pill="list"]');
    await page.click('.menu-pop .menu-item >> nth=-1');
    await page.waitForFunction(() => document.querySelectorAll('.mk-row').length === 1);
    t.equal(await page.evaluate(codes), [shown[1]], 'the flagged one');
    await run(page, 'watchlist.flag', { symbol: shown[1], colour: 'red' });
    await reset(page);
    await calm(page);
    await run(page, 'app.fullscreen');
    await page.waitForSelector('.shell.full .mk-page');
    t.ok((await page.locator('.mk-page').boundingBox()).width > 1400, 'the page fills the screen');
    await t.shot(page, 'full');
    await run(page, 'app.fullscreen');
    await page.waitForSelector('.shell:not(.full) .mk-page');
    await page.focus('.mk-grid');
    await page.keyboard.press('Shift+C');
    await page.waitForSelector('.menu-item:has-text("52w high")');
    await closeMenus(page);
  });

  await page.evaluate(() => window.__chartwick.workspace.setSymbol('TVC:SPX'));
  await t.step('pictures of the menus', async () => {
    for (const [name, open] of [['row', right(row(2), { x: 40, y: 10 })], ['header', right('.mk-head [data-col="volume"]')]]) {
      await open();
      await t.shot(page, `menu-${name}`);
      await closeMenus(page);
    }
  });
  await every('markets.stock, screener', page, right(row(2), { x: 40, y: 10 }));
  await every('markets.header', page, right('.mk-head [data-col="volume"]'), {
    'markets.condition': { after: async (p) => { await p.waitForSelector('.mk-cond:has-text("Volume")'); await p.keyboard.press('Escape'); await p.waitForSelector('.mk-cond', { state: 'detached' }); } },
  });
  await run(page, 'markets.newCell', { symbol: 'US:MSFT' });
  await run(page, 'markets.open');
  await calm(page);
  await every('markets.stock, two charts', page, right(row(2), { x: 40, y: 10 }), {
    'markets.chart': plain(() => window.__chartwick.workspace.places().map((c) => c.symbol), {
      after: async (p) => { await p.evaluate(() => ['TVC:SPX', 'US:MSFT'].forEach((x, i) => window.__chartwick.workspace.openInCell(x, i))); await run(p, 'markets.open'); await calm(p); },
    }),
  }, ['markets.chart']);
  await run(page, 'layout.single');

  // --- Heatmap
  await run(page, 'markets.heatmap');
  await calmHeat(page);
  const box = () => page.locator('.heat-canvas').boundingBox();
  await t.step('the heatmap', async () => {
    const want = await api(page, 'sort=cap&dir=desc&limit=2000&classes=one&index=500');
    t.ok((await page.getAttribute('.heat-canvas', 'aria-label')).includes(`of ${want.rows.filter((r) => r.cap > 0).length} stocks`), 'all of the index');
    await page.waitForTimeout(200);
    await t.shot(page, 'heatmap');
    const b = await box();
    await page.mouse.move(b.x + 60, b.y + 80);
    await page.waitForSelector('.heat-card:not([hidden])');
    await page.waitForSelector('.heat-card .mk-line');
    await t.shot(page, 'heat-card');
    const code = `US:${await page.textContent('.heat-card-code')}`;
    await page.mouse.click(b.x + 60, b.y + 80);
    await page.waitForFunction((s) => window.__chartwick.chart().symbol === s, code);
    t.ok(await page.evaluate(pageOpen), 'the page stays');
    // The heading of the largest sector
    await page.mouse.click(b.x + 30, b.y + 9);
    await page.waitForSelector('.heat-back:not([hidden])');
    await page.waitForTimeout(150);
    await page.mouse.move(b.x + 60, b.y - 30);
    await t.shot(page, 'heat-sector');
    await page.click('.heat-back');
    await page.waitForSelector('.heat-back', { state: 'hidden' });
    await page.focus('.heat-canvas');
    await page.keyboard.press('ArrowRight');
    const first = await page.textContent('.heat-card-code');
    await page.keyboard.press('ArrowRight');
    t.ok(first !== (await page.textContent('.heat-card-code')), 'arrow keys move on');
  });
  await t.step('every colour, size and palette is drawn', async () => {
    for (const arg of [{ palette: 'safe' }, { palette: 'mono' }, { palette: 'classic', color: 'relVolume' }, { color: 'fromHigh' }, { color: 'gap' }, { color: 'pct60m' }, { color: 'pct', layout: 'equal' }, { layout: 'area', color: 'perfM' }, { color: 'volatM', size: 'turnoverM' }, { color: 'pct', size: 'cap' }, { size: 'turnover', group: 'none' }, { size: 'cap', group: 'sector', set: '1000' }]) {
      await run(page, 'markets.heat', arg);
      await calmHeat(page);
      await t.shot(page, `heat-${Object.values(arg).join('-')}`);
    }
    await page.click('.heat-span');
    await page.click('.menu-item:has-text("±5%")');
    t.ok((await page.textContent('.heat-legend')).includes('+5%'), 'another end of the scale');
    // Logos on the large tiles, inside them, and gone when they are not wanted.
    const logos = await page.locator('.heat-logos .logo').count();
    t.ok(logos >= 5 && logos < 150, `${logos} logos`);
    await run(page, 'markets.heat', { logo: 'none' });
    await until(page, () => document.querySelectorAll('.heat-logos .logo').length === 0);
    await run(page, 'markets.heat', { logo: 'show' });
    // A step of the colours hides its tiles, and shows them again.
    const drawnTiles = () => page.evaluate(() => Number(/\d+/.exec(document.querySelector('.heat-canvas').getAttribute('aria-label'))[0]));
    await calmHeat(page);
    const all = await drawnTiles();
    await page.click('.heat-legend [data-step="3"]');
    await until(page, (n) => Number(/\d+/.exec(document.querySelector('.heat-canvas').getAttribute('aria-label'))[0]) < n, all);
    await t.shot(page, 'heat-step');
    await page.click('.heat-legend [data-step="3"]', { button: 'right' });
    await page.click('.menu-item:has-text("Only these tiles")');
    await until(page, () => document.querySelectorAll('.heat-legend [aria-pressed="true"]').length === 1);
    await page.click('.heat-legend [data-step="3"]', { button: 'right' });
    await page.click('.menu-item:has-text("Tiles of all colours")');
    await until(page, (n) => Number(/\d+/.exec(document.querySelector('.heat-canvas').getAttribute('aria-label'))[0]) === n, all);
    await reset(page);
    await calmHeat(page);
  });
  await page.evaluate(() => window.__chartwick.workspace.setSymbol('TVC:SPX'));
  // Back from another page: the picture is drawn when its rows are there.
  const tile = async () => { await calmHeat(page); const b = await box(); await page.mouse.click(b.x + 60, b.y + 80, { button: 'right' }); await page.waitForSelector('.menu-pop'); };
  const heading = async () => { await calmHeat(page); const b = await box(); await page.mouse.click(b.x + 30, b.y + 9, { button: 'right' }); await page.waitForSelector('.menu-pop'); };
  await t.step('a picture of the menu', async () => { await tile(); await t.shot(page, 'menu-tile'); await closeMenus(page); });
  await every('markets.stock, heatmap', page, tile);
  await every('markets.heat', page, heading);
  await run(page, 'markets.close');

  await t.step('light theme', async () => {
    const light = await t.open({ theme: 'light' });
    await run(light, 'markets.screener');
    await calm(light);
    await t.shot(light, 'light-screener');
    await run(light, 'markets.heatmap');
    await calmHeat(light);
    await t.shot(light, 'light-heatmap');
    await light.context().close();
  });

  await page.evaluate(() => window.__chartwick.store.update((s) => { s.watchlists = s.watchlists.filter((w) => w.id !== 'wl-second'); }));
  await until(page, async () => !JSON.stringify(await (await fetch('/api/state')).json()).includes('wl-second'));
  await page.context().close();
  const zh = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN' });
  await serverHelpers(zh);
  const finger = (selector) => async () => {
    const b = await zh.locator(selector).first().boundingBox();
    await longPress(zh, { x: b.x + Math.min(40, b.width / 2), y: b.y + b.height / 2 });
  };
  const untranslated = async (open) => (await readMenu(zh, open)).map((x) => x.label).filter((x) => !/[\u4e00-\u9fff]/.test(x) && !/^[A-Z0-9:._/ ()+×%-]+$/.test(x) && !/^(Watchlist|Second list)/.test(x));
  await t.step('on a phone, in Chinese', async () => {
    await run(zh, 'markets.screener');
    await calm(zh);
    await zh.waitForTimeout(200);
    await t.shot(zh, 'phone-screener');
    t.ok(await zh.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the page is not wider than the screen');
    t.equal(await untranslated(finger(row(1))), [], 'English in the menu of a row');
    t.equal(await untranslated(finger('.mk-head [data-col="pct"]')), [], 'English in the menu of a column');
    await finger(row(1))();
    await t.shot(zh, 'phone-menu');
    await closeMenus(zh);
    const symbol = (await zh.evaluate(codes))[1];
    await zh.tap(row(1));
    await zh.waitForFunction(() => !document.querySelector('.mk-page'));
    t.equal(await zh.evaluate(symbolNow), symbol, 'a tap opens the chart');
    await run(zh, 'markets.heatmap');
    await calmHeat(zh);
    await t.shot(zh, 'phone-heatmap');
    const b = await zh.locator('.heat-canvas').boundingBox();
    await zh.touchscreen.tap(b.x + 50, b.y + 60);
    await zh.waitForSelector('.heat-card.pinned');
    await t.shot(zh, 'phone-card');
    const card = () => zh.locator('.heat-card').evaluate((el) => (el.hidden ? '' : el.querySelector('.heat-card-code').textContent));
    const held = await card();
    // What a browser makes of a tap, or a mouse on its way to the button
    await zh.locator('.heat-canvas').evaluate((el) => {
      const r = el.getBoundingClientRect();
      el.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse', clientX: r.left + 200, clientY: r.top + 40 }));
      el.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
    });
    t.equal(await card(), held, 'the card stays');
    await zh.touchscreen.tap(b.x + 50, b.y + 60);
    await zh.waitForFunction(() => document.querySelector('.heat-card').hidden);
    await zh.touchscreen.tap(b.x + 50, b.y + 60);
    await zh.waitForSelector('.heat-card.pinned');
    await zh.tap('.heat-card .btn');
    await zh.waitForFunction(() => !document.querySelector('.mk-page'));
    await run(zh, 'markets.screener');
    await calm(zh);
  });
  await zh.evaluate(() => window.__chartwick.workspace.setSymbol('TVC:SPX'));
  // What a finger opens is the same menu; that each entry works from the sheet too is what this shows.
  const here = ['markets.chart', 'markets.sector', 'markets.copyRow', 'symbol.copy', 'watchlist.flag', 'watchlist.addTo', 'markets.compare', 'alert.create', 'symbol.info'];
  await every('markets.stock, long press', zh, finger(row(2)), {}, here);
  await every('markets.header, long press', zh, finger('.mk-head [data-col="pct"]'), {}, (x) => /^markets\.(sort|column|columnMove|columnSet|condition)$/.test(x.id) && !/技术指标|均线和通道|表现和波动/.test(x.parent ?? ''));
  await run(zh, 'markets.heatmap');
  await calmHeat(zh);
  await every('markets.stock, long press on a tile', zh, async () => { await calmHeat(zh); const b = await zh.locator('.heat-canvas').boundingBox(); await longPress(zh, { x: b.x + 50, y: b.y + 60 }); }, {
    'markets.heatCopy': { after: (p) => p.waitForSelector('.toast') },
  });

  console.log(`  ${seen.clicked.length} entries clicked, ${seen.disabled.length} greyed out`);
  t.equal(seen.disabled, [], 'entries greyed out');
  t.equal(seen.failures, [], 'entries that do not work');
}

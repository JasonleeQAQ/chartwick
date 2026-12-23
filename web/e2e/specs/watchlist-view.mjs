import { checks, run, serverHelpers } from '../checks-panels.mjs';
import { ready } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, drawn, readMenu } from '../menus.mjs';
import { dragTo, shown, use } from '../watchlist-lib.mjs';

export const serverArgs = ['-tick', '0'];

const START = 'A:MSFT,AAPL,NVDA B:TSLA,AMZN C:GOOG';
const flags = () => window.__chartwick.store.get().prefs['watch.flags'] ?? {};
const order = () => Array.from(document.querySelectorAll('.wl-row'), (r) => r.querySelector('.wl-code').textContent).join(' ');
const headings = () => Array.from(document.querySelectorAll('.wl-sec-header'), (r) => `${r.querySelector('.wl-sec-name').textContent}:${r.querySelector('.wl-sec-count').textContent}`).join(' ');

/** What the list shows and how: columns, order, groups, cards, colours, files, ticks in the search. */
export default async function (t) {
  const page = await t.open();
  const row = (s) => `.wl-row[data-symbol="${s.includes(':') ? s : `US:${s}`}"]`;
  const undo = async () => {
    await page.keyboard.press('Control+z');
    await drawn(page);
  };
  const header = async () => {
    await page.click('.wl-cols', { button: 'right', position: { x: 60, y: 8 } });
    await page.waitForSelector('.menu-pop');
  };
  /** An entry of the header's menu, found by its command and its label. */
  const choose = async (command, label) => {
    const item = (await readMenu(page, header)).find((x) => x.id === command && (!label || x.label === label));
    t.ok(item, `${command} ${label ?? ''} is not in the menu`);
    await clickItem(page, header, item);
    await drawn(page);
  };
  const cell = (symbol, cls) => page.locator(`${row(symbol)} > ${cls}`);

  await use(page, START);
  await page.evaluate(() => window.__chartwick.store.update((s) => { s.watchlists[0].sections[2].symbols.push({ symbol: 'BITSTAMP:BTCUSD', display: 'BTCUSD' }, { symbol: 'CME:NQ', display: 'NQ' }); }));
  await page.waitForFunction((sel) => /\d/.test(document.querySelector(sel)?.textContent ?? ''), `${row('CME:NQ')} .wl-price`);

  await t.step('columns: change and volume come and go from the menu', async () => {
    await header();
    await t.shot(page, 'header-menu');
    await closeMenus(page);
    await choose('watchlist.column', 'Chg');
    await choose('watchlist.column', 'Vol');
    t.equal(await page.locator('.wl-order').allTextContents(), ['Symbol', 'Last', 'Chg', 'Chg%', 'Vol'], 'heads');
    t.ok(/^[+−-]?[\d.,]+$/.test(await cell('AAPL', '.wl-abs').textContent()), 'no change in the row');
    t.ok(/\d/.test(await cell('BITSTAMP:BTCUSD', '.wl-vol').textContent()), 'the exchange tells the volume of a coin');
    t.ok(/\d/.test(await cell('AAPL', '.wl-vol').textContent()), 'the volume of a stock');
    t.equal(await cell('CME:NQ', '.wl-vol').textContent(), '—', 'volume that is not told');
    t.ok((await cell('CME:NQ', '.wl-vol').getAttribute('data-tip')).includes('volume'), 'nothing says why it is missing');
    await t.shot(page, 'columns');
    const fits = await page.evaluate(() => Array.from(document.querySelectorAll('.wl-row')).every((r) => r.querySelector('.wl-code').getBoundingClientRect().width > 15));
    t.ok(fits, 'names are squeezed away');
  });

  await t.step('figures of the company and indicators as columns', async () => {
    await choose('watchlist.column', 'Market cap $');
    await choose('watchlist.column', 'RSI');
    await choose('watchlist.column', 'Rating');
    const at = (symbol, i) => page.locator(`${row(symbol)} > .wl-fig`).nth(i);
    // The daily bars are read one stock after another.
    await page.waitForFunction(() => [...document.querySelectorAll('.wl-row')].filter((r) => /\d/.test(r.querySelectorAll('.wl-fig')[2]?.textContent ?? '')).length > 4, undefined, { timeout: 90_000 });
    const [stock] = await page.evaluate(async () => (await (await fetch('/api/markets/stocks?q=AAPL&cols=rsi,rating')).json()).rows.filter((r) => r.symbol === 'US:AAPL'));
    t.equal(await at('AAPL', 2).textContent(), stock.tech.rsi.toFixed(2), 'the RSI of the server');
    t.ok(/buy|sell|neutral/i.test(await at('AAPL', 1).textContent()), 'the rating in words');
    t.ok((await at('AAPL', 2).getAttribute('data-tip')).includes('daily bars'), 'of which day');
    t.equal(await at('BITSTAMP:BTCUSD', 2).textContent(), '—', 'a coin has none');
    t.ok((await at('BITSTAMP:BTCUSD', 2).getAttribute('data-tip')).includes('US stocks'), 'and the reason');
    await page.click('.wl-order[data-order="rsi"]');
    await drawn(page);
    // Each section is in order by itself.
    const shownNow = await page.locator('.wl-sec-header, .wl-row').evaluateAll((l) => l.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((r) => (r.classList.contains('wl-row') ? Number(r.querySelectorAll('.wl-fig')[2].textContent) : null)));
    const values = shownNow.filter((v) => v !== null && !Number.isNaN(v));
    t.ok(values.length > 3 && shownNow.every((v, i) => i === 0 || !(v !== null && shownNow[i - 1] !== null && v > shownNow[i - 1])), `by RSI: ${shownNow}`);
    await page.click('.wl-order[data-order="rsi"]');
    await page.click('.wl-order[data-order="rsi"]');
    await t.shot(page, 'figures');
    for (const column of ['cap', 'rsi', 'rating']) await page.evaluate((c) => window.__chartwick.commands.run('watchlist.column', { column: c }), column);
    t.equal(await page.locator('.wl-fig').count(), 0, 'gone');
  });

  await t.step('an edge of a column is dragged, kept after a reload and set back', async () => {
    const width = () => page.locator('.wl-row > .wl-price').first().evaluate((e) => Math.round(e.getBoundingClientRect().width));
    const before = await width();
    // A click on a far head has scrolled the list sideways: the edge would lie under the names, which stay.
    await page.locator('.wl-scroll').evaluate((e) => (e.scrollLeft = 0));
    await drawn(page);
    const g = await page.locator('.wl-grip[data-grip="last"]').boundingBox();
    await page.mouse.move(g.x + 4, g.y + 10);
    await page.mouse.down();
    await page.mouse.move(g.x - 26, g.y + 10, { steps: 5 });
    await page.mouse.up();
    t.equal(await width(), before + 30, 'wider by what the mouse went');
    await page.waitForTimeout(700);
    await page.reload();
    await ready(page);
    await page.waitForSelector('.wl-row > .wl-abs');
    t.equal(await width(), before + 30, 'after a reload');
    await page.locator('.wl-grip[data-grip="last"]').dblclick({ position: { x: 4, y: 10 } });
    t.equal(await width(), before, 'after a double click');
    await page.evaluate(() => window.__chartwick.store.update((s) => { s.prefs['watch.view'].widths = { last: 120, abs: 120, vol: 130 }; }));
    await drawn(page);
    await page.locator('.wl-scroll').evaluate((e) => (e.scrollLeft = 200));
    await drawn(page);
    t.ok(await page.evaluate(() => { const [c, r] = ['.wl-cols', '.wl-row'].map((s) => document.querySelector(s)); return Math.abs(c.children[2].getBoundingClientRect().left - r.querySelector('.wl-abs').getBoundingClientRect().left) < 2; }), 'heads do not follow when the list scrolls sideways');
    await t.shot(page, 'wide-columns');
    await page.locator('.wl-scroll').evaluate((e) => (e.scrollLeft = 0));
    await choose('watchlist.widths');
    t.equal(await width(), before, 'after the entry of the menu');
  });

  await t.step('a click on a head orders, twice the other way, a third time as it was', async () => {
    const list = await shown(page);
    const own = await page.evaluate(order);
    const head = page.locator('.wl-order[data-order="symbol"]');
    await head.click();
    await drawn(page);
    t.equal(await page.evaluate(order), 'AAPL MSFT NVDA AMZN TSLA BTCUSD GOOG NQ', 'A to Z in each section');
    await t.shot(page, 'ordered');
    await head.click();
    await drawn(page);
    t.equal(await page.evaluate(order), 'NVDA MSFT AAPL TSLA AMZN NQ GOOG BTCUSD', 'Z to A');
    await head.click();
    await drawn(page);
    t.equal(await page.evaluate(order), own, 'as it was');
    await page.click('.wl-order[data-order="last"]');
    await page.waitForFunction(() => {
      const v = Array.from(document.querySelectorAll('.wl-row'), (r) => [r.dataset.section, Number(r.querySelector('.wl-price').textContent.replace(/,/g, ''))]);
      return v.every(([s, p], i) => i === 0 || v[i - 1][0] !== s || v[i - 1][1] >= p);
    });
    t.equal(await shown(page), list, 'the list itself');
  });

  await t.step('ordered rows are not dragged; the message leads back', async () => {
    const list = await shown(page);
    await dragTo(page, row('MSFT'), row('TSLA'), 0.8);
    t.equal(await shown(page), list, 'the list');
    await page.waitForSelector('.toast');
    await t.shot(page, 'not-dragged');
    await page.locator('.toast button', { hasText: 'Show it' }).click();
    await drawn(page);
    t.equal(await page.locator('.wl-head.on').count(), 0, 'still ordered');
    await dragTo(page, row('MSFT'), row('NVDA'), 0.8);
    t.ok((await shown(page)).startsWith('A:AAPL,NVDA,MSFT'), 'cannot be dragged now either');
    await undo();
  });

  await t.step('groups by currency, type, industry, exchange, none', async () => {
    await choose('watchlist.group', 'Type');
    await page.waitForFunction(() => document.querySelectorAll('.wl-sec-header').length === 3 && !document.querySelector('.wl-panel .wl-sec-name')?.textContent.includes('Not known'));
    t.equal(await page.evaluate(headings), 'Crypto:1 Future:1 Stock:6', 'by type');
    await t.shot(page, 'groups');
    await page.locator('.wl-sec-toggle').last().click();
    await drawn(page);
    t.equal(await page.locator('.wl-row').count(), 2, 'rows while stocks are closed');
    await page.locator('.wl-sec-toggle').last().click();
    await choose('watchlist.group', 'Industry');
    t.equal(await page.evaluate(headings), 'Automobile Manufacturers:1 Broadline Retail:1 Interactive Media & Services:1 Semiconductors:1 Systems Software:1 Technology Hardware, Storage & Peripherals:1 No industry:2', 'by industry');
    await t.shot(page, 'industries');
    await choose('watchlist.group', 'Exchange');
    t.equal(await page.evaluate(headings), 'Bitstamp:1 CME Group:1 Nasdaq:6', 'by exchange');
    await choose('watchlist.group', 'Currency');
    t.equal(await page.evaluate(headings), 'USD:8', 'by currency');
    await choose('watchlist.group', 'No groups');
    t.equal(await page.evaluate(headings), '', 'none');
    t.equal(await page.locator('.wl-row').count(), 8, 'rows without groups');
    await choose('watchlist.group', 'My sections');
    t.equal(await page.evaluate(headings), 'A:3 B:2 C:3', 'own sections');
  });

  await t.step('cards and what a row shows', async () => {
    await choose('watchlist.part', 'Name');
    t.equal(await page.locator(`${row('AAPL')} .wl-desc`).textContent(), 'Apple Inc.', 'name beside the symbol');
    t.ok(await page.locator(`${row('AAPL')} .wl-logo`).isVisible(), 'no logo');
    await t.shot(page, 'names');
    await choose('watchlist.part', 'Symbol');
    t.ok(!(await page.locator(`${row('AAPL')} .wl-code`).isVisible()), 'the symbol is still there');
    await choose('watchlist.table');
    t.equal(await page.locator('.wl-cols >> visible=true').count(), 0, 'heads over cards');
    t.equal(await page.locator(row('AAPL')).evaluate((e) => e.getBoundingClientRect().height), 52, 'height of a card');
    await t.shot(page, 'cards');
    await page.locator('.wl-header [data-command="watchlist.menu"]').click();
    await page.waitForSelector('.menu-pop');
    await closeMenus(page);
    await run(page, 'watchlist.table');
    await page.evaluate(() => window.__chartwick.store.update((s) => { delete s.prefs['watch.view']; }));
    await drawn(page);
  });

  await t.step('a price that changes flashes', async () => {
    await page.evaluate((sel) => {
      window.flashed = 0;
      const el = document.querySelector(sel);
      const animate = el.animate.bind(el);
      el.animate = (...a) => { window.flashed++; return animate(...a); };
    }, `${row('MSFT')} > .wl-price`);
    await page.evaluate(() => fetch('/__fixture/price', { method: 'POST', body: JSON.stringify({ symbol: 'US:MSFT', price: 500 }) }));
    await page.waitForFunction((sel) => document.querySelector(sel).textContent.startsWith('500'), `${row('MSFT')} > .wl-price`);
    t.ok(await page.evaluate(() => window.flashed > 0), 'no flash');
  });

  await t.step('the pointer on a name shows what is known of it', async () => {
    await page.hover(`${row('CME:NQ')} .wl-code`);
    await page.waitForSelector('.wl-card');
    const text = await page.locator('.wl-card').textContent();
    t.ok(text.includes('E-mini Nasdaq-100') && text.includes('CME_MINI:NQ1!') && text.includes('10 minutes late'), `the card says ${text}`);
    t.ok(await page.locator(`${row('CME:NQ')} .wl-late`).isVisible(), 'no mark for late prices in the row');
    await t.shot(page, 'card');
    await page.mouse.move(500, 400);
    await page.waitForSelector('.wl-card', { state: 'detached' });
  });

  await t.step('a note shows in the row, opens from its mark and is in the card', async () => {
    await run(page, 'note.edit', { symbol: 'US:NVDA' });
    await page.fill('.note-dialog textarea', 'Watch the gap');
    await page.click('.note-dialog .btn.primary');
    const mark = page.locator(`${row('NVDA')} .wl-note`);
    await mark.waitFor();
    t.equal(await page.locator('.wl-note >> visible=true').count(), 1, 'rows with a mark');
    await page.hover(`${row('NVDA')} .wl-code`);
    await page.waitForSelector('.wl-card-note');
    await t.shot(page, 'note');
    await mark.click();
    await page.waitForSelector('.note-dialog');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.note-dialog', { state: 'detached' });
  });

  await t.step('colours: click, Alt+Enter, several at once, one colour each', async () => {
    await page.hover(row('AAPL'));
    await t.shot(page, 'flag-hover');
    await page.locator(`${row('AAPL')} .wl-flag`).click();
    t.equal(await page.evaluate(flags), { red: ['US:AAPL'] }, 'a click on the edge');
    await page.click(row('NVDA'));
    await page.keyboard.press('Alt+Enter');
    t.equal(await page.evaluate(flags), { red: ['US:AAPL', 'US:NVDA'] }, 'Alt+Enter with the row');
    t.equal(await page.evaluate(() => window.__chartwick.workspace.maximized ?? null), null, 'the chart was made large as well');
    await page.keyboard.press('Alt+Enter');
    t.equal(await page.evaluate(flags), { red: ['US:AAPL'] }, 'Alt+Enter again');
    for (const s of ['AAPL', 'TSLA', 'GOOG']) await page.click(row(s), { modifiers: ['Control'] });
    const menu = async () => {
      await page.click(row('TSLA'), { button: 'right' });
      await page.waitForSelector('.menu-pop');
    };
    const blue = (await readMenu(page, menu)).find((x) => x.id === 'watchlist.flag' && x.label === 'Blue');
    await clickItem(page, menu, blue);
    t.equal(await page.evaluate(flags), { blue: ['US:AAPL', 'US:TSLA', 'US:GOOG'] }, 'three at once, and one colour each');
    await t.shot(page, 'flags');
    await page.keyboard.press('Escape');
    await undo();
    t.equal(await page.evaluate(flags), { red: ['US:AAPL'] }, 'one step to undo');
    await page.keyboard.press('Control+Shift+z');
    await drawn(page);
  });

  await t.step('a colour is a list of its own', async () => {
    await page.click('.wl-name');
    await page.waitForSelector('.menu-pop');
    await t.shot(page, 'name-menu-flags');
    await page.locator('.menu-pop .menu-item', { hasText: 'Blue list' }).click();
    await drawn(page);
    t.equal([await page.locator('.wl-name-text').textContent(), await page.evaluate(order)], ['Blue list', 'AAPL TSLA GOOG'], 'the open list');
    await dragTo(page, row('GOOG'), row('AAPL'), 0.2);
    t.equal(await page.evaluate(flags), { blue: ['US:GOOG', 'US:AAPL', 'US:TSLA'] }, 'its order');
    await page.locator(row('AAPL')).focus();
    await page.keyboard.press('Delete');
    t.equal(await page.evaluate(flags), { blue: ['US:GOOG', 'US:TSLA'] }, 'out of the list is without the colour');
    await page.waitForTimeout(700);
    await page.reload();
    await ready(page);
    t.equal([await page.locator('.wl-name-text').textContent(), await page.evaluate(order)], ['Blue list', 'GOOG TSLA'], 'after a reload');
    const seen = { clicked: [], disabled: [], failures: [] };
    await serverHelpers(page);
    const rowMenu = async () => {
      await page.click(row('GOOG'), { button: 'right' });
      await page.waitForSelector('.menu-pop');
    };
    const again = {
      after: async (p) => {
        await p.evaluate(() => {
          window.restoreLists();
          window.__chartwick.store.update((s) => { s.prefs['watch.flags'] = { blue: ['US:GOOG', 'US:TSLA'] }; s.prefs['watch.flagList'] = 'blue'; });
        });
        await drawn(p);
      },
    };
    const own = Object.fromEntries(['watchlist.remove', 'watchlist.shift', 'watchlist.flag'].map((id) => [id, { read: flags, undo: false, ...again }]));
    own['watchlist.addTo'] = { ...checks['watchlist.addTo'], ...again };
    await clickEvery(t, page, 'row of a colour', rowMenu, { ...checks, ...own }, seen, ['watchlist.flag', 'watchlist.remove', 'watchlist.addTo', 'watchlist.shift']);
    const items = (await readMenu(page, header)).map((x) => x.id);
    for (const id of ['watchlist.rename', 'watchlist.delete', 'watchlist.section.add']) t.ok(!items.includes(id), `${id} is offered for the list of a colour`);
    t.equal(seen.failures, [], 'entries that failed');
    await choose('watchlist.unflagAll');
    await page.waitForSelector('.dialog .btn.danger');
    await t.shot(page, 'unflag-all');
    await page.click('.dialog .btn.danger');
    await drawn(page);
    t.equal(await page.evaluate(flags), {}, 'all taken off');
    await page.locator('.toast button', { hasText: 'Undo' }).last().click();
    await drawn(page);
    t.ok((await page.evaluate(flags)).blue.length > 0, 'Undo in the message brings them back');
    await run(page, 'watchlist.switch', { id: 'l1' });
    await page.evaluate(() => window.__chartwick.store.update((s) => { s.prefs['watch.flags'] = {}; }));
  });

  await t.step('a file goes out with exchanges and comes in with what is not known told', async () => {
    const [file] = await Promise.all([page.waitForEvent('download'), run(page, 'watchlist.export')]);
    await file.saveAs(`${t.out}/export.txt`);
    const { readFileSync } = await import('node:fs');
    t.equal(readFileSync(`${t.out}/export.txt`, 'utf8'), '###A,NASDAQ:MSFT,NASDAQ:AAPL,NASDAQ:NVDA,###B,NASDAQ:TSLA,NASDAQ:AMZN,###C,NASDAQ:GOOG,BITSTAMP:BTCUSD,CME_MINI:NQ1!', 'the file');
    const pick = async (text) => {
      t.save('Semis.txt', text);
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), run(page, 'watchlist.import')]);
      await chooser.setFiles(`${t.out}/Semis.txt`);
      await page.waitForSelector('.wl-import-result strong');
    };
    await pick('NASDAQ:AMD,###Nasdaq,AMEX:SPY,CME_MINI:NQ1!,FOO:BAR,what is this,NASDAQ:AMD');
    const text = await page.locator('.wl-import-result').textContent();
    t.ok(text.includes('3 symbols in 2 sections') && text.includes('FOO:BAR, what is this') && text.includes('1 written more than once'), `the dialog says ${text}`);
    await t.shot(page, 'import');
    await page.locator('.dialog .btn.primary').click();
    await page.waitForFunction(() => document.querySelector('.wl-name-text').textContent === 'Semis');
    const symbols = await page.evaluate(() => { const s = window.__chartwick.store.get(); return s.watchlists.find((w) => w.id === s.activeWatchlist).sections.map((x) => [x.name, ...x.symbols.map((y) => y.symbol)]); });
    t.equal(symbols, [['', 'US:AMD'], ['Nasdaq', 'US:SPY', 'CME:NQ']], 'the new list');
  });

  await t.step('a hot list is open as any other, follows the market and cannot be changed', async () => {
    await run(page, 'watchlist.switch', { id: 'hot:stocks:gainers' });
    await page.waitForSelector('.wl-row', { timeout: 60_000 });
    const want = await page.evaluate(async () => (await (await fetch('/api/markets/lists?market=stocks&n=50')).json()).tops[0].rows.map((r) => r.symbol));
    t.equal(await page.evaluate(() => window.__chartwick.store.get().prefs['watch.flagList']), 'hot:stocks:gainers', 'kept');
    t.equal((await page.locator('.wl-row').evaluateAll((l) => l.map((r) => r.dataset.symbol))).slice(0, 10), want.slice(0, 10), 'the gainers of the server');
    t.equal(await page.locator('.wl-name-text').textContent(), 'Top gainers', 'the name');
    t.ok(!(await page.locator('.wl-header [data-command="watchlist.addSymbol"]').isVisible()), 'nothing to add with');
    await t.shot(page, 'hot-list');
    const first = `.wl-row[data-symbol="${want[0]}"]`;
    const ids = (await readMenu(page, async () => { await page.click(first, { button: 'right' }); await page.waitForSelector('.menu-pop'); })).map((x) => x.id);
    t.ok(!ids.some((id) => ['watchlist.remove', 'watchlist.label', 'watchlist.section.here', 'watchlist.sort', 'watchlist.shift', 'watchlist.addSymbol'].includes(id)), `what would change it: ${ids}`);
    t.ok(ids.includes('watchlist.addTo') && ids.includes('watchlist.flag'), 'what goes');
    await page.focus(first);
    await page.keyboard.press('Delete');
    await drawn(page);
    t.equal(await page.locator(first).count(), 1, 'still there');
    await page.click('.wl-name');
    await page.hover('.menu-item:has-text("Hot lists")');
    await t.shot(page, 'hot-menu');
    await closeMenus(page);
    await page.reload();
    await ready(page);
    await page.waitForSelector(first, { timeout: 60_000 });
    await run(page, 'watchlist.switch', { id: 'l1' });
    await drawn(page);
    t.equal(await page.evaluate(() => window.__chartwick.store.get().prefs['watch.flagList'] ?? ''), '', 'the own list again');
  });

  await t.step('the search ticks what the list has and takes it out', async () => {
    await run(page, 'watchlist.switch', { id: 'l1' });
    await page.click('.wl-header [data-command="watchlist.addSymbol"]');
    await page.fill('.search-dialog input', 'a');
    const hit = (s) => page.locator(`.search-row[data-symbol="US:${s}"] .search-watch`);
    await hit('AAPL').waitFor();
    t.equal([await hit('AAPL').getAttribute('aria-pressed'), await hit('TEST').getAttribute('aria-pressed').catch(() => 'false')], ['true', 'false'], 'ticks');
    await t.shot(page, 'search');
    await hit('AAPL').click();
    t.ok(!(await shown(page)).includes('AAPL'), 'still in the list');
    t.equal(await hit('AAPL').getAttribute('aria-pressed'), 'false', 'the tick');
    await hit('AAPL').click();
    t.ok((await shown(page)).includes('AAPL'), 'not back in the list');
    t.equal(await page.locator('.search-dialog').count(), 1, 'the dialog closed');
    await page.keyboard.press('Escape');
  });

  await t.step('the dot follows the hours of the exchange', async () => {
    const phase = async (at) => {
      await page.clock.setFixedTime(new Date(at));
      for (let i = 0; i < 2; i++) await run(page, 'watchlist.part', { part: 'status' });
      await drawn(page);
      return page.locator(`${row('AAPL')} .market-dot`).getAttribute('data-phase');
    };
    const seen = [];
    for (const at of ['2026-12-16T15:30Z', '2026-12-16T13:00Z', '2026-12-16T22:00Z', '2026-12-19T15:30Z']) seen.push(await phase(at));
    t.equal(seen, ['regular', 'pre', 'post', 'closed'], 'Wednesday 10:30, 8:00, 17:00 and a Saturday');
    t.equal(await page.locator(`${row('BITSTAMP:BTCUSD')} .market-dot`).getAttribute('data-phase'), 'regular', 'coins on a Saturday');
  });
}

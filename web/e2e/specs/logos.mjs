import { run } from '../checks-panels.mjs';
import { PHONE, ready } from '../lib.mjs';
import { clickItem, closeMenus, drawn, readMenu } from '../menus.mjs';
import { longList, use } from '../watchlist-lib.mjs';

/** What the logos on the page show: "+" with a picture, "-" with the letter. */
const logos = (scope = '.wl-row') =>
  Object.fromEntries(Array.from(document.querySelectorAll(scope), (r) => {
    const l = r.querySelector('.logo');
    return [r.dataset.symbol, l && !l.hidden ? (l.classList.contains('painted') ? '+' : '-') + l.textContent : 'none'];
  }));
/** The picture that is on the page is the one of the symbol beside it, whole and to be seen. */
const wrong = () =>
  Array.from(document.querySelectorAll('.wl-row')).filter((r) => {
    const img = r.querySelector('.logo.painted > img');
    const src = decodeURIComponent(img?.getAttribute('src') ?? '');
    return img && (img.naturalWidth === 0 || (src.startsWith('/api/') && src !== `/api/logo/${r.dataset.symbol}`));
  }).map((r) => r.dataset.symbol);
const row = (symbol) => `.wl-row[data-symbol="${symbol}"]`;
const painted = (page, scope) => page.waitForSelector(`${scope} .logo.painted`, { state: 'attached' });

/** Pictures beside the symbols: from the server, drawn by us, none, late ones and ones that never come. */
export default async function (t) {
  // From an empty cache, as on the first day
  t.expected.push(/ERR_EMPTY_RESPONSE|ERR_CONNECTION/);
  await t.step('late, not yet, broken off: the letter first, no empty place and no broken picture', async () => {
    const page = await t.open();
    let empty = 0;
    page.on('request', (r) => r.url().endsWith('/api/logo/US%3ATEST') && empty++);
    await page.evaluate(() => (window.__before = structuredClone(window.__chartwick.store.get().watchlists)));
    await use(page, 'Hard:SLOW,LATE,GONE,TEST,AAPL');
    await painted(page, row('US:AAPL'));
    await page.waitForTimeout(300);
    t.equal(await page.evaluate(logos), { 'US:SLOW': '-S', 'US:LATE': '-L', 'US:GONE': '-G', 'US:TEST': '-T', 'US:AAPL': '+A' }, 'before the slow one is there');
    await t.shot(page, 'letters');
    await painted(page, row('US:SLOW'));
    // One that was still being fetched is there when it is asked for again, half a minute later.
    await page.evaluate(() => {
      const now = Date.now;
      Date.now = () => now() + 40_000;
      window.dispatchEvent(new Event('resize'));
    });
    await painted(page, row('US:LATE'));
    await page.waitForTimeout(200);
    t.equal(await page.evaluate(logos), { 'US:SLOW': '+S', 'US:LATE': '+L', 'US:GONE': '-G', 'US:TEST': '-T', 'US:AAPL': '+A' }, 'after it');
    t.equal(await page.locator(`${row('US:GONE')} img`).count(), 0, 'pictures that are broken');
    t.ok(empty <= 2, `asked ${empty} times for one that is not there`);
    await page.evaluate(() => window.__chartwick.store.update((s) => { s.watchlists = window.__before; s.activeWatchlist = window.__before[0].id; }));
    await page.waitForTimeout(700);
    await page.context().close();
  });

  const page = await t.open();
  const asked = [];
  page.on('request', (r) => r.url().includes('/api/logo/') && asked.push(decodeURIComponent(r.url().split('/api/logo/')[1])));

  await t.step('the list has them without being asked, in rows as high as before', async () => {
    await page.evaluate(() => {
      window.__moved = [];
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) for (const s of e.sources) if (s.node?.parentElement?.closest('.wl-row') && s.previousRect.x !== s.currentRect.x) window.__moved.push([s.node.className, s.previousRect.x, s.currentRect.x]);
      }).observe({ type: 'layout-shift', buffered: true });
    });
    for (const s of ['TVC:SPX', 'CME:NQ', 'CBOE:VIX', 'US:QQQ', 'US:AAPL']) await painted(page, row(s));
    t.equal(await page.evaluate(wrong), [], 'pictures of others');
    t.equal(await page.evaluate(() => window.__moved), [], 'names that moved while the page was loading');
    t.equal(await page.locator('.wl-row').first().evaluate((e) => e.offsetHeight), 28, 'height');
    t.equal(await page.locator(`${row('US:AAPL')} .logo`).getAttribute('aria-hidden'), 'true', 'the name stands beside it');
    t.equal(await page.locator(`${row('US:AAPL')} .wl-code`).textContent(), 'AAPL', 'name');
    await t.shot(page, 'dark');
  });

  asked.length = 0;
  await page.reload();
  await ready(page);
  await t.step('only what is seen is asked for, and where there is none the letter stays', async () => {
    await painted(page, row('US:AAPL'));
    t.ok(!asked.includes('US:XOM') && !asked.includes('US:CVX'), `asked for rows below: ${asked}`);
    const none = Object.entries(await page.evaluate(logos)).filter(([s, l]) => l.startsWith('-') && asked.includes(s));
    t.ok(none.length > 0, 'every symbol has a picture here');
    for (const [s, l] of none) t.equal(l, `-${s.slice(3, 4)}`, s);
    const before = asked.length;
    for (let i = 0; i < 5; i++) {
      await page.evaluate(() => window.dispatchEvent(new Event('resize')));
      await page.waitForTimeout(120);
    }
    t.equal(asked.length, before, 'asked again and again');
  });

  await t.step('ten seconds of prices and a scroll down and up ask for nothing twice', async () => {
    const before = asked.length;
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:NVDA'));
    await painted(page, '.legend-main');
    const last = () => page.locator(`${row('US:AAPL')} .wl-price`).textContent();
    const prices = new Set();
    for (let i = 0; i < 20; i++) {
      await page.evaluate((k) => (document.querySelector('.wl-scroll').scrollTop = k > 5 && k < 14 ? (k - 5) * 160 : 0), i);
      await page.waitForTimeout(500);
      if (i < 5) prices.add(await last());
    }
    t.ok(prices.size > 1, 'there were no new prices');
    const twice = asked.filter((s, i) => asked.indexOf(s) !== i);
    t.equal(twice, [], `asked for more than once, of ${asked.length}`);
    t.ok(asked.length > before, 'the rows below were not asked for');
    t.equal(await page.evaluate(wrong), [], 'pictures of others');
  });

  await t.step('a picture that comes late does not land on the next symbol', async () => {
    await page.route('**/api/logo/US%3AAMZN', async (r) => {
      await new Promise((ok) => setTimeout(ok, 1200));
      await r.continue();
    });
    const legend = () => { const l = document.querySelector('.legend-main .logo'); return [l.textContent, l.classList.contains('painted') ? decodeURIComponent(l.querySelector('img').getAttribute('src')).slice(0, 18) : '']; };
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:AMZN'));
    await page.waitForFunction(() => document.querySelector('.legend-main .logo').textContent === 'A');
    await page.waitForTimeout(400);
    t.equal(await page.evaluate(legend), ['A', ''], 'while it is under way');
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:MSFT'));
    await painted(page, '.legend-main');
    await page.waitForTimeout(1300);
    t.equal(await page.evaluate(legend), ['M', '/api/logo/US:MSFT'], 'the picture of the symbol that is open');
  });

  await t.step('a list of 500, scrolled through', async () => {
    await longList(page, 500);
    await page.waitForSelector(`${row('US:Q3')} .logo.painted, ${row('US:Q4')} .logo.painted`);
    asked.length = 0;
    await page.evaluate(async () => {
      const el = document.querySelector('.wl-scroll');
      for (let y = 0; y <= el.scrollHeight; y += 700) {
        el.scrollTop = y;
        await new Promise((r) => requestAnimationFrame(r));
      }
    });
    await page.waitForTimeout(800);
    t.ok(asked.length < 120, `asked for ${asked.length} that only passed by`);
    t.equal(await page.evaluate(wrong), [], 'pictures of others');
    t.ok(Object.values(await page.evaluate(logos)).some((l) => l.startsWith('+')), 'none at the end of the list');
  });

  await t.step('switched off in the menu of the list, and it stays so', async () => {
    await use(page, 'A:AAPL,MSFT B:NVDA');
    const header = async () => {
      await page.click('.wl-cols', { button: 'right', position: { x: 60, y: 8 } });
      await page.waitForSelector('.menu-pop');
    };
    const entry = async () => (await readMenu(page, header)).find((x) => x.id === 'watchlist.part' && x.label === 'Logo');
    t.ok((await entry())?.checked, 'there is no such switch, or it is off');
    await clickItem(page, header, await entry());
    await closeMenus(page);
    await drawn(page);
    t.equal(await page.evaluate(logos), { 'US:AAPL': 'none', 'US:MSFT': 'none', 'US:NVDA': 'none' }, 'off');
    await page.waitForTimeout(700);
    await page.reload();
    await ready(page);
    await page.waitForSelector('.wl-row .wl-marks');
    t.equal(await page.evaluate(logos), { 'US:AAPL': 'none', 'US:MSFT': 'none', 'US:NVDA': 'none' }, 'after a reload');
    await clickItem(page, header, await entry());
    await closeMenus(page);
    for (const s of ['AAPL', 'MSFT', 'NVDA']) await painted(page, row(`US:${s}`));
  });

  await t.step('legend: beside the name, with a switch in its menu and in the settings', async () => {
    await painted(page, '.legend-main');
    const about = async () => {
      await page.click('.legend-main .legend-title', { button: 'right' });
      await page.waitForSelector('.menu-pop');
    };
    const entry = async () => (await readMenu(page, about)).find((x) => x.id === 'chart.status.logo');
    t.ok((await entry())?.checked, 'not in the menu of the status line');
    const height = () => page.locator('.legend-main').evaluate((e) => e.offsetHeight);
    const before = await height();
    await clickItem(page, about, await entry());
    await closeMenus(page);
    t.ok(await page.locator('.legend-main .logo').isHidden(), 'still there');
    t.equal(await height(), before, 'height without it');
    await run(page, 'chart.settings', { tab: 'status' });
    const box = page.locator('.dialog [data-key="status.logo"] input, .dialog label:has-text("Logo") input').first();
    t.equal(await box.isChecked(), false, 'the settings');
    await box.check({ force: true });
    await t.shot(page, 'settings');
    await page.click('.dialog .btn:text-is("OK")');
    await painted(page, '.legend-main');
    t.ok(await page.locator('.legend-main .logo').isVisible(), 'not back');
    // A click on it opens the search, as one on the name does.
    await page.click('.legend-main .logo');
    await page.waitForSelector('.search-dialog');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.search-dialog', { state: 'detached' });
  });

  await t.step('symbol search, in every mode', async () => {
    for (const [command, arg] of [['symbol.search', {}], ['watchlist.addSymbol', {}], ['compare.add', {}], ['app.palette', {}]]) {
      await run(page, command, arg);
      await page.waitForSelector('.search-dialog input');
      await page.fill('.search-dialog input', 'aapl');
      await painted(page, '.search-row[data-symbol="US:AAPL"]');
      const fits = await page.evaluate(() => Array.from(document.querySelectorAll('.search-row[data-symbol]')).every((r) => r.querySelector('.search-code').getBoundingClientRect().left >= r.querySelector('.logo').getBoundingClientRect().right + 4));
      t.ok(fits, `${command}: the name lies under the picture`);
      await t.shot(page, `search-${command}`);
      await page.keyboard.press('Escape');
      await page.waitForSelector('.search-dialog', { state: 'detached' });
    }
  });

  await t.step('cards, the big table, the card beside a row, details', async () => {
    // Shares of Hong Kong that are not among the known names have only their number.
    await page.route('**/api/symbol?symbols=*', async (r) => {
      const response = await r.fetch();
      const json = await response.json();
      for (const x of json.symbols) if (x.symbol === 'HKEX:09988') x.name = 'Alibaba Group';
      await r.fulfill({ response, json });
    });
    await page.evaluate(() => window.__chartwick.store.update((s) => {
      s.watchlists = [{ id: 'l1', name: 'Mine', sections: [{ name: 'All', symbols: ['US:AAPL', 'TVC:SPX', 'CME:CL', 'CME:GC', 'ETHUSDT', 'FX:EURUSD', 'FX:USDJPY', 'US:TEST', 'HKEX:HSI', 'HKEX:08001', 'HKEX:09988'].map((symbol) => ({ symbol, display: symbol.split(':').pop() })) }] }];
      s.prefs['watch.view'] = { ...s.prefs['watch.view'], table: false };
    }));
    for (const s of ['US:AAPL', 'CME:CL', 'FX:EURUSD', 'FX:USDJPY']) await painted(page, row(s));
    t.equal(await page.locator(`${row('US:AAPL')} .logo`).evaluate((e) => e.offsetWidth), 30, 'size in a card');
    t.equal(await page.locator(`${row('FX:EURUSD')} .logo > img`).count(), 2, 'flags');
    t.equal(await page.locator(`${row('HKEX:08001')} .logo`).textContent(), '01', 'a share with a number and without a name');
    await page.waitForSelector(`${row('HKEX:09988')} .logo-letter:text-is("A")`, { state: 'attached' });
    await page.hover(`${row('FX:EURUSD')} .wl-code`);
    await painted(page, '.wl-card');
    await t.shot(page, 'cards');
    await page.mouse.move(400, 400);
    await run(page, 'markets.list');
    await page.waitForSelector('.wt-row');
    for (const s of ['US:AAPL', 'CME:GC', 'FX:EURUSD']) await painted(page, `.wt-row[data-symbol="${s}"]`);
    await t.shot(page, 'table');
    await run(page, 'markets.list');
    await page.evaluate(() => window.__chartwick.store.update((s) => { delete s.prefs['watch.view']; }));
  });

  await t.step('light, and on a phone', async () => {
    const light = await t.open({ theme: 'light' });
    await painted(light, row('US:AAPL'));
    await t.shot(light, 'light');
    const phone = await t.open({ viewport: PHONE, touch: true });
    await painted(phone, '.legend-main');
    await run(phone, 'panel.watchlist');
    await painted(phone, row('US:AAPL'));
    t.equal(await phone.locator('.wl-row').first().evaluate((e) => e.offsetHeight), 40, 'height');
    const cut = await phone.evaluate(() => Array.from(document.querySelectorAll('.wl-code')).filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent));
    t.equal(cut, [], 'names that are cut off');
    await t.shot(phone, 'phone');
  });
}

/** The start page of the markets, and the overview of indices, futures and currencies. */
import { readFileSync } from 'node:fs';
import { checks, plain, run, serverHelpers } from '../checks-panels.mjs';
import { PHONE, until } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, copies, dialog, drawn, longPress, readMenu } from '../menus.mjs';

// Wednesday, 9:00 in New York: figures of that day are out, others are still to come.
const NOW = Date.UTC(2026, 11, 16, 14, 0) / 1000;
export const serverArgs = ['-tick', '0', '-now', String(NOW)];

const pageOpen = () => document.querySelector('.mk-page') !== null;
const viewNow = () => window.__chartwick.store.get().prefs['markets.world'] ?? null;
const calendarView = () => window.__chartwick.store.get().prefs['calendar.view'] ?? null;
const forget = (page, key) => page.evaluate((k) => window.__chartwick.store.update((s) => { delete s.prefs[k]; }), key);
const order = (page) => page.locator('.wd-tr[data-symbol]').evaluateAll((l) => l.map((e) => e.dataset.symbol));
const cells = (page, symbol) => page.locator(`.wd-tr[data-symbol="${symbol}"] .num`).evaluateAll((l) => Object.fromEntries(l.map((c) => [c.dataset.col, c.textContent])));
const number = (text) => parseFloat(text.replace(/,/g, ''));
const api = (page, path) => page.evaluate(async (p) => (await fetch(p)).json(), path);

export default async function start(t) {
  const open = async (options) => {
    const page = await t.open(options);
    await page.clock.setFixedTime(new Date(NOW * 1000));
    // The helpers make a second list, which is there already from the page before.
    await page.evaluate(() => window.__chartwick.store.update((s) => { s.watchlists = s.watchlists.filter((w) => w.id !== 'wl-second'); }));
    await serverHelpers(page);
    return page;
  };
  /** All that the start page asks for is there. */
  const started = async (page) => {
    await page.waitForSelector('.wd-start');
    await until(page, () => document.querySelectorAll('.wd-tile .mk-line').length === document.querySelectorAll('.wd-tile').length, undefined, { timeout: 30_000 });
    await page.waitForSelector('.wd-start .mv-row');
    await page.waitForSelector('.wd-event');
    await page.waitForSelector('.wd-headline');
    await drawn(page);
  };
  const filled = async (page) => {
    await until(page, async () => { const r = await (await fetch('/api/markets/stocks?limit=1')).json(); return r.state === 'ok' && r.count > 0; }, undefined, { timeout: 60_000 });
    await page.locator('.mk-top [data-tip="Load again"], .mk-top [data-tip="重新加载"]').first().click();
  };
  /** Every row has its figures and its line. */
  const tabled = async (page) => {
    await page.waitForSelector('.wd-table .wd-tr[data-symbol]');
    await until(page, () => { const rows = [...document.querySelectorAll('.wd-tr[data-symbol]')]; return rows.length > 0 && rows.every((r) => r.querySelector('.mk-line') && r.querySelector('[data-col="1Y"]').textContent !== ''); }, undefined, { timeout: 40_000 });
    await drawn(page);
  };
  const empties = (page) => page.evaluate(() => {
    const by = {};
    document.querySelectorAll('.wd-tr[data-symbol] .num').forEach((c) => { (by[c.dataset.col] ??= []).push(c.textContent); });
    return Object.keys(by).filter((k) => by[k].every((x) => x === '—' || x === ''));
  });
  const seen = { clicked: [], disabled: [], failures: [] };
  const page = await open();

  await t.step('the first opening shows the markets at a glance', async () => {
    await page.click('.topbar [data-command="markets.open"]');
    await page.waitForSelector('.wd-start');
    t.equal(await page.locator('.mk-top .tab.active').getAttribute('data-tab'), 'start', 'the tab');
    await filled(page);
    await started(page);
    t.equal(await page.locator('.wd-tile:visible').count(), 12, 'the main markets');
    t.ok((await page.locator('.wd-tile .wd-tile-now').allTextContents()).every((x) => /\d/.test(x) && x.includes('%')), 'each with a price and its change');
    const want = await api(page, '/api/markets/lists?market=stocks&n=5');
    t.equal(await page.locator('.wd-start [data-list="gainers"] .mv-row').evaluateAll((l) => l.map((e) => e.dataset.symbol)), want.tops.find((x) => x.id === 'gainers').rows.map((r) => r.symbol), 'the gainers of the server');
    t.equal(await page.locator('.wd-start [data-list]').evaluateAll((l) => l.map((e) => e.dataset.list)), ['gainers', 'losers', 'active'], 'three lists');
    const events = (await api(page, `/api/calendar/economic?from=${NOW - 12 * 3600}&to=${NOW + 72 * 3600}`)).events.filter((e) => e.level >= 2);
    const next = events.findIndex((e) => e.at > NOW);
    t.equal(await page.locator('.wd-event').evaluateAll((l) => l.map((e) => e.dataset.id)), events.slice(Math.max(0, next - 2), next + 8).map((e) => e.id), 'the last two figures and the next eight');
    t.ok((await page.locator('.wd-headline').count()) <= 12, 'not too many headlines');
    await t.shot(page, 'start');
    await page.evaluate(() => { const el = document.querySelector('.wd-start'); el.scrollTop = el.scrollHeight; });
    await t.shot(page, 'start-below');
    await page.evaluate(() => { document.querySelector('.wd-start').scrollTop = 0; });
  });

  await t.step('each part leads to its page', async () => {
    for (const [part, tab] of [['markets', 'world'], ['movers', 'movers'], ['calendar', 'calendar']]) {
      await page.click(`[data-part="${part}"] .wd-head .mv-title`);
      await page.waitForSelector(`.mk-top .tab.active[data-tab="${tab}"]`);
      await page.click('.mk-top [data-tab="start"]');
      await started(page);
    }
    await page.locator('.wd-event:not(.past)').first().click();
    await page.waitForSelector('.cal-row.found');
    await run(page, 'markets.start');
    await started(page);
    const [popup] = await Promise.all([page.waitForEvent('popup'), page.locator('.wd-headline').first().click()]);
    await popup.close();
  });

  await t.step('a tile shows its market beside the page, a double click opens it; the movers of coins', async () => {
    await page.click('.wd-tile[data-symbol="CME:GC"]');
    await until(page, () => window.__chartwick.chart().symbol === 'CME:GC');
    t.ok(await page.evaluate(pageOpen), 'the page stays');
    await page.waitForSelector('.wd-tile.current[data-symbol="CME:GC"]');
    await page.dblclick('.wd-tile[data-symbol="HKEX:HSI"]');
    await page.waitForSelector('.mk-page', { state: 'detached' });
    t.equal(await page.evaluate(() => window.__chartwick.chart().symbol), 'HKEX:HSI', 'the chart');
    await run(page, 'markets.open');
    await started(page);
    await page.click('[data-market="coins"]');
    await until(page, async () => (await (await fetch('/api/markets/coins?limit=1')).json()).count > 0, undefined, { timeout: 60_000 });
    await page.click('.mk-top [data-tip="Load again"]');
    await started(page);
    await t.shot(page, 'start-coins');
    await page.click('[data-market="stocks"]');
    await started(page);
  });

  const home = async (p, command) => {
    await run(p, command);
    await (command === 'markets.world' ? tabled(p) : started(p));
  };
  const closes = (command, read, after = async () => undefined) => plain(read, {
    after: async (p, _item, _before, x) => {
      x.ok(!(await p.evaluate(pageOpen)), 'the page is closed');
      await after(p);
      await p.evaluate(() => window.__chartwick.workspace.setSymbol('TVC:SPX'));
      await home(p, command);
    },
  });
  const own = (command) => ({
    ...checks,
    'markets.chart': closes(command, () => window.__chartwick.workspace.places().map((c) => c.symbol)),
    'markets.newCell': closes(command, () => window.__chartwick.workspace.count, (p) => run(p, 'layout.single')),
    'markets.compare': closes(command, () => window.__chartwick.chart().plugin('compare').list().map((c) => c.symbol), (p) => run(p, 'compare.removeAll')),
    'markets.refresh': { after: (p) => home(p, command) },
    'alert.create': dialog('.alert-dialog'),
    'symbol.info': dialog(''),
    'note.edit': dialog(''),
    'symbol.copy': copies((text) => /^[A-Za-z0-9:]+$/.test(text)),
    'details.copy': copies((text) => text.split('\t').length === 9 && !/undefined|NaN/.test(text)),
    'world.group': plain(viewNow, { radio: true, after: async (p) => { await forget(p, 'markets.world'); await tabled(p); } }),
    'world.sort': plain(viewNow, { after: async (p) => { await forget(p, 'markets.world'); await tabled(p); } }),
    'world.order': plain(viewNow, { before: (p) => run(p, 'world.sort', { col: 'pct' }), after: (p) => forget(p, 'markets.world') }),
    'world.copy': copies((text) => { const l = text.split('\n'); return l.length > 10 && l.every((x) => x.split('\t').length === 9); }),
    'world.export': {
      click: async (p, menu, item, x) => {
        const [f] = await Promise.all([p.waitForEvent('download'), clickItem(p, menu, item)]);
        await f.saveAs(`${x.out}/${f.suggestedFilename()}`);
        const lines = readFileSync(`${x.out}/${f.suggestedFilename()}`, 'utf8').trim().split('\r\n');
        x.ok(/^indices-.*\.csv$/.test(f.suggestedFilename()) && lines.length > 10 && !/undefined|NaN/.test(lines.join()), `${f.suggestedFilename()}: ${lines[1]}`);
      },
    },
  });
  const right = (p, selector) => async () => {
    await p.locator(selector).first().click({ button: 'right' });
    await p.waitForSelector('.menu-pop');
  };

  await t.step('every entry on the start page', async () => {
    await right(page, '.wd-tile[data-symbol="CME:CL"]')();
    await t.shot(page, 'menu-tile');
    await closeMenus(page);
    await clickEvery(t, page, 'a tile', right(page, '.wd-tile[data-symbol="CME:CL"]'), own('markets.start'), seen);
    const at = async () => (await api(page, `/api/calendar/economic?from=${NOW}&to=${NOW + 72 * 3600}`)).events.find((e) => e.level >= 2 && e.at > NOW).at;
    const reminders = async () => (await (await fetch('/api/alerts')).json()).alerts.filter((a) => a.conditions[0].left.type === 'time').length;
    const back = async (p) => { await forget(p, 'calendar.view'); await started(p); };
    const calendarChecks = {
      ...own('markets.start'),
      'calendar.details': { after: async (p) => { await p.waitForSelector('.cal-row.found'); await home(p, 'markets.start'); } },
      'calendar.onChart': closes('markets.start', () => window.__chartwick.chart().visibleTimeRange()?.from),
      'calendar.remind': plain(reminders, { undo: false, after: (p) => p.evaluate(async () => {
        const list = (await (await fetch('/api/alerts')).json()).alerts.filter((a) => a.conditions[0].left.type === 'time');
        for (const a of list) await fetch(`/api/alerts/${a.id}`, { method: 'DELETE' });
      }) }),
      'calendar.copy': copies((text) => text.includes(' · ') && !/undefined|null/.test(text)),
      'calendar.only': plain(calendarView, { after: back }),
      'calendar.level': plain(calendarView, { radio: true, after: back }),
      'calendar.reset': plain(calendarView, { before: async (p) => { await run(p, 'calendar.only', { country: 'US' }); await started(p); }, after: back }),
      'calendar.copyAll': copies((text) => text.split('\n').length > 3 && !/undefined|null/.test(text)),
      'calendar.export': { click: async (p, menu, item, x) => {
        const [f] = await Promise.all([p.waitForEvent('download'), clickItem(p, menu, item)]);
        x.ok(/^economic.*\.csv$/.test(f.suggestedFilename()), f.suggestedFilename());
      } },
    };
    t.ok((await at()) > NOW, 'something is to come');
    await clickEvery(t, page, 'a figure', right(page, '.wd-event:not(.past)'), calendarChecks, seen, (x) => x.id !== 'chart.events.economic');
    await clickEvery(t, page, 'the calendar', right(page, '.wd-day'), calendarChecks, seen);
    const headline = (await readMenu(page, right(page, '.wd-headline'))).map((x) => x.id);
    t.ok(['details.openLink', 'details.copyLink', 'details.copy'].every((x) => headline.includes(x)), `the menu of a headline: ${headline}`);
    t.equal(seen.failures, [], 'failures');
  });

  await t.step('the overview: indices by region, with the figures of the server', async () => {
    await home(page, 'markets.world');
    t.equal(await page.locator('.wd-region').evaluateAll((l) => l.map((e) => e.dataset.region)), ['americas', 'europe', 'asia'], 'regions');
    t.equal((await order(page)).length, 18, 'indices');
    t.equal(await empties(page), [], 'columns without a value');
    const stats = await api(page, '/api/stats?symbol=TVC:SPX');
    const spx = await cells(page, 'TVC:SPX');
    for (const id of ['1W', '1M', 'YTD', '1Y']) {
      const base = stats.spans.find((s) => s.id === id).base;
      t.ok(Math.abs(parseFloat(spx[id]) - 100 * (number(spx.last) / base - 1)) < 0.02, `${id}: ${spx[id]} from ${base} to ${spx.last}`);
    }
    t.ok(/30 min late/.test(await page.textContent('.wd-tr[data-symbol="TVC:NI225"] .wd-code')), 'how late the Nikkei is');
    await t.shot(page, 'world');
    for (const group of ['futures', 'currencies']) {
      await page.click(`.wd-groups [data-group="${group}"]`);
      await page.waitForSelector(group === 'futures' ? '.wd-tr[data-symbol="CME:ES"]' : '.wd-tr[data-symbol="FX:EURUSD"]');
      await tabled(page);
      t.equal(await empties(page), [], `${group}: columns without a value`);
      await t.shot(page, `world-${group}`);
    }
    await page.click('.wd-groups [data-group="indices"]');
    await tabled(page);
  });

  await t.step('in order by a column within each region, one way, the other, and back', async () => {
    const first = await order(page);
    const asia = async () => (await page.evaluate(() => { const out = []; let on = false; document.querySelector('.wd-table').childNodes.forEach((r) => { if (r.dataset.region) on = r.dataset.region === 'asia'; else if (on) out.push(r.querySelector('[data-col="1M"]').textContent); }); return out; })).map(number);
    await page.click('.wd-th [data-col="1M"] button');
    await drawn(page);
    let v = await asia();
    t.ok(v.length === 12 && v.every((x, i) => i === 0 || x <= v[i - 1]), `not falling: ${v}`);
    await page.click('.wd-th [data-col="1M"] button');
    await drawn(page);
    v = await asia();
    t.ok(v.every((x, i) => i === 0 || x >= v[i - 1]), `not rising: ${v}`);
    await page.click('.wd-th [data-col="1M"] button');
    await drawn(page);
    t.equal(await order(page), first, 'the order of the page');
  });

  await t.step('keys and a double click', async () => {
    await page.focus('.wd-tr[data-symbol="TVC:SPX"]');
    await page.keyboard.press('ArrowDown');
    t.equal(await page.evaluate(() => document.activeElement.dataset.symbol), 'TVC:IXIC', 'the next row');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.mk-page', { state: 'detached' });
    await until(page, () => window.__chartwick.chart().symbol === 'TVC:IXIC');
    await run(page, 'markets.open');
    await tabled(page);
    await page.dblclick('.wd-tr[data-symbol="TVC:UKX"] .wd-name');
    await page.waitForSelector('.mk-page', { state: 'detached' });
    await until(page, () => window.__chartwick.chart().symbol === 'TVC:UKX');
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('TVC:SPX'));
    await home(page, 'markets.world');
  });

  await t.step('every entry of the overview', async () => {
    await right(page, '.wd-tr[data-symbol="TVC:NI225"]')();
    await t.shot(page, 'menu-row');
    await closeMenus(page);
    await clickEvery(t, page, 'a row', right(page, '.wd-tr[data-symbol="TVC:NI225"]'), own('markets.world'), seen);
    await right(page, '.wd-th [data-col="pct"]')();
    await t.shot(page, 'menu-column');
    await closeMenus(page);
    await clickEvery(t, page, 'a column', right(page, '.wd-th [data-col="pct"]'), own('markets.world'), seen);
    await clickEvery(t, page, 'a region', right(page, '.wd-region'), own('markets.world'), seen);
    t.equal(seen.failures, [], 'failures');
  });
  await page.context().close();

  await t.step('a market no source has a price for is left out and named', async () => {
    t.expected.push(/502/);
    const p = await open();
    const quiet = 'TVC:UKX';
    await p.routeWebSocket(/\/ws$/, (ws) => {
      const server = ws.connectToServer();
      server.onMessage((m) => {
        const text = String(m);
        const o = text.startsWith('{') ? JSON.parse(text) : null;
        ws.send(o?.type === 'quotes' ? JSON.stringify({ ...o, quotes: o.quotes.filter((q) => q.symbol !== quiet) }) : m);
      });
    });
    await p.route('**/api/stats?symbol=TVC%3AUKX', (r) => r.fulfill({ status: 502, json: { error: 'no source' } }));
    await p.reload();
    await p.waitForFunction(() => window.__chartwick?.chart?.());
    await run(p, 'markets.world');
    await p.waitForSelector('.wd-note:has-text("FTSE 100")');
    t.equal(await p.locator(`.wd-tr[data-symbol="${quiet}"], .wd-region[data-region="europe"]`).count(), 0, 'no empty row, no empty region');
    await tabled(p);
    await t.shot(p, 'world-silent');
    await p.context().close();
  });

  await t.step('on a phone, in Chinese and light: long presses, a tap opens the chart', async () => {
    const p = await open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    const finger = (selector) => async () => {
      await p.locator(selector).first().scrollIntoViewIfNeeded();
      const b = await p.locator(selector).first().boundingBox();
      await longPress(p, { x: b.x + Math.min(40, b.width / 2), y: b.y + b.height / 2 });
    };
    const wide = () => p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    const foreign = async (menu) => (await readMenu(p, menu)).map((x) => x.label).filter((x) => !/[\u4e00-\u9fff]/.test(x) && !/^[A-Z0-9:._/ ()+×%-]+$/.test(x) && !/^(Watchlist|Second list)/.test(x));
    await run(p, 'markets.start');
    await started(p);
    t.equal(await wide(), 0, 'the page goes sideways');
    t.ok(!/world\.|cal\.|mkt\.|det\./.test(await p.locator('.wd-start').innerText()), 'a text is missing');
    await t.shot(p, 'phone-start');
    await p.evaluate(() => { const el = document.querySelector('.wd-start'); el.scrollTop = el.scrollHeight; });
    await t.shot(p, 'phone-start-below');
    for (const s of ['.wd-tile', '.wd-event', '.wd-headline', '.wd-start .mv-row']) t.equal(await foreign(finger(s)), [], `English in the menu of ${s}`);
    await run(p, 'markets.world');
    await tabled(p);
    t.equal(await wide(), 0, 'the overview goes sideways');
    t.ok(!/world\.|mkt\./.test(await p.locator('.wd').innerText()), 'a text is missing');
    await t.shot(p, 'phone-world');
    await p.evaluate(() => { document.querySelector('.wd-scroll').scrollLeft = 260; });
    await drawn(p);
    await t.shot(p, 'phone-world-sideways');
    await p.evaluate(() => { document.querySelector('.wd-scroll').scrollLeft = 0; });
    for (const s of ['.wd-tr[data-symbol]', '.wd-th [data-col="pct"]']) t.equal(await foreign(finger(s)), [], `English in the menu of ${s}`);
    await finger('.wd-tr[data-symbol]')();
    await t.shot(p, 'phone-menu');
    await closeMenus(p);
    await p.locator('.wd-tr[data-symbol="HKEX:HSI"] .wd-name').tap();
    await p.waitForSelector('.mk-page', { state: 'detached' });
    await until(p, () => window.__chartwick.chart().symbol === 'HKEX:HSI');
    await p.context().close();
  });

  await t.step('light', async () => {
    const p = await open({ theme: 'light' });
    await run(p, 'markets.start');
    await started(p);
    await t.shot(p, 'light-start');
    await run(p, 'markets.world');
    await tabled(p);
    await t.shot(p, 'light-world');
    await p.context().close();
  });
}

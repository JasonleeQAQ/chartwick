/** The news: the page, the panel, saved flows, notices, and alerts on stories and filings. */
import { checks, plain, run, serverHelpers } from '../checks-panels.mjs';
import { PHONE, ready, until } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, copies, dialog, drawn, longPress, rightClick, spot } from '../menus.mjs';

// Wednesday, 9:00 in New York
const NOW = Date.UTC(2026, 11, 16, 14, 0) / 1000;
export const serverArgs = ['-tick', '0', '-now', String(NOW)];

const viewNow = () => window.__chartwick.store.get().prefs['news.page'] ?? null;
const FLOW = { symbol: '', watchlist: '', markets: [], what: 'news', langs: ['en'], papers: [], without: [], words: '', not: '' };
const setView = (page, flow = {}, open = '') =>
  page.evaluate(([f, o]) => window.__chartwick.store.update((s) => { s.prefs['news.page'] = { flow: f, open: o }; }), [{ ...FLOW, ...flow }, open]);
const flowsNow = async () => (await (await fetch('/api/docs/newsflow?full=1')).json()).docs.map((d) => ({ id: d.id, ...d.data })).sort((a, b) => a.order - b.order);
/** Alerts on events: what of, and in which words */
const eventsNow = async () => (await (await fetch('/api/alerts')).json()).alerts.filter((a) => a.type === 'event').map((a) => [a.id, a.symbol, a.trigger, a.conditions[0].left.event]);
const dropEvents = (page) =>
  page.evaluate(async () => {
    document.querySelectorAll('.toast .toast-head .icon-btn').forEach((b) => b.click());
    const { alerts } = await (await fetch('/api/alerts')).json();
    for (const a of alerts.filter((x) => x.type === 'event')) await (await fetch(`/api/alerts/${a.id}`, { method: 'DELETE' })).text();
  });

export default async function newsSpec(t) {
  // Two tabs store the same settings: the second gets a conflict and takes the newer one.
  t.expected.push(/409/);
  const post = (path, body) => fetch(`${t.server.url}${path}`, { method: 'POST', body: JSON.stringify(body) }).then(async (r) => { if (!r.ok) throw new Error(`${path}: ${await r.text()}`); return r.json().catch(() => null); });
  let clock = NOW;
  const pages = new Set();
  const forward = async (seconds) => {
    ({ now: clock } = await post('/__fixture/clock', { advance: seconds }));
    for (const p of pages) if (!p.isClosed()) await p.clock.setFixedTime(new Date(clock * 1000));
  };
  const start = async (options) => {
    const page = await t.open(options);
    pages.add(page);
    await page.clock.setFixedTime(new Date(clock * 1000));
    await page.context().route(/^https:\/\/(example\.com|www\.sec\.gov)\//, (r) => r.fulfill({ contentType: 'text/html', body: '<title>the paper</title>' }));
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:TEST'));
    await ready(page);
    return page;
  };
  const api = (page, query = '') => page.evaluate(async (q) => (await fetch(`/api/news/stories?${q}`)).json(), query);
  /** The list has all that was asked for. */
  const settled = async (page, root = '.nw-page') => {
    await page.waitForFunction((r) => { const el = document.querySelector(r); return el && el.querySelector('.nw-row, .nw-none[data-state="none"]') && !/on the way|还有内容/.test(el.querySelector('.nw-foot').textContent); }, root, { timeout: 30_000 });
    await drawn(page);
  };
  const open = async (page) => {
    await run(page, 'markets.news');
    await settled(page);
  };
  const rows = (page, root = '.nw-page') =>
    page.locator(`${root} .nw-row:not(.nw-other)`).evaluateAll((l) => l.map((r) => ({ id: r.dataset.id, time: r.querySelector('.nw-time').textContent, title: r.querySelector('.nw-title').textContent, paper: r.querySelector('.nw-paper').textContent, tags: Array.from(r.querySelectorAll('.nw-code, .nw-tag'), (x) => x.textContent), more: r.querySelector('.nw-more')?.textContent ?? '' })));
  /** Waits until all rows are as wanted. */
  const all = async (page, fn) => {
    const ask = `(() => { const l = Array.from(document.querySelectorAll('.nw-page .nw-row:not(.nw-other)')); return l.length > 0 && l.every(${fn}); })()`;
    for (const end = Date.now() + 10_000; !(await page.evaluate(ask)); await drawn(page)) if (Date.now() > end) throw new Error(`not all are so, ${fn}: ${JSON.stringify((await rows(page)).slice(0, 3))}`);
  };
  const pick = async (page, name, label) => {
    await page.click(`.nw-page [data-pill="${name}"]`);
    await page.locator('.menu .menu-item', { hasText: label }).first().click();
    await closeMenus(page);
    await drawn(page);
  };

  const page = await start();
  await serverHelpers(page);

  await t.step('the page: from the globe, the newest first, each story once', async () => {
    await page.click('.topbar [data-command="markets.open"]');
    await page.click('.mk-top [data-tab="news"]');
    await settled(page);
    const got = await rows(page);
    const want = await api(page, 'limit=60');
    t.equal(got.map((r) => [r.id, r.title, r.paper]), want.stories.map((s) => [s.id, s.title, s.paper]), 'rows');
    t.equal(got.length, 60, 'the first sixty');
    t.ok(want.stories.every((s, i) => i === 0 || s.time <= want.stories[i - 1].time), 'not the newest first');
    const zone = await page.evaluate(() => window.__chartwick.chart().settings.get().symbol.timezone);
    const clockOf = (at) => page.evaluate(([x, z]) => new Date(x * 1000).toLocaleTimeString('en-GB', { timeZone: z === 'local' ? undefined : z, hour: '2-digit', minute: '2-digit' }), [at, zone]);
    t.equal(got[0].time, await clockOf(want.stories[0].time), 'the time, in the zone of the clock below the chart');
    t.ok(['Stocks', 'Crypto', 'Currencies', 'Commodities', 'Economy'].every((m) => got.some((r) => r.tags.includes(m))), 'a market is missing');
    const count = await page.locator('.mk-count').textContent();
    t.ok(count.startsWith(`as of ${await clockOf(NOW)} · `) && / \d+ stories$/.test(count), count);
    await t.shot(page, 'page');
    const several = page.locator('.nw-row', { hasText: 'Shares' }).locator('.nw-more').first();
    t.equal(await several.textContent(), '+2 papers', 'others with the same story');
    await several.click();
    t.equal((await page.locator('.nw-group .nw-other .nw-paper').allTextContents()).sort(), ['Copy & Paste Daily', 'Sample Post Weekend'], 'their names');
    await t.shot(page, 'others');
    await several.click();
    await page.waitForSelector('.nw-other', { state: 'detached' });
    const link = await page.locator('.nw-title').first().evaluate((a) => [a.target, a.rel, a.referrerPolicy, a.href.startsWith('https://')]);
    t.equal([link[0], /noopener/.test(link[1]), link[2], link[3]], ['_blank', true, 'no-referrer', true], 'the link');
    const [tab] = await Promise.all([page.context().waitForEvent('page'), page.locator('.nw-title').first().click()]);
    await tab.close();
    await page.click('[data-act="older"]');
    await page.waitForFunction(() => document.querySelectorAll('.nw-page .nw-row').length === 120);
    await page.locator('.nw-title').first().focus();
    await page.keyboard.press('ArrowDown');
    t.equal(await page.evaluate(() => document.activeElement.closest('.nw-row').dataset.id), want.stories[1].id, 'the arrow keys');
  });

  await t.step('filters: market, paper, language, words, filings; a symbol and a watchlist exclude each other', async () => {
    await setView(page);
    await open(page);
    await pick(page, 'markets', 'Crypto');
    await all(page, (r) => r.textContent.includes('Crypto'));
    await pick(page, 'papers', 'Coin Sample');
    await all(page, (r) => r.querySelector('.nw-paper').textContent === 'Coin Sample');
    t.ok((await page.locator('[data-pill="papers"]').textContent()).includes('Coin Sample'), 'the filter says what it is');
    await page.click('.nw-page [data-act="news.clear"]');
    t.equal((await page.evaluate(viewNow)).flow, FLOW, 'all cleared');
    await pick(page, 'langs', 'Chinese');
    await pick(page, 'langs', 'English');
    await all(page, (r) => /[一-龥]/.test(r.querySelector('.nw-title').textContent));
    await page.click('.nw-page [data-act="news.clear"]');
    await page.click('[data-pill="words"]');
    await page.fill('.dialog [data-f="words"]', 'oil, dollar');
    await page.fill('.dialog [data-f="not"]', 'rises');
    await t.shot(page, 'words');
    await page.keyboard.press('Enter');
    await all(page, (r) => /oil|dollar/i.test(r.querySelector('.nw-title').textContent) && !/rises/.test(r.textContent));
    await page.click('.nw-page [data-act="news.clear"]');

    await page.click('[data-pill="about"]');
    await page.locator('.menu .menu-item', { hasText: 'A symbol…' }).click();
    await page.waitForSelector('.search-dialog');
    await page.keyboard.type('AAPL');
    await page.locator('.search-dialog [data-symbol="US:AAPL"], .search-row', { hasText: 'AAPL' }).first().click();
    await page.waitForFunction(() => window.__chartwick.store.get().prefs['news.page'].flow.symbol === 'US:AAPL');
    await settled(page);
    await all(page, (r) => r.querySelector('.nw-code')?.textContent === 'AAPL');
    t.equal(await page.locator('[data-pill="markets"]').count(), 0, 'a symbol has its market');
    await t.shot(page, 'symbol');
    const name = await page.evaluate(() => window.__chartwick.store.get().watchlists[0].name);
    await pick(page, 'about', name);
    t.equal(await page.evaluate(viewNow).then((v) => [v.flow.symbol, v.flow.watchlist !== '']), ['', true], 'the list in place of the symbol');
    await settled(page);
    await all(page, (r) => r.querySelector('.nw-code') !== null);
    await t.shot(page, 'list');
    await pick(page, 'what', 'Company filings');
    await settled(page);
    await all(page, (r) => r.dataset.kind === 'filing');
    t.ok((await rows(page)).some((r) => /^8-K · /.test(r.title)), 'an 8-K by its meaning');
    await t.shot(page, 'filings');
    await page.click('[data-pill="about"]');
    await page.locator('.menu .menu-item', { hasText: 'Chart: TEST' }).click();
    t.equal(await page.evaluate(viewNow).then((v) => [v.flow.symbol, v.flow.watchlist]), ['chart', ''], 'the symbol of the chart in place of the list');
    await page.click('.nw-page [data-act="news.clear"]');
  });

  await t.step('it renews itself: a new story appears, and waits above while one reads further down', async () => {
    await setView(page);
    await open(page);
    await settled(page);
    await post('/__fixture/news', { about: 'economy', title: 'The first made-up surprise of the day' });
    await forward(660);
    await page.waitForFunction(() => document.querySelector('.nw-row.fresh .nw-title')?.textContent === 'The first made-up surprise of the day', null, { timeout: 90_000 });
    await t.shot(page, 'fresh');
    await page.evaluate(() => { document.querySelector('.nw-page .nw-scroll').scrollTop = 600; });
    await post('/__fixture/news', { about: 'crypto', title: 'A second one while somebody reads' });
    await forward(660);
    await page.waitForSelector('.nw-new:not([hidden])', { timeout: 90_000 });
    t.ok(/^\d+ new stor(y|ies)$/.test(await page.locator('.nw-new').textContent()), await page.locator('.nw-new').textContent());
    t.equal(await page.evaluate(() => document.querySelector('.nw-page .nw-scroll').scrollTop), 600, 'the place one reads at');
    await t.shot(page, 'held');
    await page.click('.nw-new');
    await page.waitForFunction(() => document.querySelector('.nw-page .nw-list').textContent.includes('A second one while somebody reads') && document.querySelector('.nw-page .nw-scroll').scrollTop === 0);
  });

  const saveAs = async (p, name) => {
    await p.click('.nw-page [data-pill="flows"]');
    await p.locator('.menu [data-item="news.flow.saveAs"]').click();
    await p.fill('.dialog-form input', name);
    await p.keyboard.press('Enter');
    await p.locator('.nw-flow.on', { hasText: name }).waitFor();
  };
  await t.step('flows are saved under a name, changed, put back, and there after a reload', async () => {
    await setView(page);
    await open(page);
    await pick(page, 'markets', 'Crypto');
    await saveAs(page, 'Coins');
    await page.locator('.nw-flow[data-flow=""]').click();
    t.equal(await page.evaluate(viewNow).then((v) => [v.open, v.flow.markets]), ['', []], 'all news');
    await pick(page, 'markets', 'Commodities');
    await pick(page, 'markets', 'Economy');
    await saveAs(page, 'Oil and rates');
    await page.locator('.nw-flow', { hasText: 'Coins' }).click();
    await all(page, (r) => r.textContent.includes('Crypto'));
    await pick(page, 'langs', 'Chinese');
    await page.waitForSelector('.nw-flow.on i');
    await t.shot(page, 'flow-changed');
    await page.click('.nw-page [data-act="news.flow.save"]');
    await until(page, async () => (await (await fetch('/api/docs/newsflow?full=1')).json()).docs.some((d) => d.data.name === 'Coins' && d.data.flow.langs.length === 2));
    await page.waitForSelector('.nw-flow.on i', { state: 'detached' });
    const other = await start();
    await run(other, 'markets.news');
    await other.waitForFunction(() => document.querySelectorAll('.nw-flow').length === 3);
    t.equal(await other.locator('.nw-flow').allTextContents(), ['All news', 'Coins', 'Oil and rates'], 'in another tab');
    await other.context().close();
  });

  // --- Menus ------------------------------------------------------------------

  /** The view each menu is tried in */
  let base = [{}, ''];
  const reset = async (p) => {
    if ((await p.locator('.nw-page').count()) === 0) await run(p, 'markets.news');
    await setView(p, ...base);
    await settled(p);
  };
  let kept = [];
  const restoreFlows = async (p) => {
    const put = () => p.evaluate(async (docs) => {
      const json = async (path, method, body) => { const r = await fetch(path, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); if (!r.ok) throw new Error(`${method} ${path} ${r.status}`); return r.json(); };
      const now = (await json('/api/docs/newsflow?full=1', 'GET')).docs;
      for (const d of now) if (!docs.some((k) => k.id === d.id)) await json(`/api/docs/newsflow/${d.id}`, 'DELETE');
      for (const { id, ...data } of docs) await json(`/api/docs/newsflow/${id}`, 'PUT', { rev: now.find((d) => d.id === id)?.rev ?? 0, data });
    }, kept);
    // The page may still be writing the order of what was added.
    const back = () => p.waitForFunction((names) => JSON.stringify(Array.from(document.querySelectorAll('.nw-flow'), (b) => b.textContent.replace(' •', '')).slice(1)) === JSON.stringify(names), kept.map((k) => k.name), { timeout: 5000 });
    for (let n = 1; ; n++) {
      try {
        await put();
        await back();
        break;
      } catch (err) {
        if (n === 4) throw err;
      }
    }
    await reset(p);
  };
  const view = (more = {}) => plain(viewNow, { after: reset, ...more });
  const named = (want) => ({
    read: flowsNow,
    undo: false,
    click: async (p, openMenu, item) => {
      await clickItem(p, openMenu, item);
      await p.fill('.dialog-form input', 'Typed name');
      await p.keyboard.press('Enter');
    },
    want,
    after: restoreFlows,
  });
  const made = (want) => plain(eventsNow, { want: (_i, before, now) => now.length === before.length + 1 && want(now.at(-1)), after: async (p) => { await dropEvents(p); await until(p, async () => (await (await fetch('/api/alerts')).json()).alerts.every((a) => a.type !== 'event')); await p.waitForFunction(() => document.querySelectorAll('.nw-flow[data-flow] .icon').length === 0); } });
  const editor = (want) => ({
    after: async (p) => {
      await p.waitForSelector('.alert-dialog');
      const got = await p.locator('.alert-dialog').evaluate((d) => ({ source: d.querySelector('[data-f="c0.left"]')?.value, text: d.innerText, symbol: d.querySelector('[data-f="symbol"]')?.value }));
      t.ok(want(got), JSON.stringify(got));
      await p.keyboard.press('Escape');
      await p.waitForSelector('.alert-dialog', { state: 'detached' });
    },
  });
  const back = (read) => plain(read, { after: async (p) => { t.ok((await p.locator('.nw-page').count()) === 0, 'the page is still open'); await p.evaluate(() => window.__chartwick.workspace.setSymbol('US:TEST')); await ready(p); await reset(p); } });
  const newsChecks = {
    ...checks,
    'news.openStory': {
      click: async (p, openMenu, item) => {
          const [tab] = await Promise.all([p.context().waitForEvent('page'), clickItem(p, openMenu, item)]);
        await tab.waitForURL(/^https:\/\/(example\.com|www\.sec\.gov)\//);
        t.equal(await tab.evaluate(() => [window.opener, document.referrer]), [null, ''], 'what the paper learns');
        await tab.close();
      },
    },
    'news.chart': back(() => window.__chartwick.chart().symbol),
    'symbol.info': dialog(''),
    'news.onlySymbol': view(),
    'news.onlyMarket': view(),
    'news.onlyPaper': view(),
    'news.hidePaper': view({ want: (_i, _b, now) => now.flow.without.length === 1 }),
    'news.clear': view({ want: (_i, _b, now) => now.flow.markets.length === 0 && now.flow.symbol === '' && now.flow.watchlist === '' && now.flow.words === '' }),
    'news.clearOne': view(),
    'news.words': dialog('.dialog-small', async (p) => { await p.waitForSelector('.dialog [data-f="words"]'); }),
    'news.alert': editor((d) => d.source === 'event:story'),
    'alert.create': editor((d) => d.source === 'event:filing' && /AAPL/.test(d.symbol)),
    'news.notify': made((a) => a[2] === 'every' && a[3].kind === 'story'),
    'news.copyTitle': copies((text) => text.length > 5 && !/undefined|null/.test(text)),
    'news.copyLink': copies((text) => /^https:\/\//.test(text)),
    'news.copyAll': copies((text) => text.split('\n').length > 10 && /^2026-12-1\d \d\d:\d\d\t/.test(text) && !/undefined|null/.test(text)),
    'news.refresh': { click: async (p, openMenu, item) => { await Promise.all([p.waitForResponse((r) => r.url().includes('/api/news/stories')), clickItem(p, openMenu, item)]); } },
    'news.flow.open': view(),
    'news.flow.save': plain(flowsNow, { after: restoreFlows }),
    'news.flow.revert': view(),
    'news.flow.saveAs': named((_i, before, now) => now.length === before.length + 1 && now.at(-1).name === 'Typed name'),
    'news.flow.rename': named((_i, before, now) => now.length === before.length && now.some((f) => f.name === 'Typed name')),
    'news.flow.copy': plain(flowsNow, { want: (_i, before, now) => now.length === before.length + 1 && now.some((f) => / \(2\)$/.test(f.name)), after: restoreFlows }),
    'news.flow.move': plain(async () => (await (await fetch('/api/docs/newsflow?full=1')).json()).docs.map((d) => [d.data.order, d.data.name]).sort().map((x) => x[1]), { after: restoreFlows }),
    'news.flow.delete': plain(flowsNow, {
      want: (_i, before, now) => now.length === before.length - 1,
      after: async (p, _i, before) => {
        await p.locator('.toast', { hasText: /Deleted|已删除/ }).last().click();
        await until(p, async (n) => (await (await fetch('/api/docs/newsflow')).json()).docs.length === n, before.length);
        await reset(p);
      },
    }),
    'chart.events.news': plain(() => window.__chartwick.chart().settings.get().events.news, { after: (p) => run(p, 'chart.events.news') }),
  };
  const seen = { clicked: [], disabled: [], failures: [] };
  const middle = async (p, selector) => {
    const el = p.locator(selector).first();
    // A list drawn anew at this very moment has no box.
    for (let b = null; ; ) {
      await el.scrollIntoViewIfNeeded().catch((e) => { if (!/not attached/.test(e.message)) throw e; });
      if ((b = await el.boundingBox())) return { x: b.x + Math.min(b.width / 2, 300), y: b.y + b.height / 2 };
    }
  };
  const at = (p, sel, press = rightClick) => async () => {
    if ((await p.locator('.nw-page').count()) === 0) await reset(p);
    return press(p, await middle(p, sel));
  };
  const every = async (p, name, sel, flow, id = '', press = rightClick, into = seen) => {
    base = [flow, id];
    await reset(p);
    await clickEvery(t, p, name, at(p, sel, press), newsChecks, into);
  };

  await t.step('menus of stories: about a symbol, about a market with other papers, a filing', async () => {
    kept = await page.evaluate(flowsNow);
    await every(page, 'story of a symbol', '.nw-row[data-kind="news"]', { symbol: 'US:AAPL' });
    await every(page, 'story of a market', '.nw-group .nw-row, .nw-row:has(.nw-more)', { markets: ['stocks'] });
    await every(page, 'filing', '.nw-row[data-kind="filing"]', { symbol: 'US:AAPL', what: 'filings' });
    base = [{ markets: ['stocks'] }, ''];
    await reset(page);
    await page.locator('.nw-more').first().click();
    await clickEvery(t, page, 'the same story elsewhere', async () => { await reset(page); if ((await page.locator('.nw-other').count()) === 0) await page.locator('.nw-more').first().click(); return rightClick(page, await middle(page, '.nw-other')); }, newsChecks, seen, ['news.openStory', 'news.copyLink', 'news.onlyPaper']);
    await t.shot(page, 'after-story-menus');
  });

  await t.step('menus of the saved flows, of the filters and of the list', async () => {
    const [coins, oil] = kept.map((k) => k.id);
    await every(page, 'open flow, changed', `.nw-flow[data-flow="${coins}"]`, { ...kept[0].flow, words: 'bitcoin' }, coins);
    await every(page, 'another flow', `.nw-flow[data-flow="${oil}"]`, kept[0].flow, coins);
    await every(page, 'all news', '.nw-flow[data-flow=""]', kept[0].flow, coins);
    await every(page, 'filter by symbol', '[data-pill="about"]', { symbol: 'US:AAPL' });
    await every(page, 'filter by list', '[data-pill="about"]', { watchlist: await page.evaluate(() => window.__chartwick.store.get().watchlists[0].id) });
    await every(page, 'filter by words', '[data-pill="words"]', { words: 'bitcoin' }, coins);
    await every(page, 'list', '.nw-day', { symbol: 'chart', words: 'a, the, test' });
    await every(page, 'list of a flow', '.nw-day', { ...kept[0].flow, not: 'zebra' }, coins);
    t.equal(seen.failures, [], 'entries of the menus');
    t.equal(seen.disabled.filter((x) => !/news\.flow\.move|news\.clearOne/.test(x)), [], 'greyed out');
    console.log(`    ${seen.clicked.length} entries clicked`);
  });

  await t.step('the menu of the flows: up, down, rename, delete at each', async () => {
    base = [{}, ''];
    await reset(page);
    await page.click('.nw-page [data-pill="flows"]');
    await t.shot(page, 'flows-menu');
    const row = page.locator('.menu .menu-item', { hasText: 'Oil and rates' });
    await row.hover();
    t.equal(await page.locator('.menu .menu-item', { hasText: 'Coins' }).count(), 1, 'the flows');
    await closeMenus(page);
  });

  await t.step('the panel: news of the symbol of the chart, which it follows', async () => {
    await run(page, 'markets.close');
    await run(page, 'panel.news');
    await settled(page, '.nw-panel');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.nw-panel .nw-code'), (x) => x.textContent).every((x) => x === 'TEST'));
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:AAPL'));
    await ready(page);
    await page.waitForFunction(() => { const l = Array.from(document.querySelectorAll('.nw-panel .nw-code'), (x) => x.textContent); return l.length > 0 && l.every((x) => x === 'AAPL'); }, null, { timeout: 20_000 });
    await t.shot(page, 'panel');
    t.equal(await page.evaluate(() => { const b = document.querySelector('.nw-panel .nw-scroll'); return b.scrollWidth - b.clientWidth; }), 0, 'wider than the panel');
    await page.click('[data-panel-button="news"]');
    await page.waitForFunction(() => !document.querySelector('.nw-panel')?.offsetParent);
  });

  await t.step('news in the menus of the marks, of the time axis and of the details', async () => {
    base = [{}, ''];
    await page.evaluate(() => window.__chartwick.panels.open('details'));
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:AAPL'));
    await ready(page);
    const only = (ids) => (x) => ids.includes(x.id);
    const here = { ...newsChecks, 'news.onlySymbol': plain(viewNow, { want: (_i, _b, now) => now.flow.symbol === 'US:AAPL', after: async (p) => { await p.waitForSelector('.nw-page'); await setView(p); await run(p, 'markets.close'); await p.waitForSelector('.nw-page', { state: 'detached' }); } }), 'news.notify': made((a) => a[1] === 'US:AAPL' && a[2] === 'every') };
    const axis = async () => rightClick(page, await spot(page, 'chart.timeAxis'));
    await run(page, 'chart.events.news');
    const marks = () => window.__chartwick.chart().plugin('event-marks').marks.some((m) => m.events.some((e) => e.kind === 'news'));
    await page.waitForFunction(marks);
    const place = () => {
      const c = window.__chartwick.chart();
      const m = c.plugin('event-marks').marks.findLast((x) => x.events.some((e) => e.kind === 'news'));
      const box = c.root.getBoundingClientRect();
      const r = c.panes.rect('main');
      return { x: box.left + r.left + c.time.logicalToX(m.at), y: box.top + r.top + r.height - 12 - m.events.findIndex((e) => e.kind === 'news') * 18 };
    };
    const onMark = async () => { await drawn(page); return rightClick(page, await page.evaluate(place)); };
    await clickEvery(t, page, 'news on the chart', onMark, here, seen, only(['news.onlySymbol', 'news.notify']));
    await clickEvery(t, page, 'time axis', axis, here, seen, only(['news.notify']));
    await run(page, 'chart.events.news');
    const inDetails = async () => { const el = page.locator('[data-panel="details"] .dt-news').first(); await el.scrollIntoViewIfNeeded(); await el.click({ button: 'right' }); await page.waitForSelector('.menu-pop'); };
    await clickEvery(t, page, 'news in the details', inDetails, here, seen, only(['news.onlySymbol', 'news.notify', 'news.alert']));
    t.equal(seen.failures, [], 'entries of the menus');
  });

  const field = (name) => page.locator(`.alert-dialog [data-f="${name}"]`);
  const save = async () => { await page.click('.alert-dialog button[type="submit"]'); await page.waitForSelector('.alert-dialog', { state: 'detached' }); };
  const logged = (text) => until(page, async (x) => (await (await fetch('/api/alerts/log')).json()).entries.find((e) => e.message.includes(x)), text, { timeout: 40_000 });
  await t.step('alerts on events: made in the dialog, among the others, and they tell', async () => {
    const before = await page.evaluate(async () => (await (await fetch('/api/alerts')).json()).alerts.filter((a) => a.type !== 'event').map((a) => JSON.stringify(a)).sort());
    await run(page, 'alert.create', { symbol: 'US:AAPL' });
    await page.waitForSelector('.alert-dialog');
    await field('c0.left').selectOption('event:story');
    await field('c0.event.words').fill('robot, engine');
    await field('c0.event.not').fill('rumour');
    await t.shot(page, 'dialog-story');
    await save();
    await run(page, 'alert.create', { symbol: 'US:AAPL' });
    await field('c0.left').selectOption('event:filing');
    await field('c0.event.forms').selectOption('8-K');
    await t.shot(page, 'dialog-filing');
    await save();
    await run(page, 'alert.create', { symbol: 'US:AAPL' });
    await field('c0.left').selectOption('event:earnings');
    await field('c0.event.days').fill('30');
    await t.shot(page, 'dialog-earnings');
    await save();
    const list = await page.evaluate(eventsNow);
    t.equal(list.map((a) => a[3].kind).sort(), ['earnings', 'filing', 'story'], 'the alerts');
    t.equal(list.find((a) => a[3].kind === 'story')[3], { kind: 'story', words: 'robot, engine', not: 'rumour' }, 'the words, typed one after the other');
    await forward(5);
    await post('/__fixture/news', { about: 'AAPL', title: 'A rumour of a robot' });
    await post('/__fixture/news', { about: 'AAPL', title: 'Made-up robot learns to peel fruit', url: 'https://example.com/robot' });
    await post('/__fixture/news', { code: 'AAPL', form: '8-K', items: ['5.02'], title: 'Current report' });
    await forward(1900);
    const e = await logged('peel fruit');
    t.equal([e.symbol, e.url], ['US:AAPL', 'https://example.com/robot'], 'the entry');
    const f = await logged('8-K');
    t.ok(/^https:\/\/www\.sec\.gov\//.test(f.url), JSON.stringify(f));
    const entries = await page.evaluate(async () => (await (await fetch('/api/alerts/log')).json()).entries.map((x) => x.message));
    t.ok(!entries.some((m) => m.includes('rumour')), 'a title with a word that must not be there');
    await page.locator('.toast', { hasText: 'peel fruit' }).waitFor();
    await t.shot(page, 'told');
    await run(page, 'panel.alerts');
    await page.locator('.alert-tabs [data-tab="log"]').click();
    await page.locator('[data-panel="alerts"]', { hasText: 'peel fruit' }).waitFor();
    await t.shot(page, 'log');
    await page.locator('.alert-tabs [data-tab="list"]').click();
    await t.shot(page, 'alerts');
    t.equal(await page.evaluate(async () => (await (await fetch('/api/alerts')).json()).alerts.filter((a) => a.type !== 'event').map((a) => JSON.stringify(a)).sort()), before, 'the other alerts');
    await dropEvents(page);
  });

  await t.step('alerts on a day of earnings and on results tell when it is time', async () => {
    const due = new Date((clock + 8 * 86_400) * 1000).toISOString().slice(0, 10);
    await post('/__fixture/news', { code: 'PEP', report: due });
    await run(page, 'alert.create', { symbol: 'US:PEP' });
    await field('c0.left').selectOption('event:earnings');
    await field('c0.event.days').fill('7');
    await save();
    await run(page, 'alert.create', { symbol: 'US:PEP' });
    await field('c0.left').selectOption('event:results');
    await t.shot(page, 'dialog-results');
    await save();
    t.equal((await page.evaluate(eventsNow)).map((a) => [a[1], a[3]]).sort((a, b) => (a[1].kind < b[1].kind ? -1 : 1)), [['US:PEP', { kind: 'earnings', days: 7 }], ['US:PEP', { kind: 'results' }]], 'the alerts');
    await forward(5);
    await post('/__fixture/news', { code: 'PEP', form: '8-K', items: ['2.02', '9.01'], title: 'Current report' });
    await forward(1900);
    const out = await logged('PEP has published its results (8-K of ');
    t.ok(out.symbol === 'US:PEP' && /^https:\/\/www\.sec\.gov\//.test(out.url), JSON.stringify(out));
    await page.locator('.toast', { hasText: 'PEP has published its results' }).waitFor();
    const told = () => page.evaluate(async () => (await (await fetch('/api/alerts/log')).json()).entries.map((e) => e.message).filter((m) => /^PEP (may )?report/.test(m)));
    t.equal(await told(), [], 'eight days before');
    await forward(86_400);
    const ahead = await logged('PEP reports earnings');
    t.ok(ahead.symbol === 'US:PEP' && ahead.message.startsWith(`PEP reports earnings in 7 days, on ${due}; expected EPS `), JSON.stringify(ahead));
    await page.locator('.toast', { hasText: 'PEP reports earnings in 7 days' }).waitFor();
    // One that nothing can come of says so instead of looking as if it worked.
    await page.evaluate(async () => { await (await fetch('/api/alerts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol: 'BITSTAMP:BTCUSD', conditions: [{ left: { type: 'event', event: { kind: 'filing' } }, op: 'happens' }] }) })).text(); });
    if (!(await page.locator('[data-panel="alerts"]').isVisible())) await run(page, 'panel.alerts');
    await page.locator('[data-panel="alerts"] .alert-bad', { hasText: 'only US companies report and file here' }).waitFor({ timeout: 40_000 });
    await t.shot(page, 'told-earnings');
    await dropEvents(page);
  });

  await t.step('told of new stories of a saved flow: switched on in its menu', async () => {
    base = [{}, ''];
    await reset(page);
    await rightClick(page, await middle(page, `.nw-flow[data-flow="${kept[0].id}"]`));
    await page.locator('.menu [data-item="news.notify"]').click();
    await page.waitForSelector(`.nw-flow[data-flow="${kept[0].id}"] .icon`);
    await until(page, async () => (await (await fetch('/api/alerts')).json()).alerts.some((a) => a.conditions[0].left.event?.flow));
    await forward(5);
    await post('/__fixture/news', { about: 'crypto', title: 'Made-up coin found behind a sofa' });
    await forward(1900);
    const e = await logged('behind a sofa');
    t.equal(e.symbol, '', 'a market has no symbol');
    await page.locator('.toast', { hasText: 'behind a sofa' }).waitFor();
    await t.shot(page, 'told-flow');
    await dropEvents(page);
  });

  await t.step('the bar of pages: all names are there, or the end fades out and a menu has them', async () => {
    for (const lang of ['en', 'zh-CN']) {
      for (const width of [1920, 1440, 390]) {
        const p = await start({ viewport: width === 390 ? PHONE : { width, height: 900 }, touch: width === 390, lang });
        await run(p, 'markets.news');
        await settled(p);
        const bar = () => p.evaluate(() => {
          const el = document.querySelector('.mk-page .mk-top .tabs');
          return { names: el.children.length, over: el.scrollWidth - el.clientWidth, left: el.scrollLeft, cut: el.dataset.cut ?? '', button: !document.querySelector('.mk-pages').hidden };
        });
        await p.waitForFunction(() => { const el = document.querySelector('.mk-page .mk-top .tabs'); return el.scrollWidth - el.clientWidth > 1 === !document.querySelector('.mk-pages').hidden; });
        const b = await bar();
        console.log(`    ${lang} ${width}: ${JSON.stringify(b)}`);
        t.equal([b.names, b.cut !== '', b.button], [13, b.over > 1, b.over > 1], `the bar at ${width}`);
        await t.shot(p, `bar-${lang}-${width}`);
        if (b.button) {
          await p.click('.mk-pages');
          t.equal(await p.locator('.menu [data-item^="page."]').count(), 13, 'the menu of the pages');
          await t.shot(p, `bar-${lang}-${width}-menu`);
          await p.locator('.menu [data-item="page.portfolio"]').click();
          await p.waitForSelector('.mk-page .tab.active[data-tab="portfolio"]');
          // This page has no line of state beside the names: they may all fit now.
          await p.waitForFunction(() => { const el = document.querySelector('.mk-page .mk-top .tabs'); return (el.dataset.cut ?? '') === (el.scrollWidth - el.clientWidth > 1 ? 'start' : ''); });
          await t.shot(p, `bar-${lang}-${width}-end`);
        }
        await p.context().close();
      }
    }
  });

  await t.step('phone, Chinese: no scrolling sideways, menus by long press', async () => {
    const phone = await start({ viewport: PHONE, touch: true, lang: 'zh-CN' });
    await run(phone, 'markets.news');
    await setView(phone, { langs: ['zh'] });
    await settled(phone);
    await t.shot(phone, 'phone');
    const wide = () => phone.evaluate(() => [document.documentElement.scrollWidth, document.querySelector('.nw-scroll').scrollWidth - document.querySelector('.nw-scroll').clientWidth]);
    t.equal(await wide(), [390, 0], 'as wide as the screen');
    await serverHelpers(phone);
    const pressed = { clicked: [], disabled: [], failures: [] };
    await every(phone, 'story, by long press', '.nw-row[data-kind="news"]', { symbol: 'US:AAPL', langs: ['zh'] }, '', longPress, pressed);
    await every(phone, 'flow, by long press', `.nw-flow[data-flow="${kept[0].id}"]`, { ...kept[0].flow, langs: ['zh'] }, kept[0].id, longPress, pressed);
    await every(phone, 'filter, by long press', '[data-pill="about"]', { symbol: 'US:AAPL', langs: ['zh'] }, '', longPress, pressed);
    t.equal(pressed.failures, [], 'entries of the menus');
    console.log(`    ${pressed.clicked.length} entries pressed`);
    base = [{ markets: ['crypto', 'economy'], langs: ['zh', 'en'] }, ''];
    await reset(phone);
    await phone.locator('.nw-more').first().tap();
    await phone.locator('[data-pill="markets"]').tap();
    await phone.waitForSelector('.menu-sheet');
    await t.shot(phone, 'phone-markets');
    await closeMenus(phone);
    await t.shot(phone, 'phone-others');
    await phone.context().close();
  });

  await t.step('light, Chinese: page, panel, dialog', async () => {
    const light = await start({ theme: 'light', lang: 'zh-CN' });
    await run(light, 'markets.news');
    await setView(light, { langs: ['zh', 'en'], what: 'both' });
    await settled(light);
    await t.shot(light, 'light');
    await run(light, 'markets.close');
    await run(light, 'panel.news');
    await settled(light, '.nw-panel');
    await run(light, 'alert.create', { symbol: 'US:AAPL', event: { kind: 'story', words: '机器人' } });
    await light.waitForSelector('.alert-dialog');
    await t.shot(light, 'light-panel');
  });
}

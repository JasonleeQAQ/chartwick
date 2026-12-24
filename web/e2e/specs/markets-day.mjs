import { PHONE, ready, until } from '../lib.mjs';
import { closeMenus, drawn, pick, readLevel } from '../menus.mjs';
import { hands } from '../hands.mjs';

/** Wednesday, half past ten in New York */
const NOW = Date.UTC(2026, 11, 16, 15, 30) / 1000;
export const serverArgs = ['-tick', '0', '-now', String(NOW)];

const run = (page, id, arg) => page.evaluate(([i, a]) => void window.__chartwick.commands.run(i, a), [id, arg]);
const view = async (page, tab, wait, market) => {
  await run(page, 'markets.view', { tab, market });
  await page.waitForSelector(`.mk-page ${wait}`);
};
const right = async (page, sel) => {
  await page.locator(sel).first().click({ button: 'right' });
  return (await readLevel(page, 0)).map((x) => x.label);
};
/** In the page: the notice tells of a failure, not of a table that is being filled. */
const told = () => /could not be/.test(document.querySelector('.mk-page > .mk-notice:not([hidden])')?.textContent ?? '');
const top = (page, sel) => page.evaluate((s) => document.querySelector(s)?.scrollTop ?? -1, sel);
const scrollTo = (page, sel, y) => page.evaluate(([s, v]) => { document.querySelector(s).scrollTop = v; }, [sel, y]);
const back = (page, sel, y) => until(page, ([s, v]) => Math.abs((document.querySelector(s)?.scrollTop ?? -1) - v) < 2, [sel, y]);
const away = async (page) => {
  await run(page, 'markets.chart', { symbol: 'US:NVDA' });
  await page.waitForSelector('.mk-page', { state: 'detached' });
};

/** The market pages as one uses them in the morning: nothing old passes for new, and a list is where one left it. */
export default async function (t) {
  const page = await t.open({ viewport: { width: 1100, height: 700 } });
  await page.clock.setFixedTime(new Date(NOW * 1000));
  await ready(page);

  await t.step('times in the news are those of the clock below the chart, on a daily chart too', async () => {
    t.equal(await page.evaluate(() => window.__chartwick.chart().tf), '1D', 'bars');
    await view(page, 'news', '.nw-row .nw-time:not(:empty)');
    const got = await page.evaluate(async () => {
      const { stories } = await (await fetch('/api/news/stories?limit=60')).json();
      const s = stories.find((x) => !x.dayOnly && document.querySelector(`[data-id="${CSS.escape(x.id)}"]`));
      return { shown: document.querySelector(`[data-id="${CSS.escape(s.id)}"] .nw-time`).textContent, here: new Date(s.time * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }), there: new Date(s.time * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'America/New_York' }) };
    });
    t.ok(got.here !== got.there, 'the browser of this test is not in New York');
    t.equal(got.shown, got.here, 'time of a story');
  });

  await t.step('a calendar that cannot be read again says so above what it had', async () => {
    await view(page, 'calendar', '.cal-row[data-id]');
    for (const [part, path] of [['economic', 'economic'], ['earnings', 'companies'], ['dividends', 'dividends']]) {
      await page.click(`.cal-parts [data-part="${part}"]`);
      await page.waitForSelector('.cal-row[data-id]');
      const url = new RegExp(`/api/calendar/${path}`);
      t.expected.push(/502/);
      await page.route(url, (r) => r.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"no answer"}' }));
      await page.click('.mk-top [data-tip="Load again"]');
      await until(page, () => /could not be/.test(document.querySelector('.cal > .mk-notice:not([hidden])')?.textContent ?? ''));
      t.ok((await page.locator('.cal-row[data-id]').count()) > 0, `${part}: what was known stays`);
      if (part === 'economic') await t.shot(page, 'calendar-failed');
      await page.unroute(url);
    }
  });

  await t.step('movers of another size: the old ones are pale until the new ones are there, also when none come', async () => {
    await view(page, 'movers', '.mv-row');
    const url = /\/api\/markets\/lists/;
    await page.route(url, (r) => r.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"no answer"}' }));
    await run(page, 'markets.floor', { floor: 5e10 });
    await until(page, told);
    t.ok(await page.locator('.mv-scroll.busy').count(), 'pale');
    await t.shot(page, 'movers-failed');
    await page.unroute(url);
    await run(page, 'markets.floor', { floor: 0 });
    await page.waitForSelector('.mv-scroll:not(.busy)');
    await until(page, () => !/could not be/.test(document.querySelector('.mk-page > .mk-notice').textContent));
  });

  await t.step('the screener with another order: pale as long as that order did not come', async () => {
    await view(page, 'screener', '.mk-row', 'stocks');
    const url = /\/api\/markets\/stocks/;
    await page.route(url, (r) => r.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"no answer"}' }));
    await run(page, 'markets.sort', { column: 'pct' });
    await until(page, told);
    t.ok(await page.locator('.mk-grid.busy').count(), 'pale');
    await page.unroute(url);
    await run(page, 'markets.sort', { column: 'cap' });
    await page.waitForSelector('.mk-grid:not(.busy)');
  });

  await t.step('back from a chart the screener is where it was, and asks only for what is there', async () => {
    await view(page, 'screener', '.mk-row', 'stocks');
    await scrollTo(page, '.mk-grid', 6000);
    const row = () => page.evaluate(() => { const g = document.querySelector('.mk-grid').getBoundingClientRect(); return document.elementFromPoint(g.left + 60, g.top + 90)?.closest('.mk-row')?.dataset.symbol; });
    await until(page, () => document.querySelector('.mk-row[aria-rowindex="165"]') && !document.querySelector('.mk-grid.busy'));
    const was = await row();
    await away(page);
    const asked = [];
    const hear = (r) => { const m = /\/api\/markets\/stocks\?.*offset=(\d+)/.exec(r.url()); if (m) asked.push(m[1]); };
    page.on('request', hear);
    await view(page, 'screener', '.mk-row', 'stocks');
    await back(page, '.mk-grid', 6000);
    t.equal(await row(), was, 'the row under the pointer');
    page.off('request', hear);
    t.equal(asked, ['100'], 'pages asked for');
    await t.shot(page, 'screener-back');
    await run(page, 'markets.sort', { column: 'pct' });
    await back(page, '.mk-grid', 0);
    await run(page, 'markets.sort', { column: 'cap' });
  });

  await t.step('so are the movers with their order, the world, the news and the watchlist table', async () => {
    await view(page, 'movers', '.mv-tr[data-group]');
    await page.click('.mv-th [data-col="count"] button');
    await view(page, 'movers', '.mv-th [data-col="count"][aria-sort]');
    const places = { movers: '.mv-scroll', world: '.wd-scroll', news: '.nw-scroll', list: '.wt-scroll' };
    const rows = { movers: '.mv-tr[data-group]', world: '.wd-tr[data-symbol]', news: '.nw-row', list: '.wt-row' };
    for (const [tab, sel] of Object.entries(places)) {
      await view(page, tab, rows[tab]);
      await until(page, (s) => { const e = document.querySelector(s); return e.scrollHeight > e.clientHeight + 40; }, sel);
      await scrollTo(page, sel, 40);
      t.equal(await top(page, sel), 40, `${tab} scrolls`);
    }
    for (const [tab, sel] of Object.entries(places)) {
      await away(page);
      await view(page, tab, rows[tab]);
      await back(page, sel, 40);
    }
    await view(page, 'movers', '.mv-th [data-col="count"][aria-sort]');
  });

  await t.step('right click on a condition has what one wants with it, and on a figure its value', async () => {
    await view(page, 'screener', '.mk-row', 'stocks');
    t.equal((await right(page, '.mk-bar [data-pill="sector"]')).slice(0, 2), ['Change…', 'Add condition'], 'a filter that is not set');
    await closeMenus(page);
    await run(page, 'markets.sector', { sector: 'tech' });
    await until(page, () => document.querySelector('[data-pill="sector"]').textContent.includes('Technology') && !document.querySelector('.mk-grid.busy'));
    t.equal(await right(page, '.mk-bar [data-pill="sector"]'), ['Change…', 'Add condition', 'Remove condition', 'Remove all conditions'], 'one that is');
    await t.shot(page, 'filter-menu');
    await pick(page, 'markets.filterOff');
    await until(page, () => !document.querySelector('[data-pill="sector"]').classList.contains('on') && !document.querySelector('.mk-grid.busy'));
    const cell = page.locator('.mk-row [data-col="pct"]').first();
    const value = await cell.textContent();
    const items = await right(page, '.mk-row [data-col="pct"]');
    t.ok(items.includes('Copy value') && items.includes('Condition on Chg %…'), items.join(' | '));
    await pick(page, 'details.copy');
    await until(page, async (v) => (await navigator.clipboard.readText()) === v, value);
  });

  await t.step('the yields keep the two terms and the years that were chosen', async () => {
    await view(page, 'yields', '.yld-tile');
    await page.click('.yld-chips [data-pair="1"]');
    await page.click('.yld-chips [data-years="5"]');
    await away(page);
    await view(page, 'yields', '.yld-tile');
    await page.waitForSelector('.yld-chips [data-pair="1"].on');
    await page.waitForSelector('.yld-chips [data-years="5"].on');
    await until(page, () => /[0-9]/.test(document.querySelector('.yld-now').textContent));
  });

  await t.step('the overview keeps its places while the lists come', async () => {
    const url = /\/api\/markets\/lists/;
    let answer = () => undefined;
    const held = new Promise((done) => (answer = done));
    await page.route(url, async (r) => { await held; await r.continue().catch(() => undefined); });
    await view(page, 'start', '.wd-soon');
    // The line that the table is being filled, once in its life, is above the page.
    const y = () => page.evaluate(() => Math.round(document.querySelector('.mk-page [data-part="calendar"]').getBoundingClientRect().top - document.querySelector('.mk-page-body').getBoundingClientRect().top));
    const before = await y();
    await t.shot(page, 'overview-waits');
    answer();
    await page.waitForSelector('.wd-start .mv-row');
    t.ok(Math.abs((await y()) - before) <= 8, `the calendar went from ${before} to ${await y()}`);
    await page.unroute(url);
  });

  await t.step('the calendar has the week, the day and the part one was at', async () => {
    await view(page, 'calendar', '.cal');
    await page.click('.cal-parts [data-part="dividends"]');
    await page.click('.cal-nav [data-act="next"]');
    await page.waitForSelector('.cal-days');
    const week = await page.textContent('.cal-week');
    await page.click('.cal-parts [data-part="economic"]');
    await page.waitForSelector('.cal-row[data-country]');
    // Four figures: a low window has not all of them.
    await page.setViewportSize({ width: 1100, height: 400 });
    await scrollTo(page, '.cal-scroll', 40);
    t.equal(await top(page, '.cal-scroll'), 40, 'the calendar scrolls');
    await away(page);
    await view(page, 'calendar', '.cal-row[data-country]');
    await back(page, '.cal-scroll', 40);
    await page.setViewportSize({ width: 1100, height: 700 });
    await page.click('.cal-parts [data-part="dividends"]');
    t.equal(await page.textContent('.cal-week'), week, 'week of the dividends');
    await page.click('.cal-nav [data-act="today"]');
  });

  await t.step('the name of the open page is whole, however much stands beside it', async () => {
    for (const [tab, wait] of [['world', '.wd-tr[data-symbol]'], ['calendar', '.cal'], ['yields', '.yld'], ['economy', '.mk-view'], ['graphs', '.gr'], ['list', '.wt-row']]) {
      await view(page, tab, wait);
      await until(page, () => (document.querySelector('.mk-status')?.textContent ?? '') !== '' || document.querySelector('.gr'));
      await drawn(page);
      await until(page, () => {
        const [all, one] = ['.mk-top .tabs', '.mk-top .tab.active'].map((s) => document.querySelector(s).getBoundingClientRect());
        return one.left >= all.left - 1 && one.right <= all.right + 1;
      });
    }
  });

  await t.step('while a list is on its way the page says so, and that it did not come', async () => {
    const url = /\/api\/markets\/(stocks|lists)/;
    let answer = () => undefined;
    let held = new Promise((done) => (answer = done));
    await page.route(url, async (r) => { await held; await r.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"no answer"}' }).catch(() => undefined); });
    for (const [tab, market] of [['screener', 'stocks'], ['heatmap', 'stocks'], ['movers', 'stocks']]) {
      held = new Promise((done) => (answer = done));
      await run(page, 'markets.close');
      await view(page, tab, '.mk-wait:not([hidden])', market);
      if (tab === 'heatmap') await t.shot(page, 'heatmap-waits');
      answer();
      await until(page, told);
      await page.waitForSelector('.mk-wait', { state: 'hidden' });
    }
    await page.unroute(url);
    // So does the place of a small chart.
    await view(page, 'screener', '.mk-row', 'stocks');
    const charts = /\/api\/(markets\/charts|bars)/;
    held = new Promise((done) => (answer = done));
    await page.route(charts, async (r) => { await held; await r.continue().catch(() => undefined); });
    await run(page, 'markets.charts');
    await page.waitForSelector('.mk-tile .mk-card-wait');
    answer();
    await page.waitForSelector('.mk-tile .mk-bars');
    await page.unroute(charts);
    await run(page, 'markets.charts');
  });
  await page.close();

  await t.step('what is not known yet, and what no source has answered, is not shown as nothing', async () => {
    const p = await t.open({ viewport: { width: 1100, height: 700 } });
    await p.clock.setFixedTime(new Date(NOW * 1000));
    let answer = () => undefined;
    const held = new Promise((done) => (answer = done));
    await p.route(/\/api\/news/, (r) => r.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"no answer"}' }));
    await p.route(/\/api\/stats/, async (r) => { await held; await r.continue().catch(() => undefined); });
    await ready(p);
    await view(p, 'start', '.wd-news');
    await until(p, () => /^No source answers/.test(document.querySelector('.wd-news').textContent));
    await view(p, 'world', '.wd-tr[data-symbol]');
    // The first row, the index of the large American companies: its price is there, the figures over weeks are not.
    const first = () => p.evaluate(() => Array.from(document.querySelectorAll('.wd-tr[data-symbol]')[0].querySelectorAll('.wd-cell.num'), (x) => x.textContent).join(' | '));
    await until(p, () => /[0-9]/.test(document.querySelector('.wd-tr[data-symbol] .wd-cell.num').textContent));
    t.ok(/…/.test(await first()) && !/—/.test(await first()), `on its way: ${await first()}`);
    answer();
    await until(p, () => !document.querySelector('.wd-tr[data-symbol]').textContent.includes('…'));
    await p.close();
  });

  await t.step('on a phone Back leads from the chart to the list it was opened from', async () => {
    const p = await t.open({ viewport: PHONE, touch: true });
    await p.clock.setFixedTime(new Date(NOW * 1000));
    await ready(p);
    const u = await hands(p);
    await view(p, 'movers', '.mv-row', 'stocks');
    await scrollTo(p, '.mv-scroll', 300);
    await run(p, 'markets.chart', { symbol: 'US:NVDA' });
    await p.waitForSelector('.mk-page', { state: 'detached' });
    await p.waitForTimeout(200);
    await u.back();
    await p.waitForSelector('.mk-page .mv-row');
    await back(p, '.mv-scroll', 300);
    await t.shot(p, 'phone-back-to-list');
    await p.waitForTimeout(200);
    await u.back();
    await p.waitForSelector('.mk-page', { state: 'detached' });
    t.ok(await p.locator('.shell').count(), 'the program is still there');
  });
}

/** The calendars of the market pages: the economy, reports, dividends and splits; reminders, and marks on the chart. */
import { readFileSync } from 'node:fs';
import { alertsNow, checks, plain, run, serverHelpers } from '../checks-panels.mjs';
import { PHONE, ready, until } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, copies, drawn, longPress, readMenu, rightClick } from '../menus.mjs';

// Wednesday, 9:00 in New York: figures of that day are out, others are still to come.
const NOW = Date.UTC(2026, 11, 16, 14, 0) / 1000;
export const serverArgs = ['-tick', '0', '-now', String(NOW)];

const NY = 'America/New_York';
const clockOf = (at, zone = NY) => new Date(at * 1000).toLocaleTimeString('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' });
const viewNow = () => window.__chartwick.store.get().prefs['calendar.view'] ?? null;
const setView = (page, v) => page.evaluate((x) => window.__chartwick.store.update((s) => { if (x) s.prefs['calendar.view'] = x; else delete s.prefs['calendar.view']; }), v);
const perShare = (v) => v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const chartsNow = () => window.__chartwick.workspace.places().map((c) => c.symbol);
const economicOn = () => window.__chartwick.chart().settings.get().events.economic;

export default async function calendars(t) {
  // Two tabs store the same layout: the second gets a conflict and takes the newer one.
  t.expected.push(/409/);
  /** The server's clock; one step puts it forward. */
  let clock = NOW;
  const start = async (options) => {
    const page = await t.open(options);
    await page.clock.setFixedTime(new Date(clock * 1000));
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:TEST'));
    await ready(page);
    await run(page, 'chart.zone', { zone: 'exchange' });
    return page;
  };
  const api = (page, path) => page.evaluate(async (p) => (await fetch(p)).json(), path);
  const part = async (page, id) => {
    await page.click(`.cal-part[data-part="${id}"]`);
    await page.waitForSelector('.cal-row:not(.cal-head), .cal-none');
    await page.waitForFunction(() => !/Loading|正在读取/.test(document.querySelector('.cal-list').textContent));
    await drawn(page);
  };
  const open = async (page) => {
    await run(page, 'markets.calendar');
    await page.waitForSelector('.cal-row[data-id]');
    await drawn(page);
  };
  const rows = (page) => page.locator('.cal-row[data-id]').evaluateAll((l) => l.map((r) => ({ id: r.dataset.id, country: r.dataset.country, level: Number(r.dataset.level), day: null, ...Object.fromEntries(['time', 'name', 'actual', 'forecast', 'previous'].map((c) => [c, r.querySelector(`.${c}`)?.textContent])) })));
  const pick = async (page, name, label, close = true) => {
    await page.click(`[data-pill="${name}"]`);
    await page.locator('.menu .menu-item', { hasText: label }).first().click();
    if (close) await closeMenus(page);
    await drawn(page);
  };

  const page = await start();
  await serverHelpers(page);

  await t.step('the week as the server has it, by day, from today on', async () => {
    await open(page);
    // Midnight in New York, the zone of the chart.
    const monday = Date.UTC(2026, 11, 14, 5) / 1000;
    const want = (await api(page, `/api/calendar/economic?from=${monday}&to=${monday + 7 * 86400 - 1}`)).events.filter((e) => e.level >= 2);
    const got = await rows(page);
    t.equal(got.map((r) => [r.id, r.time]), want.map((e) => [e.id, clockOf(e.at)]), 'rows');
    t.ok(got.length >= 4, `${got.length} rows`);
    t.equal(await page.locator('.cal-day').evaluateAll((l) => l.map((x) => x.dataset.day)), ['2026-12-16', '2026-12-17'], 'days');
    t.equal(await page.locator('.cal-day.today').innerText().then((x) => x.replace(/\s+/g, ' ')), 'Wednesday, Dec 16 today 1', 'today');
    const retail = got.find((r) => r.name.startsWith('Retail sales MoM'));
    const of = want.find((e) => e.id === retail.id);
    t.equal([retail.actual.replace(/[▲▼]/, ''), retail.forecast, retail.previous], [of.actual, of.forecast, of.previous].map((v) => `${v}%`), 'figures');
    t.equal(await page.locator('.cal-week').textContent(), 'Dec 14 – 20, 2026', 'the week');
    t.ok(/Fixture|Wallstreetcn/.test(await page.locator('.mk-count').textContent()), 'the source is not named');
    await t.shot(page, 'economic');
  });

  await t.step('filters: importance, country, topic, time zone; reset', async () => {
    await pick(page, 'level', 'All');
    const all = await rows(page);
    t.ok(all.some((r) => r.level === 1) && all.some((r) => r.name.includes('稀土出口配额')), 'low ones, and one without an English name');
    const claims = all.find((r) => r.name.startsWith('Initial jobless claims'));
    t.ok(/^\d{3}(\.\d)?K$/.test(claims.forecast), `ten thousands are not turned into thousands: ${claims.forecast}`);
    t.ok(/^-?[\d.]+B$/.test(all.find((r) => r.name.startsWith('Trade balance')).forecast), 'hundred millions of dollars');
    await t.shot(page, 'economic-all');
    await pick(page, 'level', 'High only');
    t.ok((await rows(page)).every((r) => r.level === 3), 'only high ones');
    await pick(page, 'level', 'All');
    await pick(page, 'countries', 'United States');
    t.ok((await rows(page)).every((r) => r.country === 'US') && (await rows(page)).length > 2, 'only the US');
    await pick(page, 'countries', 'Euro area');
    t.equal(Array.from(new Set((await rows(page)).map((r) => r.country))).sort(), ['EU', 'US'], 'two countries');
    await pick(page, 'countries', 'The major currencies');
    t.ok((await rows(page)).every((r) => r.country !== 'VN'), 'a preset');
    await pick(page, 'countries', 'The 20 largest economies');
    t.ok((await rows(page)).length > 3 && (await rows(page)).every((r) => r.country !== 'VN'), 'the other preset');
    await pick(page, 'topics', 'Jobs');
    t.ok((await rows(page)).every((r) => /jobless|payrolls|Unemployment/.test(r.name)), 'only jobs');
    await page.click('[data-act="reset"]');
    t.equal(await page.evaluate(viewNow).then((v) => [v.level, v.countries, v.topics]), [2, [], []], 'reset');
    await pick(page, 'zone', 'Shanghai', false);
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.cal-row .time')).some((x) => x.textContent === '21:30'));
    await pick(page, 'zone', 'As the chart', false);
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.cal-row .time')).some((x) => x.textContent === '08:30'));
  });

  await t.step('other weeks: beside, by date, and back', async () => {
    await page.click('[data-act="prev"]');
    await page.waitForFunction(() => document.querySelector('.cal-week').textContent === 'Dec 7 – 13, 2026' && document.querySelector('.cal-row[data-id]'));
    t.ok((await rows(page)).some((r) => r.name.startsWith('CPI YoY') && /%/.test(r.actual)), 'the CPI of the week before');
    await page.fill('[data-act="date"]', '2026-09-10');
    await page.press('[data-act="date"]', 'Enter');
    await page.waitForFunction(() => document.querySelector('.cal-week').textContent === 'Sep 7 – 13, 2026' && document.querySelector('.cal-row[data-id]'));
    await page.click('[data-act="today"]');
    await page.waitForFunction(() => document.querySelector('.cal-week').textContent === 'Dec 14 – 20, 2026' && document.querySelector('.cal-row[data-id]'));
  });

  await t.step('one day of the week, and the whole of it again', async () => {
    const all = (await rows(page)).length;
    const chip = page.locator('.cal-chip[data-id="day 2026-12-17"]');
    const n = Number(await chip.locator('i').innerText());
    await chip.click();
    await page.waitForFunction((k) => document.querySelectorAll('.cal-row[data-id]').length === k, n);
    t.ok(n > 0 && n < all, `${n} of ${all}`);
    t.equal(await page.locator('.cal-day').evaluateAll((l) => l.map((x) => x.dataset.day)), ['2026-12-17'], 'one day');
    await t.shot(page, 'economic-day');
    await page.click('.cal-chip[data-id="day "]');
    await page.waitForFunction((k) => document.querySelectorAll('.cal-row[data-id]').length === k, all);
  });

  await t.step('details of a figure: what it is, who publishes it, how it went before', async () => {
    await page.click('[data-act="prev"]');
    const cpi = page.locator('.cal-row[data-id]', { hasText: 'Core CPI YoY' });
    await cpi.click();
    await page.waitForFunction(() => /The last 1[0-9] releases/.test(document.querySelector('.cal-past')?.textContent ?? '') && !/Reading earlier/.test(document.querySelector('.cal-past').textContent), null, { timeout: 60_000 });
    const text = await page.locator('.cal-detail').innerText();
    for (const x of ['households pay', 'Bureau of Labor Statistics', 'Prices', 'Nov 2026']) t.ok(text.includes(x), `the details do not say "${x}"`);
    t.ok((await page.locator('.cal-past-list tbody tr').count()) >= 11, 'releases');
    const box = await page.locator('.cal-past .st-plot').boundingBox();
    await page.mouse.move(box.x + box.width * 0.5, box.y + 80);
    await page.waitForSelector('.cal-past .st-plot-tip:not([hidden])');
    await t.shot(page, 'detail');
    await cpi.click();
    await page.waitForSelector('.cal-detail', { state: 'detached' });
    await page.click('[data-act="today"]');
    await page.waitForFunction(() => document.querySelector('.cal-week').textContent === 'Dec 14 – 20, 2026' && document.querySelector('.cal-row[data-id]'));
  });

  await t.step('reports of the watchlist: to come, and what they were', async () => {
    await part(page, 'earnings');
    await until(page, () => !/read so far/.test(document.querySelector('.mk-count').textContent), null, { timeout: 60_000 });
    await drawn(page);
    const reply = await api(page, '/api/calendar/companies');
    const aapl = reply.companies.find((c) => c.symbol === 'US:AAPL');
    const next = page.locator('.cal-row[data-id="next US:AAPL"]');
    t.equal([await next.locator('.epsForecast').textContent(), await next.locator('.cal-guess:not(.filed)').count()], [aapl.next.forecast === undefined ? '—' : perShare(aapl.next.forecast), aapl.next.guessed ? 1 : 0], 'the next report');
    t.equal(await page.locator('.cal-row[data-id="next US:MSFT"] .cal-guess:not(.filed)').textContent(), 'estimated', 'a date nobody announced');
    t.equal(await page.locator('.cal-row[data-id="next US:MSFT"] .habit').textContent(), 'last ones: after the close', 'the hours of the reports before');
    await t.shot(page, 'earnings-next');
    await page.click('[data-side="past"]');
    await drawn(page);
    const last = aapl.reports.filter((e) => !e.expected && e.date <= '2026-12-16').sort((x, y) => (x.date < y.date ? 1 : -1))[0];
    const row = page.locator(`.cal-row[data-id="US:AAPL ${last.date}"]`);
    t.equal(await row.locator('.eps').textContent(), perShare(last.eps), 'EPS of the last report');
    const filed = page.locator('.cal-row[data-symbol="US:MSFT"] .filed').first();
    t.equal([await filed.textContent(), await row.locator('.filed').count()], ['16:05', 0], 'when the results were filed, where the SEC was asked');
    const dates = await page.locator('.cal-row[data-id]').evaluateAll((l) => l.map((r) => r.dataset.id.split(' ')[1]));
    t.ok(dates.length > 20 && dates.every((d, i) => i === 0 || d <= dates[i - 1]), 'not the newest first');
    await t.shot(page, 'earnings');
    const [one] = await page.evaluate(() => window.__chartwick.store.get().watchlists.map((w) => [w.id, w.name]));
    await pick(page, 'list', one[1], false);
    await page.waitForFunction((n) => document.querySelector('[data-pill="list"]').textContent.includes(n), one[1]);
    await pick(page, 'list', 'All watchlists', false);
  });

  await t.step('dividends of a week with what they pay a year', async () => {
    await part(page, 'dividends');
    const list = (await api(page, '/api/calendar/dividends?from=2026-12-14&to=2026-12-20')).list;
    t.equal(await page.locator('.cal-row[data-id]').count(), list.length, 'rows');
    t.ok((await page.locator('.mk-count').textContent()).startsWith(`${list.length} dividends · `), 'the count has no unit');
    const msft = list.find((d) => d.symbol === 'US:MSFT');
    if (msft.price) t.equal(await page.locator('.cal-row[data-symbol="US:MSFT"] .yield').textContent(), `${((msft.amount * msft.yearly * 100) / msft.price).toFixed(2)}%`, 'the yield');
    await t.shot(page, 'dividends');
    await page.fill('.cal-tools input[type="search"]', 'jpm');
    await page.waitForFunction(() => document.querySelectorAll('.cal-row[data-id]').length === 1);
    await page.fill('.cal-tools input[type="search"]', '');
    await page.waitForFunction((n) => document.querySelectorAll('.cal-row[data-id]').length === n, list.length);
    const large = list.filter((d) => (d.cap ?? 0) >= 1e12).length;
    t.ok(large > 0 && large < list.length, `${large} large ones`);
    await pick(page, 'cap', /≥ 1(\.0+)?T/, false);
    await page.waitForFunction((n) => document.querySelectorAll('.cal-row[data-id]').length === n, large);
    await page.click('[data-act="reset"]');
    await page.click('[data-act="mine"]');
    await drawn(page);
    const own = await page.evaluate(() => window.__chartwick.store.get().watchlists.flatMap((w) => w.sections.flatMap((s) => s.symbols.map((x) => x.symbol))));
    t.equal(await page.locator('.cal-row[data-id]').evaluateAll((l) => l.map((x) => x.dataset.symbol).sort()), list.map((d) => d.symbol).filter((s) => own.includes(s)).sort(), 'of the watchlists');
    await page.click('[data-act="reset"]');
  });

  await t.step('splits that were', async () => {
    await part(page, 'splits');
    await page.click('[data-side="past"]');
    await until(page, () => !/read so far/.test(document.querySelector('.mk-count').textContent), null, { timeout: 60_000 });
    t.ok(/^\d+:\d+$/.test(await page.locator('.cal-row[data-id] .ratio').first().textContent()), 'a ratio');
    await t.shot(page, 'splits');
    await part(page, 'economic');
  });

  // --- Menus ------------------------------------------------------------------

  /** With the calendar it had last */
  const reopen = async (p) => {
    await run(p, 'calendar.open', {});
    await p.waitForSelector('.cal-row[data-id]');
  };
  const reminders = async () => (await (await fetch('/api/alerts')).json()).alerts.filter((a) => a.conditions[0].left.type === 'time').map((a) => [a.symbol, a.name, a.message ?? '', a.conditions[0].right.at, a.enabled]);
  const minutes = { 'At that time': 0, '5 minutes before': 5, '15 minutes before': 15, '60 minutes before': 60, 'One day before': 1440, 公布时: 0, '提前 5 分钟': 5, '提前 15 分钟': 15, '提前 60 分钟': 60, 提前一天: 1440 };
  /** One is made, ticked in the menu, and taken back by the same entry. */
  const remindCheck = (at, symbol) => ({
    read: reminders,
    undo: false,
    want: (item, before, now) => {
      const made = now.find((a) => !before.some((b) => JSON.stringify(b) === JSON.stringify(a)));
      return now.length === before.length + 1 && made[0] === symbol && made[4] && at(item) === made[3];
    },
    after: async (p, _item, before) => {
      // On a phone the notices lie over the rows that are pressed next.
      await p.evaluate(() => document.querySelectorAll('.toast .toast-head .icon-btn').forEach((b) => b.click()));
      await p.evaluate(async (n) => {
        const list = (await (await fetch('/api/alerts')).json()).alerts.filter((a) => a.conditions[0].left.type === 'time');
        for (const a of list.slice(0, list.length - n)) await fetch(`/api/alerts/${a.id}`, { method: 'DELETE' });
      }, before.length);
      await until(p, async (n) => (await (await fetch('/api/alerts')).json()).alerts.filter((a) => a.conditions[0].left.type === 'time').length === n, before.length);
    },
  });
  const back = (read, more = {}) =>
    plain(read, {
      after: async (p, ...rest) => {
        t.ok((await p.locator('.cal').count()) === 0, 'the page is still open');
        await more.after?.(p, ...rest);
        await p.evaluate(() => window.__chartwick.workspace.setSymbol('US:TEST'));
        await ready(p);
        await reopen(p);
      },
    });
  const file = (name, want) => ({
    click: async (p, open, item) => {
      const [f] = await Promise.all([p.waitForEvent('download'), clickItem(p, open, item)]);
      t.ok(name.test(f.suggestedFilename()), f.suggestedFilename());
      await f.saveAs(`${t.out}/list.csv`);
      const lines = readFileSync(`${t.out}/list.csv`, 'utf8').trim().split('\r\n');
      t.ok(want(lines) && !/undefined|NaN|null/.test(lines.join()), lines.slice(0, 3).join(' / '));
    },
  });
  const calendarChecks = (eventAt, sheetRows) => ({
    ...checks,
    'calendar.details': plain(() => document.querySelectorAll('.cal-detail').length, { after: async (p) => { await p.locator('.cal-row.open').click(); await p.waitForSelector('.cal-detail', { state: 'detached' }); } }),
    'calendar.onChart': back(() => { const c = window.__chartwick.chart(); return [document.querySelector('.cal') === null, c.visibleTimeRange()?.from]; }),
    'calendar.remind': remindCheck((item) => eventAt() - minutes[item.label] * 60, 'US:TEST'),
    'calendar.copy': copies((text) => text.includes(' · ') && !/undefined|null/.test(text)),
    'calendar.copyAll': copies((text) => text.split('\n').length === sheetRows() + 1),
    'calendar.only': plain(viewNow, { after: async (p) => { await setView(p, { level: 1 }); await drawn(p); } }),
    'calendar.level': plain(viewNow, { radio: true, after: async (p) => { await setView(p, { level: 1 }); await drawn(p); } }),
    'calendar.reset': plain(viewNow, { before: async (p) => { await setView(p, { level: 1, countries: ['US'] }); await drawn(p); }, after: async (p) => { await setView(p, { level: 1 }); await drawn(p); } }),
    'calendar.export': file(/^(economic-calendar|dividends|expected-earnings|earnings|splits)-?[\d-]*\.csv$/, (lines) => lines.length === sheetRows() + 1),
    'markets.refresh': { click: (p, open, item) => Promise.all([p.waitForResponse((r) => r.url().includes('/api/calendar/')), clickItem(p, open, item)]) },
    'markets.chart': back(chartsNow),
    'markets.newCell': back(() => window.__chartwick.workspace.count, { after: (p) => run(p, 'layout.single') }),
    'symbol.info': { after: async (p) => { await p.waitForSelector('.dialog'); await p.keyboard.press('Escape'); await p.waitForSelector('.dialog', { state: 'detached' }); } },
    'alert.create': { after: async (p) => { await p.waitForSelector('.alert-dialog'); await p.keyboard.press('Escape'); await p.waitForSelector('.alert-dialog', { state: 'detached' }); } },
    'symbol.copy': copies((text) => /^[A-Z]+:[A-Z.-]+$/.test(text)),
  });
  const seen = { clicked: [], disabled: [], failures: [] };
  const middle = async (p, selector) => {
    const el = p.locator(selector).first();
    // A list drawn anew at this very moment has no box.
    for (let b = null; ; ) {
      await el.scrollIntoViewIfNeeded();
      if ((b = await el.boundingBox())) return { x: b.x + Math.min(b.width / 2, 300), y: b.y + b.height / 2 };
    }
  };
  let eventAt = 0;
  const count = { n: 0 };
  const list = calendarChecks(() => eventAt, () => count.n);
  const timeOf = async (p, id) => (await api(p, `/api/calendar/economic?from=${NOW - 8 * 86400}&to=${NOW + 8 * 86400}`)).events.find((e) => e.id === id).at;

  await t.step('menu of a figure: every entry, for one that is out and one to come', async () => {
    await open(page);
    await setView(page, { level: 1 });
    await drawn(page);
    const to = page.locator('.cal-row[data-id]:not(.past)', { hasText: 'Central bank policy rate' });
    const id = await to.getAttribute('data-id');
    eventAt = await timeOf(page, id);
    const at = (sel) => async () => rightClick(page, await middle(page, sel));
    await clickEvery(t, page, 'figure to come', at(`.cal-row[data-id="${id}"]`), list, seen);
    await clickEvery(t, page, 'figure that is out', at('.cal-row.past[data-id]'), list, seen);
    await t.shot(page, 'after-menus');
    count.n = await page.locator('.cal-row[data-id]').count();
    await clickEvery(t, page, 'list', at('.cal-day'), list, seen);
  });

  await t.step('a reminder: ticked in the menu, fires at its time', async () => {
    await open(page);
    const row = page.locator('.cal-row[data-id]:not(.past)', { hasText: 'Central bank policy rate' });
    const id = await row.getAttribute('data-id');
    const menu = async () => rightClick(page, await middle(page, `.cal-row[data-id="${id}"]`));
    const entry = async () => (await readMenu(page, menu)).find((x) => x.id === 'calendar.remind' && x.label === '15 minutes before');
    const before = (await page.evaluate(reminders)).length;
    await clickItem(page, menu, await entry());
    await page.waitForSelector('.toast');
    await t.shot(page, 'reminder');
    t.equal((await entry()).checked, 'true', 'the tick');
    await closeMenus(page);
    const made = (await page.evaluate(reminders))[0];
    t.equal(made.slice(0, 2), ['US:TEST', 'United Kingdom · Central bank policy rate'], 'the alert');
    t.ok(/^Forecast 4% · Previous 4%$/.test(made[2]), made[2]);
    await clickItem(page, menu, await entry());
    await until(page, async (n) => (await (await fetch('/api/alerts')).json()).alerts.filter((a) => a.conditions[0].left.type === 'time').length === n, before);
    // And once more, by the button in the details.
    await row.click();
    await page.click('.cal-detail [data-act="remind"]');
    await page.locator('.menu .menu-item', { hasText: 'At that time' }).click();
    const all = await until(page, async () => { const l = (await (await fetch('/api/alerts')).json()).alerts.filter((a) => a.conditions[0].left.type === 'time' && a.enabled); return l.length > 0 && l; });
    await row.click();
    const { now } = await fetch(`${t.server.url}/__fixture/clock`, { method: 'POST', body: JSON.stringify({ advance: all[0].conditions[0].right.at - NOW + 60 }) }).then((r) => r.json());
    await until(page, async (alert) => (await (await fetch('/api/alerts/log')).json()).entries.some((e) => e.alertId === alert), all[0].id, { timeout: 20_000 });
    clock = now;
    await page.clock.setFixedTime(new Date(now * 1000));
    await run(page, 'markets.refresh');
    await page.waitForFunction((i) => document.querySelector(`.cal-row[data-id="${i}"] .actual`)?.textContent === '4%', id, { timeout: 20_000 });
    t.ok(await page.locator(`.cal-row[data-id="${id}"]`).evaluate((r) => r.classList.contains('past')), 'the figure after its time');
  });

  await t.step('menu of a company: every entry', async () => {
    await setView(page, null);
    await open(page);
    await part(page, 'dividends');
    const at = (sel) => async () => {
      if ((await page.locator('.cal').count()) === 0) await reopen(page);
      return rightClick(page, await middle(page, sel));
    };
    // The server of the tests lets it go ex-dividend in two days; 9:00 in New York.
    const ex = Math.floor(clock / 86400) * 86400 + 2 * 86400 + 14 * 3600;
    const days = { 'That day, before the open': 0, 'The day before': 1, 'A week before': 7 };
    const companyChecks = { ...list, 'calendar.remind': remindCheck((item) => ex - days[item.label] * 86400, 'US:LTCX') };
    await clickEvery(t, page, 'dividend', at('.cal-row[data-symbol="US:LTCX"]'), companyChecks, seen);
    count.n = await page.locator('.cal-row[data-id]').count();
    await clickEvery(t, page, 'dividends', at('.cal-day'), companyChecks, seen, ['calendar.copyAll', 'calendar.export']);
    await part(page, 'earnings');
    // It is where it was left: at those that were.
    await page.click('[data-side="next"]');
    await clickEvery(t, page, 'report', at('.cal-row[data-id="next US:AAPL"]'), companyChecks, seen, ['calendar.copy']);
    count.n = await page.locator('.cal-row[data-id]').count();
    await clickEvery(t, page, 'reports', at('.cal-day'), companyChecks, seen, ['calendar.copyAll', 'calendar.export']);
    await part(page, 'economic');
    t.equal(seen.failures, [], 'entries of the menus');
  });
  console.log(`    ${seen.clicked.length} entries clicked`);

  await t.step('the first reading of the dividends: each day as it arrives, in its place; one that breaks off shows none', async () => {
    const p = await start();
    let days = 0;
    let asked = 0;
    await p.route('**/api/calendar/dividends?*', async (route) => {
      asked++;
      const got = await route.fetch();
      const all = await got.json();
      const some = Array.from(new Set(all.list.map((d) => d.ex))).sort().slice(0, days);
      const json = days < 0 ? { ...all, state: 'unavailable', next: clock + 600, asOf: undefined, list: [] } : { ...all, more: days < 9, list: days < 9 ? all.list.filter((d) => some.includes(d.ex)) : all.list };
      await route.fulfill({ response: got, json });
    });
    await run(p, 'markets.calendar');
    await p.waitForSelector('.cal-part[data-part="dividends"]');
    await p.click('.cal-part[data-part="dividends"]');
    await p.waitForFunction(() => document.querySelector('.cal-list').textContent.includes('Loading'));
    const shown = () => p.evaluate(() => Array.from(document.querySelectorAll('.cal-day'), (d) => [d.dataset.day, Math.round(d.getBoundingClientRect().top)]));
    const more = async (n) => {
      days = n;
      await run(p, 'markets.refresh');
      await p.waitForFunction((k) => document.querySelectorAll('.cal-day').length === k, n);
      return shown();
    };
    const first = await more(1);
    t.ok((await p.locator('.mk-count').textContent()).includes('on its way'), await p.locator('.mk-count').textContent());
    await t.shot(p, 'dividends-first-day');
    const second = await more(2);
    t.equal(second[0], first[0], 'the first day moved when the second came');
    const before = asked;
    days = 9;
    // Nobody presses anything: it asks again by itself while there is more. The clock of the page stands, its timers do not.
    await p.waitForFunction(() => !document.querySelector('.mk-count').textContent.includes('on its way'), null, { timeout: 15_000 });
    t.ok(asked > before, 'it did not ask again');
    t.equal((await shown()).slice(0, 2), second, 'the days that were there');
    days = -1;
    await run(p, 'markets.refresh');
    await p.locator('.cal .mk-notice').waitFor();
    t.equal([await p.locator('.cal-list').innerText(), await p.locator('.mk-count').textContent()], ['', ''], 'a reading that broke off is not a week without dividends');
    await t.shot(p, 'dividends-broken-off');
    await p.context().close();
  });

  await t.step('a source that is silent: said, with the age of what is shown; the other source', async () => {
    const p = await start();
    let change = (r) => ({ ...r, state: 'unavailable', next: clock + 600 });
    await p.route('**/api/calendar/economic?*', async (route) => {
      const got = await route.fetch();
      await route.fulfill({ response: got, json: change(await got.json()) });
    });
    await open(p);
    await p.locator('.cal .mk-notice', { hasText: 'does not answer. What is shown is from' }).waitFor();
    change = (r) => ({ ...r, events: [], state: 'unavailable', next: clock + 600 });
    await run(p, 'markets.refresh');
    await p.locator('.cal .mk-notice', { hasText: `The next try is at ${clockOf(clock + 600)}` }).waitFor();
    t.equal([await p.locator('.cal-list').innerText(), await p.locator('.mk-count').textContent()], ['', ''], 'nothing known is not a week without figures');
    await t.shot(p, 'silent');
    change = (r) => ({ ...r, source: 'ForexFactory', events: r.events.map(({ actual, ...e }) => e) });
    await run(p, 'markets.refresh');
    await p.locator('.cal .mk-notice', { hasText: 'From ForexFactory' }).waitFor();
    t.ok((await p.locator('.mk-count').textContent()).includes('ForexFactory'), 'the source in the status');
    await p.context().close();
  });

  await t.step('phone, Chinese: every calendar, no scrolling sideways, menus by long press', async () => {
    const phone = await start({ viewport: PHONE, touch: true, lang: 'zh-CN' });
    await run(phone, 'markets.calendar');
    await phone.waitForSelector('.cal-row[data-id]');
    const wide = () => phone.evaluate(() => [document.documentElement.scrollWidth, document.querySelector('.cal-scroll').scrollWidth - document.querySelector('.cal-scroll').clientWidth]);
    t.ok((await phone.locator('.cal-list').innerText()).includes('零售销售环比'), 'the names of the source');
    await t.shot(phone, 'phone-economic');
    t.equal(await wide(), [390, 0], 'as wide as the screen');
    // The week and the first filter are in sight, and the tab that is open.
    const seenAt = await phone.evaluate(() => ['.mk-page .tab.active', '.cal-nav [data-act="next"]', '.cal-date', '[data-pill="level"]'].map((s) => { const b = document.querySelector(s).getBoundingClientRect(); return document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)?.closest(s) !== null && b.right <= 390; }));
    t.equal(seenAt, [true, true, true, true], 'the tab, the week and the filters');
    await phone.locator('[data-pill="level"]').tap();
    await phone.locator('.menu-sheet .menu-item', { hasText: '全部' }).first().tap();
    await phone.waitForFunction(() => /贸易帐/.test(document.querySelector('.cal-list').innerText));
    await closeMenus(phone);
    await setView(phone, null);
    await phone.waitForFunction(() => !/贸易帐/.test(document.querySelector('.cal-list').innerText));
    await phone.locator('.cal-row[data-id].past').first().tap();
    await phone.waitForSelector('.cal-past .st-plot');
    await t.shot(phone, 'phone-detail');
    t.equal(await wide(), [390, 0], 'the details');
    await phone.locator('.cal-row[data-id].open').tap();
    const pressed = { clicked: [], disabled: [], failures: [] };
    const press = (sel) => async () => {
      if ((await phone.locator('.cal').count()) === 0) await reopen(phone);
      return longPress(phone, await middle(phone, sel));
    };
    const to = phone.locator('.cal-row[data-id]:not(.past)', { hasText: '首次申请失业救济人数' });
    const id = await to.getAttribute('data-id');
    eventAt = await timeOf(phone, id);
    await clickEvery(t, phone, 'by long press', press(`.cal-row[data-id="${id}"]`), { ...list, 'calendar.copy': copies((text) => text.includes('预测值')) }, pressed);
    await setView(phone, null);
    for (const [id2, name] of [['dividends', '摩根大通'], ['earnings', '推算'], ['splits', '拆股']]) {
      await part(phone, id2);
      await until(phone, () => !/已读取/.test(document.querySelector('.mk-count').textContent), null, { timeout: 60_000 });
      await drawn(phone);
      t.ok((await phone.locator('.cal').innerText()).includes(name), `${id2}: no ${name}`);
      t.equal(await wide(), [390, 0], id2);
      await t.shot(phone, `phone-${id2}`);
    }
    await longPress(phone, await middle(phone, '.cal-row[data-id]'));
    await phone.waitForSelector('.menu-item[data-item="symbol.copy"]');
    await closeMenus(phone);
    t.equal(pressed.failures, [], 'entries of the menu');
  });

  await t.step('light, Chinese', async () => {
    const light = await start({ theme: 'light', lang: 'zh-CN' });
    await run(light, 'markets.calendar');
    await light.waitForSelector('.cal-row[data-id]');
    await t.shot(light, 'light');
    await light.locator('.cal-row[data-id].past').first().click();
    await light.waitForSelector('.cal-past .st-plot');
    await light.waitForTimeout(500);
    await t.shot(light, 'light-detail');
    await part(light, 'dividends');
    await t.shot(light, 'light-dividends');
  });
}

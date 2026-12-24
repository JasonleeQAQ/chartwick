/** Alerts on what a company is worth and reports: the editor, the ways to them, and that they tell. */
import { run, serverHelpers } from '../checks-panels.mjs';
import { PHONE, ready, until } from '../lib.mjs';
import { clickEvery, closeMenus, drawn, longPress } from '../menus.mjs';

// Tuesday, 10:00 in New York: a price that is set is a regular one. The made-up companies report on Thursday, the 28th.
const NOW = Date.UTC(2027, 0, 26, 15, 0) / 1000;
export const serverArgs = ['-tick', '0', '-now', String(NOW)];

const alertsNow = async () => (await (await fetch('/api/alerts')).json()).alerts;
const companiesNow = async () => (await (await fetch('/api/alerts')).json()).alerts.filter((a) => a.type === 'company').map((a) => [a.symbol, a.trigger, a.conditions[0]]);
const known = (page, symbol) => page.evaluate(async (s) => (await fetch(`/api/alerts/figures?symbol=${s}`)).json(), symbol);

export default async function figuresSpec(t) {
  const post = (path, body) => fetch(`${t.server.url}${path}`, { method: 'POST', body: JSON.stringify(body) }).then(async (r) => { if (!r.ok) throw new Error(`${path}: ${await r.text()}`); return r.json().catch(() => null); });
  const pages = new Set();
  let clock = NOW;
  const forward = async (seconds) => {
    ({ now: clock } = await post('/__fixture/clock', { advance: seconds }));
    for (const p of pages) if (!p.isClosed()) await p.clock.setFixedTime(new Date(clock * 1000));
  };
  const start = async (options) => {
    const page = await t.open(options);
    pages.add(page);
    await page.clock.setFixedTime(new Date(clock * 1000));
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:AAPL'));
    await ready(page);
    return page;
  };
  const field = (p, name) => p.locator(`.alert-dialog [data-f="${name}"]`);
  const said = (p) => p.locator('.alert-dialog [data-hint="company"]').textContent();
  /** The lines say something, and are no longer about being read. */
  const told = (p, text) => until(p, (x) => { const s = document.querySelector('.alert-dialog [data-hint="company"]')?.textContent ?? ''; return !/Reading|正在读取/.test(s) && s.includes(x) ? s : ''; }, text, { timeout: 60_000 });
  const save = async (p) => { await p.click('.alert-dialog button[type="submit"]'); await p.waitForSelector('.alert-dialog', { state: 'detached' }); };
  const show = (p, panel) => p.evaluate((x) => window.__chartwick.panels.open(x), panel);
  const cancel = async (p) => { await p.keyboard.press('Escape'); await p.waitForSelector('.alert-dialog', { state: 'detached' }); };
  const drop = (p) =>
    p.evaluate(async () => {
      document.querySelectorAll('.toast .toast-head .icon-btn').forEach((b) => b.click());
      const { alerts } = await (await fetch('/api/alerts')).json();
      for (const a of alerts.filter((x) => x.type === 'company')) await (await fetch(`/api/alerts/${a.id}`, { method: 'DELETE' })).text();
    });
  const logged = (p, text) => until(p, async (x) => (await (await fetch('/api/alerts/log')).json()).entries.find((e) => e.message.includes(x)), text, { timeout: 60_000 });

  // About what the table has, wherever the made-up bars have gone: too far apart, a price is not believed before the table is read again.
  for (const [symbol, price] of [['US:AAPL', 260], ['US:META', 55]]) await post('/__fixture/price', { symbol, price });
  const page = await start();
  await serverHelpers(page);
  await run(page, 'alert.create', { symbol: 'US:SPY', price: 123 });
  await page.waitForSelector('.alert-dialog');
  await save(page);
  const others = JSON.stringify((await page.evaluate(alertsNow)).filter((a) => a.type !== 'company'));

  await t.step('the editor: which figure, what it is now, and in which unit it is typed', async () => {
    // AAPL loses money in these figures; META does not.
    await run(page, 'alert.create', { symbol: 'US:META' });
    await page.waitForSelector('.alert-dialog');
    await field(page, 'c0.left').selectOption('figure');
    await told(page, 'META now: ');
    const now = await known(page, 'US:META');
    t.ok(now.covered && now.figures.pe.value > 0, JSON.stringify(now.figures.pe));
    await until(page, () => document.querySelector('.alert-dialog [data-f="c0.right.value"]').value !== '');
    t.equal(await field(page, 'c0.right.value').inputValue(), String(Number(now.figures.pe.value.toPrecision(3))), 'the P/E of now is filled in');
    t.equal(await field(page, 'tf').count(), 0, 'no interval');
    t.equal(await field(page, 'session').count(), 0, 'no hours');
    t.equal(await field(page, 'add').count(), 0, 'no second condition');
    await t.shot(page, 'editor-pe');
    await field(page, 'c0.figure').selectOption('cap');
    await until(page, () => document.querySelector('.alert-dialog [data-f="c0.right.value"]').value !== '');
    const cap = Number(await field(page, 'c0.right.value').inputValue());
    t.ok(Math.abs(cap * 1e9 / now.figures.cap.value - 1) < 0.01, `${cap} billion for ${now.figures.cap.value}`);
    for (const [figure, label] of [['earnYield', 'Earnings yield'], ['buyYield', 'Buyback yield']]) {
      await field(page, 'c0.figure').selectOption({ label });
      await told(page, 'META now: ');
      const is = now.figures[figure];
      t.ok((await said(page)).includes(`META now: ${is.value.toFixed(2)}%`), `${figure}: ${JSON.stringify(is)}: ${await said(page)}`);
      if (figure === 'earnYield') t.ok(Math.abs(is.value * now.figures.pe.value - 100) < 1, `${is.value}% at a P/E of ${now.figures.pe.value}`);
      await t.shot(page, `editor-${figure}`);
    }
    // These made-up companies tell nothing of goodwill: no figure, rather than one that is too low.
    await field(page, 'c0.figure').selectOption({ label: 'P/TB' });
    await told(page, 'META has no such figure now');
    t.equal(now.figures.ptb.why, 'blank', JSON.stringify(now.figures.ptb));
    await field(page, 'c0.figure').selectOption({ label: 'ROE' });
    t.equal(await field(page, 'c0.period').inputValue(), 'roe.t', 'of twelve months');
    await field(page, 'c0.period').selectOption('roe.y');
    await told(page, 'META now: ');
    await t.shot(page, 'editor-roe');
    await page.click('.alert-dialog [data-f="placeholder"]');
    t.equal(await page.locator('.menu [data-item^="figure."]').count(), 8, 'placeholders of a figure');
    await closeMenus(page);
    await field(page, 'c0.right.value').fill('');
    await page.click('.alert-dialog button[type="submit"]');
    await page.locator('.alert-dialog .form-error:not([hidden])').waitFor();
    await cancel(page);
  });

  await t.step('a P/E that falls below a level tells, with the price and where it is from', async () => {
    const now = await known(page, 'US:META');
    await run(page, 'alert.create', { symbol: 'US:META', company: { type: 'figure', figure: 'pe' } });
    await page.waitForSelector('.alert-dialog');
    await told(page, 'META now: ');
    await field(page, 'c0.op').selectOption('crossing_down');
    const level = Number((now.figures.pe.value * 0.95).toFixed(2));
    await field(page, 'c0.right.value').fill(String(level));
    await field(page, 'trigger').selectOption('every');
    await save(page);
    t.equal(await page.evaluate(companiesNow), [['US:META', 'every', { left: { type: 'figure', figure: 'pe' }, op: 'crossing_down', right: { type: 'value', value: level } }]], 'the alert');
    await show(page, 'alerts');
    await page.locator('.alert-summary', { hasText: 'P/E Crossing Down' }).waitFor();
    await t.shot(page, 'list');
    await forward(310);
    await post('/__fixture/price', { symbol: 'US:META', price: Number((now.price * 0.9).toFixed(2)) });
    const e = await logged(page, 'META P/E');
    t.ok(/^META P\/E [\d.]+, crossing down [\d.]+ \(price [\d.]+; to \d{4}-\d\d-\d\d; SEC, Sina\)$/.test(e.message), e.message);
    await page.locator('.toast', { hasText: 'META P/E' }).waitFor();
    await t.shot(page, 'told');
    await page.locator('.alert-tabs [data-tab="log"]').click();
    await page.locator('[data-panel="alerts"] [data-log]', { hasText: 'META P/E' }).waitFor();
    t.equal(await page.locator('[data-panel="alerts"] [data-log]', { hasText: 'META P/E' }).locator('.alert-meta', { hasText: 'Level' }).count(), 0, 'no raw values');
    await t.shot(page, 'log');
    await page.locator('.alert-tabs [data-tab="list"]').click();
    await drop(page);
  });

  await t.step('reports: the forecast, none for revenue, and one that says there is none yet', async () => {
    await run(page, 'alert.create', { symbol: 'US:AAPL', company: { type: 'report', figure: 'eps' } });
    await page.waitForSelector('.alert-dialog');
    t.ok(/Last report, 2026-10-28: \$.*Next report: .*2027-01-28, forecast \$/.test(await told(page, 'Next report')), await said(page));
    t.equal(await field(page, 'c0.right').inputValue(), 'forecast', 'against the forecast');
    await t.shot(page, 'editor-eps');
    await save(page);
    await run(page, 'alert.create', { symbol: 'US:AAPL', company: { type: 'report', figure: 'eps' } });
    await field(page, 'c0.op').selectOption('less');
    await save(page);
    await run(page, 'alert.create', { symbol: 'US:AAPL', company: { type: 'report', figure: 'eps' } });
    await field(page, 'c0.right').selectOption('value');
    await field(page, 'c0.right.value').fill('0.01');
    await save(page);
    await run(page, 'alert.create', { symbol: 'US:AAPL', company: { type: 'report', figure: 'revenue' } });
    await told(page, 'Nobody publishes revenue forecasts');
    t.ok(await field(page, 'c0.right').locator('option[value="forecast"]').evaluate((o) => o.disabled), 'no forecast to choose');
    await t.shot(page, 'editor-revenue');
    await cancel(page);
    await run(page, 'alert.create', { symbol: 'US:MSFT', company: { type: 'report', figure: 'eps' } });
    await told(page, 'No forecast for the next report is known yet');
    await t.shot(page, 'editor-no-forecast');
    await save(page);
    await show(page, 'alerts');
    await page.locator('.alert-card [data-hinted]', { hasText: 'No forecast for the next report of MSFT' }).waitFor({ timeout: 40_000 });
    await t.shot(page, 'list-hint');
    // Past the day of the report. The first look has it read, the next one, five minutes later, tells.
    await forward(3 * 86_400);
    await until(page, async () => (await (await fetch('/api/alerts/figures?symbol=US:AAPL')).json()).eps?.date === '2027-01-28', undefined, { timeout: 40_000 });
    await forward(310);
    const e = await logged(page, 'AAPL reported EPS');
    t.ok(/^AAPL reported EPS [\d.]+ for Dec 2026/.test(e.message) && /forecast/.test(e.message) && /\(Nasdaq\)$/.test(e.message), e.message);
    const { eps } = await known(page, 'US:AAPL');
    t.equal(eps.date, '2027-01-28', 'the report of now');
    const want = 1 + Number(eps.value !== eps.forecast);
    const count = async (n) => { const m = (await (await fetch('/api/alerts/log')).json()).entries.map((x) => x.message).filter((x) => x.includes('AAPL reported EPS')); return m.length === n ? m : null; };
    const messages = await until(page, count, want, { timeout: 40_000 });
    console.log(`    ${messages.join('\n    ')}`);
    t.ok(messages.some((m) => m.includes(', above 0.01; the forecast was')), 'against a number');
    if (want === 2) t.ok(messages.some((m) => m.includes(`: ${eps.value > eps.forecast ? 'above' : 'below'} the forecast of ${eps.forecast}`)), 'against the forecast');
    await t.shot(page, 'reported');
    await drop(page);
  });

  await t.step('the ways to them: details, statements, screener, table and list', async () => {
    const seen = { clicked: [], disabled: [], failures: [] };
    const right = (sel, text) => async () => {
      await page.locator(sel, text ? { hasText: text } : {}).first().click({ button: 'right' });
      await page.waitForSelector('.menu-pop');
    };
    /** Each entry for an alert on a company opens the editor with its figure. */
    const ways = async (name, open, figures) => {
      const got = [];
      const own = { before: async () => undefined, after: async (p) => {
        await p.waitForSelector('.alert-dialog [data-f="c0.left"]');
        got.push(await p.evaluate(() => [document.querySelector('[data-f="c0.left"]').value, document.querySelector('[data-f="c0.figure"]')?.value ?? '', document.querySelector('[data-f="target"]').value === '' ? '' : 'list'].filter(Boolean).join(' ')));
        await cancel(p); // that of the details stays open below it
      } };
      await clickEvery(t, page, name, open, { 'alert.create': own }, seen, (x) => x.id === 'alert.create' && /^Alert (when (?!.* at )|on a figure|for the whole list)/.test(x.label));
      t.equal(got, figures, name);
    };
    await run(page, 'details.enlarge', { symbol: 'US:AAPL', block: 'financials', sheet: 'ratios' });
    await until(page, () => document.querySelector('.dialog .dt-valuation')?.textContent.includes('Price to sales'), undefined, { timeout: 40_000 });
    await right('.dialog .dt-valuation .dt-line', 'Price to sales')();
    await t.shot(page, 'menu-details');
    await closeMenus(page);
    await ways('P/S', right('.dialog .dt-valuation .dt-line', 'Price to sales'), ['figure ps']);
    await ways('enterprise value', right('.dialog .dt-valuation .dt-line', 'Enterprise value'), ['figure ev']);
    await ways('a row of a statement', right('.dialog .dt-statement th[scope="row"]'), ['figure grossM.q']);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.dialog', { state: 'detached' });

    await run(page, 'markets.view', { tab: 'screener' });
    await page.waitForSelector('.mk-row [data-col="pe"]', { timeout: 60_000 });
    await ways('a P/E of the screener', right('.mk-row [data-col="pe"]'), ['figure pe']);
    await ways('a price of the screener', right('.mk-row [data-col="price"]'), ['figure pe']);
    await run(page, 'markets.close');

    await page.evaluate(() => window.__chartwick.store.update((s) => { s.prefs['watch.view'] = { ...s.prefs['watch.view'], cols: ['last', 'cap'] }; }));
    await show(page, 'watchlist');
    await page.waitForSelector('.wl-row[data-symbol="US:AAPL"] .wl-fig');
    await right('.wl-row[data-symbol="US:AAPL"] .wl-fig')();
    await t.shot(page, 'menu-watchlist');
    await closeMenus(page);
    await ways('a market value of the list', right('.wl-row[data-symbol="US:AAPL"] .wl-fig'), ['figure cap']);
    await ways('the head of the column', right('.wl-head:has([data-order="cap"])'), ['figure cap list']);
    await run(page, 'markets.list');
    await page.waitForSelector('.wt-row[data-symbol="US:AAPL"]');
    await run(page, 'watchTable.tab', { tab: 'financials' });
    await page.waitForSelector('.wt-row[data-symbol="US:AAPL"] [data-col="pe"]');
    await ways('a P/E of the table', right('.wt-row[data-symbol="US:AAPL"] [data-col="pe"]'), ['figure pe']);
    await ways('a column of the table', right('.wt-head [data-col="revenue"]'), ['figure revenue.t list']);
    await run(page, 'markets.close');
    t.equal([seen.failures, seen.disabled], [[], []], 'entries of the menus');
    console.log(`    ${seen.clicked.length} entries pressed`);
  });

  await t.step('one for a whole list, its number typed; the other alerts are as they were', async () => {
    const list = await page.evaluate(() => window.__chartwick.store.get().activeWatchlist);
    await run(page, 'alert.create', { watchlist: list, company: { type: 'figure', figure: 'divYield' } });
    await page.waitForSelector('.alert-dialog');
    await told(page, 'Each US stock of the list');
    t.equal(await field(page, 'c0.right.value').inputValue(), '', 'no number of one stock');
    await field(page, 'c0.op').selectOption('greater');
    await field(page, 'c0.right.value').fill('99');
    await t.shot(page, 'editor-list');
    await save(page);
    t.equal((await page.evaluate(companiesNow)).map((a) => a[2].right.value), [99], 'the alert');
    await drop(page);
    t.equal(JSON.stringify((await page.evaluate(alertsNow)).filter((a) => a.type !== 'company')), others, 'the other alerts');
  });

  await t.step('phone, Chinese: the editor as wide as the screen, the menu by long press', async () => {
    const phone = await start({ viewport: PHONE, touch: true, lang: 'zh-CN' });
    await serverHelpers(phone);
    await run(phone, 'alert.create', { symbol: 'US:AAPL', company: { type: 'figure', figure: 'cap' } });
    await phone.waitForSelector('.alert-dialog');
    await told(phone, 'AAPL 现在');
    t.ok((await said(phone)).includes('亿美元'), await said(phone));
    const wide = () => phone.evaluate(() => { const e = document.querySelector('.alert-dialog .dialog-body'); return [document.documentElement.scrollWidth, e.scrollWidth - e.clientWidth]; });
    t.equal(await wide(), [390, 0], 'no scrolling sideways');
    await t.shot(phone, 'phone-cap');
    await field(phone, 'c0.figure').selectOption('buyYield');
    await told(phone, 'AAPL 现在');
    t.equal(await wide(), [390, 0], 'with a yield');
    await t.shot(phone, 'phone-buyback');
    await field(phone, 'c0.figure').selectOption('grossM.t');
    t.equal(await wide(), [390, 0], 'with a period');
    await told(phone, 'AAPL 现在');
    await t.shot(phone, 'phone-margin');
    await field(phone, 'c0.left').selectOption('report');
    await told(phone, '下期财报');
    t.equal(await wide(), [390, 0], 'of a report');
    await t.shot(phone, 'phone-report');
    await phone.locator('.alert-dialog .dialog-foot .btn:not(.primary)').click();
    await phone.waitForSelector('.alert-dialog', { state: 'detached' });
    await show(phone, 'watchlist');
    await phone.waitForSelector('.wl-row[data-symbol="US:AAPL"]');
    const box = await phone.locator('.wl-row[data-symbol="US:AAPL"]').boundingBox();
    await longPress(phone, { x: box.x + 30, y: box.y + box.height / 2 });
    await phone.locator('.menu [data-item="alert.create"]', { hasText: '估值或财报提醒' }).waitFor();
    await t.shot(phone, 'phone-menu');
    await phone.locator('.menu [data-item="alert.create"]', { hasText: '估值或财报提醒' }).click();
    await phone.waitForSelector('.alert-dialog [data-f="c0.figure"]');
    await phone.context().close();
  });

  await t.step('light', async () => {
    const light = await start({ theme: 'light', lang: 'zh-CN' });
    await run(light, 'alert.create', { symbol: 'US:AAPL', company: { type: 'report', figure: 'eps' } });
    await light.waitForSelector('.alert-dialog');
    await told(light, '下期财报');
    await drawn(light);
    await t.shot(light, 'light-report');
    await field(light, 'c0.left').selectOption('figure');
    await told(light, 'AAPL 现在没有这项数据：过去四个季度亏损');
    await t.shot(light, 'light-none');
    await light.keyboard.press('Escape');
    await light.waitForSelector('.alert-dialog', { state: 'detached' });
    await run(light, 'alert.create', { symbol: 'US:META', company: { type: 'figure', figure: 'pe' } });
    await told(light, 'META 现在');
    await t.shot(light, 'light-pe');
  });
}

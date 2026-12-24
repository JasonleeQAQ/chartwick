import { serverHelpers } from '../checks-panels.mjs';
import { PHONE, ready, until } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, dialog, drawn, longPress, pick, readMenu, rightClick, spot } from '../menus.mjs';
import { detailChecks } from './details.mjs';

export const serverArgs = ['-tick', '0'];

const list = () => window.__chartwick.chart().plugin('indicators').list().map((i) => ({ id: i.id, inputs: i.inputs }));
const checks = {
  ...detailChecks,
  'indicator.financials': dialog('.ind-dialog', (page) => page.waitForSelector('.ind-row')),
  'details.openLink': {
    click: async (page, open, item) => {
      const [popup] = await Promise.all([page.waitForEvent('popup'), clickItem(page, open, item)]);
      await popup.waitForURL(/^https:\/\/www\.sec\.gov\/Archives/);
      await popup.close();
    },
  },
  'details.copyLink': { before: (page) => page.evaluate(() => navigator.clipboard.writeText('-')), after: (page) => until(page, async () => (await navigator.clipboard.readText()).startsWith('https://www.sec.gov/Archives/')) },
};
const BIG = '.dt-dialog .dt-block[data-block="financials"]';
const short = (v) => {
  const a = Math.abs(v);
  const [n, u] = a >= 1e12 ? [a / 1e12, 'T'] : a >= 1e9 ? [a / 1e9, 'B'] : [a / 1e6, 'M'];
  return `${v < 0 ? '-' : ''}${n.toFixed(2)}${u}`;
};

/** The statements of a company, and their figures as indicators. */
export default async function (t) {
  t.expected.push(/status of 502/);
  const referers = [];
  const start = async (options) => {
    const page = await t.open(options);
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.context().route('https://www.sec.gov/**', (r) => {
      referers.push(r.request().headers().referer ?? '');
      return r.fulfill({ contentType: 'text/html', body: '<title>x</title>' });
    });
    await page.evaluate(() => { window.__chartwick.panels.setSize('right', 340); window.__chartwick.panels.open('details'); });
    return page;
  };
  const show = async (page, symbol) => {
    await page.evaluate((s) => { window.__chartwick.workspace.setSymbol(s); window.__chartwick.workspace.setInterval('1D'); }, symbol);
    await ready(page);
  };
  const open = async (page, sheet, symbol = 'US:AAPL') => {
    if ((await page.locator('.dt-dialog').count()) > 0) await page.locator(`.dt-dialog [data-of="sheet"] [data-mode="${sheet}"]`).click();
    else await page.evaluate(([s, p]) => window.__chartwick.commands.run('details.enlarge', { symbol: s, block: 'financials', sheet: p }), [symbol, sheet]);
    await page.waitForSelector(sheet === 'filings' ? `${BIG} .dt-filing` : `${BIG} .dt-statement td`);
    await drawn(page);
  };
  const page = await start();
  const api = (path) => page.evaluate(async (p) => (await (await fetch(p)).json()).data, path);
  const statements = (period, symbol = 'US:AAPL') => api(`/api/company/statements?symbol=${symbol}&period=${period}`);
  const cells = (id, p = page) => p.locator(`${BIG} tr:has([data-row="${id}"]) td`).evaluateAll((l) => l.map((e) => e.firstChild.textContent));
  const period = async (mode) => { await page.locator(`${BIG} [data-of="reports"] [data-mode="${mode}"]`).click(); await until(page, ([s, m]) => document.querySelector(`${s} [data-mode="${m}"]`)?.getAttribute('aria-pressed') === 'true' && document.querySelector(`${s} .dt-statement`), [BIG, mode]); await drawn(page); };
  await show(page, 'US:AAPL');

  await t.step('income by quarter, year and twelve months: the figures of the server', async () => {
    await open(page, 'income');
    for (const [mode, code] of [['quarters', 'FQ'], ['months12', 'TTM'], ['years', 'FY']]) {
      await period(mode);
      const s = await statements(code);
      t.equal(await page.locator(`${BIG} thead th`).count(), s.ends.length + 1, `${mode}: columns`);
      t.equal(await cells('TOTAL_REVENUE'), s.rows.TOTAL_REVENUE.map(short), `${mode}: revenue`);
      t.equal(await cells('EARNINGS_PER_SHARE_DILUTED'), s.rows.EARNINGS_PER_SHARE_DILUTED.map((v) => (v === null ? '—' : v.toFixed(2))), `${mode}: earnings a share`);
      await t.shot(page, `income-${mode}`);
      const half = await page.locator(`${BIG} .dt-statement`).evaluate((w) => {
        const [names, ...rest] = [...w.querySelectorAll('thead th')].map((x) => x.getBoundingClientRect());
        return rest.filter((r) => r.right > names.right + 2 && r.left < names.right - 2).length;
      });
      t.equal(half, 0, `${mode}: a period half hidden behind the names`);
    }
    t.ok((await page.locator(BIG).textContent()).includes('in the shares of today, after 4:1'), 'the split');
    const s = await statements('FY');
    t.ok(Math.abs(s.rows.EARNINGS_PER_SHARE_DILUTED[0] / (s.rows.NET_INCOME[0] / 4e9) - 1) < 0.02, 'in the shares after the split');
  });

  await t.step('growth against the year before', async () => {
    const s = await statements('FY');
    await page.click(`${BIG} [data-act="growth"]`);
    await page.waitForSelector(`${BIG} td small`);
    const small = await page.locator(`${BIG} tr:has([data-row="TOTAL_REVENUE"]) td small`).allTextContents();
    const r = s.rows.TOTAL_REVENUE;
    t.equal(small, r.map((v, i) => (i === 0 ? '—' : `${v > r[i - 1] ? '+' : ''}${(100 * (v / r[i - 1] - 1)).toFixed(1)}%`)), 'by hand');
    await t.shot(page, 'growth');
    await page.click(`${BIG} [data-act="growth"]`);
    await until(page, (b) => !document.querySelector(`${b} td small`), BIG);
  });

  await t.step('parts of a row, and a row as a picture', async () => {
    t.equal(await page.locator(`${BIG} [data-row="RESEARCH_AND_DEV"]`).count(), 0, 'parts are folded');
    await page.click(`${BIG} tr:has([data-row="OPERATING_EXPENSES"]) .dt-fold`);
    await page.waitForSelector(`${BIG} th.part [data-row="RESEARCH_AND_DEV"]`);
    await page.click(`${BIG} [data-row="RESEARCH_AND_DEV"]`);
    await until(page, (b) => document.querySelector(`${b} .dt-read`)?.textContent.startsWith('Research and development'), BIG);
    const s = await statements('FY');
    await page.locator(`${BIG} .dt-st-picture .dt-col`).nth(1).hover();
    const read = await page.locator(`${BIG} .dt-read`).textContent();
    t.ok(read.includes(`${short(s.rows.RESEARCH_AND_DEV[1])} USD`) && read.includes('against a year before'), read);
    await t.shot(page, 'parts');
    await page.keyboard.press('Escape');
    await open(page, 'income');
    t.equal(await page.locator(`${BIG} [data-row="RESEARCH_AND_DEV"]`).count(), 1, 'what was unfolded stays');
    await page.click(`${BIG} tr:has([data-row="OPERATING_EXPENSES"]) .dt-fold`);
  });

  await t.step('balance sheet, cash flow, ratios', async () => {
    await period('months12');
    await open(page, 'balance');
    t.equal(await page.locator(`${BIG} [data-mode="months12"]`).count(), 0, 'twelve months of a day');
    const b = await statements('FQ');
    t.equal((await cells('NET_DEBT')).at(-1), short(b.rows.TOTAL_DEBT.at(-1) - b.rows.CASH_N_SHORT_TERM_INVEST.at(-1)), 'net debt');
    await t.shot(page, 'balance');
    await open(page, 'cash');
    const c = await statements('TTM');
    t.equal(await cells('FREE_CASH_FLOW'), c.rows.FREE_CASH_FLOW.map((v) => (v === null ? '—' : short(v))), 'free cash flow');
    await t.shot(page, 'cash');
    await open(page, 'ratios');
    t.equal((await cells('NET_MARGIN')).at(-1), `${((100 * c.rows.NET_INCOME.at(-1)) / c.rows.TOTAL_REVENUE.at(-1)).toFixed(1)}%`, 'net margin');
    await until(page, (b2) => document.querySelector(`${b2} .dt-valuation`)?.textContent.includes('Price to sales'), BIG);
    const lines = await page.locator(`${BIG} .dt-valuation .dt-line`).evaluateAll((l) => Object.fromEntries(l.map((e) => [e.children[0].textContent, e.children[1].textContent])));
    const m = await page.evaluate(async () => (await fetch('/api/markets/facts?symbol=US:AAPL')).json());
    t.equal(lines['Price to sales'], (m.cap / c.rows.TOTAL_REVENUE.at(-1)).toFixed(2), 'price to sales');
    await t.shot(page, 'ratios');
  });

  await t.step('filings: kinds, words, and the page of the SEC without a referrer', async () => {
    await open(page, 'filings');
    const all = await api('/api/company/filings?symbol=US:AAPL');
    t.equal(await page.locator(`${BIG} .dt-filing`).count(), all.length, 'all');
    t.ok((await page.locator(BIG).textContent()).includes('Directors and officers'), 'what an 8-K tells');
    await t.shot(page, 'filings');
    await page.click(`${BIG} [data-filings="reports"]`);
    await until(page, ([b, n]) => document.querySelectorAll(`${b} .dt-filing`).length === n, [BIG, all.filter((f) => /^10-/.test(f.form)).length]);
    const [popup] = await Promise.all([page.waitForEvent('popup'), page.locator(`${BIG} .dt-filing`).first().click()]);
    await popup.waitForURL(/^https:\/\/www\.sec\.gov\/Archives\/edgar\/data\//);
    t.equal(await popup.evaluate(() => window.opener), null, 'the page can reach the app');
    await popup.close();
    await page.click(`${BIG} [data-filings="all"]`);
    await drawn(page);
  });

  await t.step('every entry of the menus on a figure, a row and a filing', async () => {
    await serverHelpers(page);
    const seen = { clicked: [], disabled: [], failures: [] };
    const on = (sheet, sel) => async () => {
      await open(page, sheet);
      await page.locator(`${BIG} ${sel}`).first().click({ button: 'right' });
      await page.waitForSelector('.menu-pop');
    };
    const ids = ['details.copy', 'details.copyBlock', 'details.plot', 'details.openLink', 'details.copyLink', 'details.refresh'];
    await on('income', 'tr:has([data-row="NET_INCOME"]) td')();
    await t.shot(page, 'figure-menu');
    await closeMenus(page);
    await clickEvery(t, page, 'a figure', on('income', 'tr:has([data-row="NET_INCOME"]) td'), checks, seen, ids);
    await clickEvery(t, page, 'a row', on('balance', '[data-row="TOTAL_EQUITY"]'), checks, seen, ids);
    await clickEvery(t, page, 'a column', on('cash', '.dt-st-picture .dt-hit'), checks, seen, ids);
    await clickEvery(t, page, 'a filing', on('filings', '.dt-filing'), checks, seen, ids);
    t.equal([seen.failures, seen.disabled], [[], []], 'failures and greyed out');
    t.ok(referers.length >= 2 && referers.every((r) => r === ''), `referrers: ${JSON.stringify(referers)}`);
    await page.keyboard.press('Escape');
    await until(page, () => !document.querySelector('.dt-dialog'));
  });

  await t.step('a figure of the panel as a step line, from the day after its filing', async () => {
    const block = '[data-panel="details"] .dt-block[data-block="financials"]';
    await page.waitForSelector(`${block} .dt-hit`);
    await page.locator(`${block} .dt-hit`).first().click({ button: 'right' });
    await page.click('.menu-item:has-text("Draw on the chart")');
    await page.click('.menu-item:has-text("Draw Revenue")');
    await until(page, () => window.__chartwick.chart().plugin('indicators').list().length === 1);
    t.equal(await page.evaluate(list), [{ id: 'lib:financials', inputs: { Item: 'Revenue', Period: 'FQ' } }], 'what was added');
    const key = await page.evaluate(() => window.__chartwick.chart().plugin('indicators').list()[0].key);
    await until(page, (k) => window.__chartwick.chart().plugin('indicators').result(k)?.plots[0]?.values.some((v) => v > 0), key, { timeout: 20_000 });
    const got = await page.evaluate((k) => { const r = window.__chartwick.chart().plugin('indicators').result(k); return { t: r.t, v: r.plots[0].values, style: r.plots[0].style, pane: r.pane }; }, key);
    const s = await statements('FQ');
    t.equal([got.style, got.pane], ['step', 'separate'], 'how it is drawn');
    await until(page, () => document.querySelector('.legend-row[data-row^="ind-"] .legend-title')?.textContent === 'Revenue · Quarter');
    let changes = 0;
    for (let i = 1; i < got.t.length; i++) {
      if (got.v[i] === got.v[i - 1] || got.v[i - 1] === null) continue;
      const day = new Date(got.t[i] * 1000).toISOString().slice(0, 10);
      const n = s.rows.TOTAL_REVENUE.findIndex((v) => Math.abs(v / got.v[i] - 1) < 1e-6);
      if (n < 0) continue; // first filed with another figure
      changes++;
      const late = (Date.parse(day) - Date.parse(s.filed[n])) / 86_400_000;
      if (!(late > 0 && late <= 5)) throw new Error(`${s.ends[n]}, filed ${s.filed[n]}, is there on ${day}`);
    }
    t.ok(changes >= 6, `${changes} steps seen`);
    await page.keyboard.press('Escape');
    await t.shot(page, 'revenue-step');
  });

  await t.step('from the indicator dialog and the menu of the bars', async () => {
    const seen = { clicked: [], disabled: [], failures: [] };
    const bars = async () => rightClick(page, await spot(page, 'chart.series'));
    await bars();
    await t.shot(page, 'series-menu');
    await closeMenus(page);
    await clickEvery(t, page, 'the bars', bars, checks, seen, (x) => x.id === 'indicator.financials' || x.parent === 'Company data');
    t.equal([seen.failures, seen.disabled], [[], []], 'failures and greyed out');
    t.ok(seen.clicked.length >= 14, seen.clicked.join(', '));
    await bars();
    await pick(page, 'indicator.financials');
    await page.waitForSelector('.ind-dialog .ind-row');
    t.equal(await page.locator('.ind-dialog .chip.active').textContent(), 'Financials', 'the category');
    t.ok(await page.locator('.ind-dialog .chip.active').evaluate((e) => { const [a, b] = [e.getBoundingClientRect(), e.closest('.dialog').getBoundingClientRect()]; return a.left >= b.left && a.right <= b.right; }), 'its chip is out of sight');
    t.ok((await page.locator('.ind-dialog .ind-row').count()) > 50, 'the figures');
    await t.shot(page, 'dialog');
    await page.fill('.ind-dialog .search-input', 'price to earn');
    await until(page, () => document.querySelectorAll('.ind-dialog .ind-row').length === 1);
    await page.keyboard.press('Enter');
    await until(page, () => window.__chartwick.chart().plugin('indicators').list().length === 2);
    const rows = await page.evaluate(list);
    t.equal(rows[1].inputs, { Item: 'Price to earnings' }, 'which figure');
    // The dialog stays for the next one.
    await page.keyboard.press('Escape');
    await page.waitForSelector('.ind-dialog', { state: 'detached' });
    await page.evaluate(() => window.__chartwick.commands.run('indicator.removeAll'));
    // Of a company with a profit: the price over the earnings of the filings.
    await show(page, 'US:META');
    await page.evaluate(() => window.__chartwick.commands.run('indicator.add', { id: 'lib:financials#Item=Price to earnings' }));
    const value = () => { const m = window.__chartwick.chart().plugin('indicators'); return m.result(m.list()[0].key)?.plots[0]?.values.at(-1) ?? 0; };
    const s = await statements('TTM', 'US:META');
    const eps = s.rows.EARNINGS_PER_SHARE_DILUTED.at(-1);
    const close = await page.evaluate(() => window.__chartwick.chart().data.last.close);
    t.ok(eps > 0, `earnings ${eps}`);
    await until(page, value, undefined, { timeout: 20_000 });
    const pe = await page.evaluate(value);
    t.ok(Math.abs(pe / (close / eps) - 1) < 0.001, `${pe}, but ${close} / ${eps}`);
    await t.shot(page, 'price-to-earnings');
    await page.evaluate(() => window.__chartwick.commands.run('indicator.removeAll'));
    await show(page, 'BITSTAMP:BTCUSD');
    t.equal((await readMenu(page, bars)).filter((x) => x.id === 'indicator.financials' || x.parent === 'Company data'), [], 'a coin has no reports');
  });

  await t.step('from a row of the watchlist: stocks have the entry, the rest has not; a fund says that it has no reports', async () => {
    await page.evaluate(() => window.__chartwick.panels.open('watchlist'));
    const row = (symbol) => async () => {
      const el = page.locator(`.wl-row[data-symbol="${symbol}"]`);
      await el.scrollIntoViewIfNeeded();
      await el.click({ button: 'right' });
      await page.waitForSelector('.menu-pop');
    };
    const seen = { clicked: [], disabled: [], failures: [] };
    await row('US:NVDA')();
    await t.shot(page, 'row-menu');
    await closeMenus(page);
    const large = dialog('.dt-dialog', async (p) => t.equal(await p.locator('.dt-dialog .dialog-title').textContent(), 'NVDA · Financials', 'of the row, not of the chart'));
    await clickEvery(t, page, 'a row', row('US:NVDA'), { 'details.enlarge': large }, seen, ['details.enlarge']);
    t.equal([seen.failures, seen.clicked.length], [[], 1], 'the entry');
    const other = await page.evaluate(() => [...document.querySelectorAll('.wl-row')].map((e) => e.dataset.symbol).find((x) => !x.startsWith('US:')));
    await row(other)();
    t.equal(await page.locator('.menu-item[data-item="details.enlarge"]').count(), 0, `${other} has no reports`);
    await closeMenus(page);
    await page.evaluate(() => window.__chartwick.commands.run('details.enlarge', { symbol: 'US:SPY', block: 'financials', sheet: 'income' }));
    await until(page, () => document.querySelector('.dt-dialog .empty')?.checkVisibility() || document.querySelector('.dt-dialog .dt-wait')?.textContent);
    await t.shot(page, 'fund');
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__chartwick.panels.open('details'));
  });

  await t.step('a company that reports once a year, and a source that refuses', async () => {
    await open(page, 'income', 'US:TSM');
    const s = await statements('FY', 'US:TSM');
    t.equal([s.quarterly, s.currency, await page.locator(`${BIG} [data-of="reports"]`).count()], [false, 'TWD', 0], 'years only');
    t.equal(await page.locator(`${BIG} thead th`).count(), s.ends.length + 1, 'its years');
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__chartwick.commands.run('details.enlarge', { symbol: 'US:NVDA', block: 'financials', sheet: 'income' }));
    await until(page, (b) => document.querySelector(b)?.textContent.includes('does not answer'), BIG);
    t.equal(await page.locator('.dt-dialog [data-of="sheet"] button').count(), 7, 'the way to the other pages');
    await page.keyboard.press('Escape');
    await page.close();
  });

  await t.step('a company that has just been listed: a period without figures says why', async () => {
    const p = await start();
    await show(p, 'US:HOOD');
    const says = (text) => until(p, ([b, x]) => document.querySelector(b)?.textContent.includes(x), [BIG, text]);
    const press = (mode) => p.locator(`${BIG} [data-of="reports"] [data-mode="${mode}"]`).click();
    await p.evaluate(() => window.__chartwick.commands.run('details.enlarge', { symbol: 'US:HOOD', block: 'financials', sheet: 'income' }));
    await press('quarters'); // the steps before left another period
    await p.waitForSelector(`${BIG} .dt-statement td`);
    t.equal(await p.locator(`${BIG} thead th`).count(), 4, 'its three quarters');
    await press('months12');
    await says('Four quarters are needed for twelve months');
    await t.shot(p, 'young-months12');
    await press('years');
    await says('has not filed a whole year yet');
    await press('quarters');
    await p.waitForSelector(`${BIG} .dt-statement td`);
    await p.close();
  });

  await t.step('Chinese and light', async () => {
    const p = await start({ lang: 'zh-CN', theme: 'light' });
    await show(p, 'US:AAPL');
    for (const sheet of ['income', 'balance', 'cash', 'ratios', 'filings']) {
      await open(p, sheet);
      if (sheet === 'income') await p.click(`${BIG} [data-act="growth"]`);
      await drawn(p);
      await t.shot(p, `zh-${sheet}`);
    }
    await p.keyboard.press('Escape');
    await p.evaluate(() => window.__chartwick.commands.run('indicator.add', { id: 'lib:financials#Item=Net income' }));
    await until(p, () => document.querySelector('.legend-row[data-row^="ind-"] .legend-title')?.textContent === '净利润 · 季度', undefined, { timeout: 20_000 });
    await t.shot(p, 'zh-indicator');
    await p.evaluate(() => window.__chartwick.commands.run('indicator.settings', { ids: [window.__chartwick.chart().plugin('indicators').list()[0].key] }));
    await p.waitForSelector('.ind-settings');
    await drawn(p);
    const words = await p.locator('.ind-settings').textContent();
    t.ok(['项目', '周期', '显示为', '阶梯线'].every((w) => words.includes(w)), words);
    await t.shot(p, 'zh-settings');
    await p.close();
  });

  await t.step('a phone: nothing sideways, a long press on a figure', async () => {
    const p = await start({ viewport: PHONE, touch: true });
    await show(p, 'US:AAPL');
    await open(p, 'income');
    t.equal(await p.evaluate(() => { const e = document.querySelector('.dt-large'); return e.scrollWidth - e.clientWidth; }), 0, 'it scrolls sideways');
    await t.shot(p, 'phone-income');
    // The names stay on top of what is scrolled below them, and a picked row leaves the table where it is.
    const name = p.locator(`${BIG} [data-row="GROSS_PROFIT"]`);
    t.ok(await name.evaluate((e) => { const r = e.closest('th').getBoundingClientRect(); return [0.1, 0.5, 0.9].every((x) => e.closest('th').contains(document.elementFromPoint(r.left + r.width * x, r.top + r.height / 2))); }), 'figures over the names');
    const left = () => p.locator(`${BIG} .dt-statement`).evaluate((e) => e.scrollLeft);
    await p.locator(`${BIG} .dt-statement`).evaluate((e) => { e.scrollLeft = 60; });
    await p.waitForTimeout(100);
    await name.tap();
    await until(p, (b) => document.querySelector(`${b} .dt-read`)?.textContent.startsWith('Gross profit'), BIG);
    await drawn(p);
    t.equal(await left(), 60, 'the table jumps');
    const cell = p.locator(`${BIG} .dt-statement td`).last();
    await cell.scrollIntoViewIfNeeded();
    await drawn(p);
    const c = await cell.boundingBox();
    await longPress(p, { x: c.x + 10, y: c.y + 10 });
    t.ok((await p.locator('.menu-sheet [data-item="details.plot"]').count()) === 1, 'the menu of a figure');
    await t.shot(p, 'phone-menu');
    await closeMenus(p);
    await open(p, 'filings');
    t.ok(await p.locator('.dt-dialog [data-of="sheet"] .on').evaluate((e) => e.getBoundingClientRect().right <= innerWidth), 'its chip is out of sight');
    await t.shot(p, 'phone-filings');
    await p.close();
  });
}

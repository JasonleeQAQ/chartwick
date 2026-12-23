/** Figures of the reports of several companies in one picture. */
import { readFileSync } from 'node:fs';
import { checks as shared, plain, run, serverHelpers } from '../checks-panels.mjs';
import { PHONE, until } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, copies, dialog, drawn, longPress } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const view = () => window.__chartwick.store.get().prefs['graphs.view'] ?? null;
const ids = (key) => (window.__chartwick.store.get().prefs['graphs.view']?.[key] ?? []).map((e) => e.id);
const START = { symbols: [{ id: 'US:AAPL', slot: 0 }, { id: 'US:MSFT', slot: 1 }], figures: [{ id: 'TOTAL_REVENUE', slot: 0 }, { id: 'NET_INCOME', slot: 1 }], period: 'quarters', years: 0 };

export default async function graphs(t) {
  t.expected.push(/status of 502/);
  const start = async (o) => {
    const page = await t.open(o);
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    return page;
  };
  const set = async (page, v) => {
    await page.evaluate((x) => window.__chartwick.store.update((s) => { s.prefs['graphs.view'] = x; }), v);
    await page.waitForFunction((n) => document.querySelectorAll('.gr-table tbody tr').length === n, v.symbols.length * v.figures.length + (v.price ? v.symbols.length : 0));
    await drawn(page);
  };
  const statements = (page, symbol, period) => page.evaluate(async ([s, p]) => (await (await fetch(`/api/company/statements?symbol=${s}&period=${p}`)).json()).data, [symbol, period]);
  const cell = (page, key, n) => page.locator(`[data-key="${key}"] td`).nth(n).innerText();
  const tip = async (page, x = 0.6) => {
    const plot = page.locator('.gr-box .st-plot');
    await plot.scrollIntoViewIfNeeded();
    const b = await plot.boundingBox();
    await page.mouse.move(b.x + b.width * x, b.y + 60);
    return page.locator('.gr-box .st-plot-tip').innerText();
  };
  const page = await start();
  await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:AAPL'));

  await t.step('opens with the company of the chart; more are added by search, figures from the list', async () => {
    await run(page, 'markets.graphs');
    await page.waitForSelector('.gr-table tbody tr');
    t.equal(await page.locator('.gr-chip').allInnerTexts(), ['AAPL', 'Revenue', 'Net income'], 'at first');
    await page.click('[data-act="company"]');
    await page.waitForSelector('.search-dialog');
    await page.keyboard.type('MSFT');
    await page.locator('.search-dialog [data-symbol="US:MSFT"]').first().click();
    await page.waitForSelector('[data-key="US:MSFT|NET_INCOME"]');
    await page.click('[data-act="figure"]');
    await page.locator('.menu-item', { hasText: 'Ratios' }).click();
    await page.locator('.menu-item[data-item="graphs.figure"]', { hasText: 'Net margin' }).click();
    await page.waitForSelector('[data-key="US:MSFT|NET_MARGIN"]');
    await closeMenus(page);
    t.equal([await page.evaluate(ids, 'symbols'), await page.evaluate(ids, 'figures')], [['US:AAPL', 'US:MSFT'], ['TOTAL_REVENUE', 'NET_INCOME', 'NET_MARGIN']], 'kept in the settings');
    await t.shot(page, 'months12');
  });

  await t.step('the figures are those of the server, by quarter, year and twelve months', async () => {
    for (const [mode, period] of [['quarters', 'FQ'], ['years', 'FY'], ['months12', 'TTM']]) {
      await page.click(`[data-period="${mode}"]`);
      const s = await statements(page, 'US:MSFT', period);
      const v = s.rows.TOTAL_REVENUE.at(-1);
      const want = v >= 1e12 ? `${(v / 1e12).toFixed(2)}T` : `${(v / 1e9).toFixed(2)}B`;
      await page.waitForFunction(([k, w]) => document.querySelector(`[data-key="${k}"] [data-col="last"]`)?.textContent.startsWith(w), ['US:MSFT|TOTAL_REVENUE', want]);
      t.equal(await cell(page, 'US:MSFT|TOTAL_REVENUE', 1), `${want} USD`, period);
    }
  });

  await t.step('ranges, scales, the price, a picture for each figure', async () => {
    await set(page, START);
    for (const years of ['1', '3', '5', '10', '0']) await page.click(`[data-years="${years}"]`);
    t.ok(/AAPL Revenue[\s\S]*USD/.test(await tip(page)), 'the values under the mouse');
    await t.shot(page, 'amounts');
    await page.click('[data-scale="log"]');
    t.ok((await page.locator('.gr-notes').innerText()).includes('cannot be drawn on this scale'), 'the losses are named');
    await drawn(page);
    await t.shot(page, 'log');
    await set(page, { ...START, figures: [{ id: 'TOTAL_REVENUE', slot: 0 }] });
    await page.click('[data-act="price"]');
    await page.waitForSelector('[data-key="US:AAPL|PRICE"]');
    await drawn(page);
    await t.shot(page, 'price');
    await page.click('[data-scale="indexed"]');
    const s = await statements(page, 'US:AAPL', 'FQ');
    const want = (s.rows.TOTAL_REVENUE.at(-1) / s.rows.TOTAL_REVENUE.find((v) => v !== null)) * 100;
    const said = await tip(page, 0.93);
    t.ok(said.includes(`· ${Number(want.toFixed(1))}`), `${want} in ${said}`);
    await t.shot(page, 'indexed');
    await page.click('[data-scale="percent"]');
    await drawn(page);
    await t.shot(page, 'percent');
    await set(page, START);
    const height = await page.locator('.gr-box .st-plot').evaluate((e) => e.clientHeight);
    await page.click('[data-act="apart"]');
    await page.waitForFunction((h) => document.querySelector('.gr-box .st-plot').clientHeight > h, height);
    await t.shot(page, 'apart');
  });

  await t.step('what a company does not have is said', async () => {
    await set(page, START);
    await page.evaluate((x) => window.__chartwick.store.update((s) => { s.prefs['graphs.view'] = x; }), { ...START, period: 'months12', symbols: ['US:AAPL', 'US:TSM', 'US:NVDA', 'US:SPY'].map((id, slot) => ({ id, slot })) });
    await until(page, () => ['TSM reports once a year', 'NVDA: the source does not answer', 'SPY: no reports'].every((x) => document.querySelector('.gr-notes').textContent.includes(x)));
    await t.shot(page, 'lacks');
  });

  await t.step('nine companies with nine figures', async () => {
    const symbols = ['AAPL', 'MSFT', 'HOOD', 'AMZN', 'GOOGL', 'META', 'TSLA', 'JPM', 'WMT'].map((x, slot) => ({ id: `US:${x}`, slot }));
    const figures = ['TOTAL_REVENUE', 'GROSS_PROFIT', 'NET_INCOME', 'TOTAL_ASSETS', 'TOTAL_DEBT', 'FREE_CASH_FLOW', 'NET_MARGIN', 'EARNINGS_PER_SHARE_DILUTED', 'CURRENT_RATIO'].map((id, slot) => ({ id, slot }));
    await set(page, { ...START, symbols, figures });
    t.equal([await page.locator('[data-act="company"]').isDisabled(), await page.locator('[data-act="figure"]').isDisabled()], [true, true], 'full');
    t.ok((await tip(page, 0.9)).includes('more lines are in the table'), 'the tip is no longer than the picture');
    await t.shot(page, 'nine');
    await page.click('[data-act="apart"]');
    await drawn(page);
    await t.shot(page, 'nine-apart');
  });

  const files = (name, want) => ({
    click: async (p, open, item) => {
      const [f] = await Promise.all([p.waitForEvent('download'), clickItem(p, open, item)]);
      t.ok(name.test(f.suggestedFilename()), f.suggestedFilename());
      await f.saveAs(`${t.out}/${f.suggestedFilename()}`);
      t.ok(want(readFileSync(`${t.out}/${f.suggestedFilename()}`)), 'what is in the file');
    },
  });
  const fresh = (p) => set(p, START);
  const leaves = (read, more = async () => undefined) => plain(read, { after: async (p) => { await more(p); await p.evaluate(() => window.__chartwick.workspace.setSymbol('US:TEST')); await run(p, 'markets.graphs'); await fresh(p); } });
  const own = {
    ...shared,
    'graphs.period': plain(view, { radio: true, after: fresh }),
    'graphs.years': plain(view, { radio: true, after: fresh }),
    'graphs.scale': plain(view, { radio: true, after: fresh }),
    'graphs.apart': plain(view, { after: fresh }),
    'graphs.price': plain(view, { after: async (p) => { await p.waitForSelector('[data-key="US:MSFT|PRICE"]'); await fresh(p); } }),
    'graphs.line': plain(view, { after: fresh }),
    'graphs.showAll': plain(view, { before: (p) => p.locator('.gr-table input').first().click(), after: fresh }),
    'graphs.only': plain(view, { after: fresh }),
    'graphs.remove': plain(view, { after: fresh }),
    'graphs.clear': plain(view, { after: async (p) => { await p.locator('.gr-empty', { hasText: 'Add a company' }).waitFor(); await p.locator('.toast button', { hasText: 'Undo' }).click(); await p.waitForSelector('.gr-table tbody tr'); await fresh(p); } }),
    'graphs.company': dialog('.search-dialog'),
    'graphs.copy': copies((text) => text.length > 3 && !/undefined|NaN/.test(text)),
    'graphs.export': files(/^fundamentals-AAPL-MSFT\.csv$/, (b) => b.toString().trim().split('\r\n').length > 5 && !/undefined|NaN/.test(b.toString())),
    'graphs.image': files(/^fundamentals-AAPL-MSFT\.png$/, (b) => b.length > 5000 && b.subarray(1, 4).toString() === 'PNG'),
    'markets.refresh': { click: (p, open, item) => Promise.all([p.waitForResponse((r) => r.url().includes('/api/company/statements')), clickItem(p, open, item)]) },
    'markets.chart': leaves(() => window.__chartwick.chart().symbol),
    'details.plot': plain(() => window.__chartwick.chart().plugin('indicators').list().length),
  };
  const right = (p, sel) => async () => {
    await p.locator(sel).first().click({ button: 'right' });
    await p.waitForSelector('.menu-pop');
  };
  const every = async (p, name, open, only) => {
    const seen = { clicked: [], disabled: [], failures: [] };
    await clickEvery(t, p, name, open, own, seen, only);
    t.equal(seen.failures, [], `entries of the menu: ${name}`);
  };

  await t.step('menus on the picture, a company, a figure and a line: every entry', async () => {
    await serverHelpers(page);
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:TEST'));
    await serverHelpers(page);
    await fresh(page);
    await right(page, '[data-key="US:MSFT|NET_INCOME"]')();
    await t.shot(page, 'menu');
    await closeMenus(page);
    await every(page, 'the picture', right(page, '.gr-box .st-plot'));
    await every(page, 'a company', right(page, '.gr-chip[data-symbol="US:MSFT"]'));
    await every(page, 'a figure', right(page, '.gr-chip[data-figure="NET_INCOME"]'));
    await every(page, 'a line', right(page, '[data-key="US:MSFT|NET_INCOME"] th'));
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:AAPL'));
    await every(page, 'a line of the company on the chart', right(page, '[data-key="US:AAPL|NET_INCOME"] th'), ['details.plot']);
  });

  await t.step('from the large view of the statements, with the figure', async () => {
    await run(page, 'markets.close');
    await run(page, 'details.enlarge', { symbol: 'US:AAPL', block: 'financials', sheet: 'cash' });
    await page.locator('.dt-dialog .dt-statement td').first().click({ button: 'right' });
    await page.click('.menu-item[data-item="graphs.add"]');
    await page.waitForSelector('[data-key="US:AAPL|CASH_F_OPERATING_ACTIVITIES"]');
    t.equal(await page.locator('.dt-dialog').count(), 0, 'the dialog has made room');
  });

  await t.step('phone in Chinese, light: as wide as the screen, menus by long press', async () => {
    const phone = await start({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await run(phone, 'markets.graphs');
    await phone.waitForSelector('.gr-top');
    await set(phone, START);
    const width = () => [document.documentElement.scrollWidth, document.querySelector('.gr-scroll').scrollWidth - document.querySelector('.gr-scroll').clientWidth];
    t.equal(await phone.evaluate(width), [390, 0], 'no wider than the screen');
    await t.shot(phone, 'phone');
    const hold = (sel) => async () => {
      const b = await phone.locator(sel).first().boundingBox();
      await longPress(phone, { x: b.x + Math.min(b.width / 2, 120), y: b.y + b.height / 2 });
      await phone.waitForSelector('.menu-pop, .menu-sheet, .sheet');
    };
    await every(phone, 'the picture, long press', hold('.gr-box .st-plot'), ['graphs.scale', 'graphs.apart', 'graphs.export']);
    await every(phone, 'a company, long press', hold('.gr-chip[data-symbol="US:MSFT"]'), ['graphs.only', 'graphs.remove']);
    await phone.context().close();
  });
}

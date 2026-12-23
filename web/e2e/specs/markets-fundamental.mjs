import { readFileSync } from 'node:fs';
import { checks, plain, run, serverHelpers } from '../checks-panels.mjs';
import { PHONE, until } from '../lib.mjs';
import { clickEvery, closeMenus, copies, longPress, readMenu } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const SETS = ['valuation', 'dividends', 'profit', 'growth', 'income', 'balance', 'cashflow', 'share'];
const screenNow = () => window.__chartwick.store.get().prefs['markets.screen'] ?? null;
const calm = (page) => page.waitForFunction(() => document.querySelector('.mk-grid:not(.busy) .mk-row') && !document.querySelector('.mk-grid.busy'));
const found = (page) => page.waitForTimeout(80).then(() => page.waitForFunction(() => !document.querySelector('.mk-grid.busy')));
const api = (page, query) => page.evaluate(async (q) => (await fetch(`/api/markets/stocks?${q}`)).json(), query);
const reset = (page) => page.evaluate(() => window.__chartwick.store.update((s) => { delete s.prefs['markets.screen']; }));
const cells = (page, col) => page.locator(`.mk-row .mk-cell[data-col="${col}"]`).allTextContents();
const heads = (page) => page.locator('.mk-head [data-col]').evaluateAll((l) => l.map((e) => e.dataset.col));
const status = (page) => page.textContent('.mk-status');
const item = (label) => `.menu-item:has(.menu-label:text-is("${label}"))`;
const back = { after: (page) => reset(page).then(() => page.waitForTimeout(150)) };
const num = (s) => Number(s.replace(/[%,+]/g, ''));
/** The page of the statements a figure is on, its row and the button of its period */
const ON_PAGE = {
  income: { sheet: 'income', rows: { revenue: 'TOTAL_REVENUE', gross: 'GROSS_PROFIT', oper: 'OPER_INCOME', income: 'NET_INCOME', epsD: 'EARNINGS_PER_SHARE_DILUTED' }, periods: 'qyt' },
  cashflow: { sheet: 'cash', rows: { cashOper: 'CASH_F_OPERATING_ACTIVITIES', fcf: 'FREE_CASH_FLOW' }, periods: 'qyt' },
  balance: { sheet: 'balance', rows: { cash: 'CASH_N_SHORT_TERM_INVEST', assets: 'TOTAL_ASSETS', owed: 'TOTAL_LIABILITIES', equity: 'TOTAL_EQUITY' }, periods: 'qy' },
  profit: { sheet: 'ratios', rows: { grossM: 'GROSS_MARGIN', netM: 'NET_MARGIN', fcfM: 'FREE_CASH_FLOW_MARGIN', revenueG: 'REVENUE_ONE_YEAR_GROWTH' }, periods: 'qyt' },
  returns: { sheet: 'ratios', rows: { roe: 'RETURN_ON_EQUITY', roa: 'RETURN_ON_ASSETS', roic: 'RETURN_ON_INVESTED_CAPITAL', payout: 'DIVIDEND_PAYOUT_RATIO' }, periods: 'yt' },
};
const MODE = { q: 'quarters', y: 'years', t: 'months12' };

/** The columns, conditions and ready-made screens that come from what the companies report and pay. */
export default async function (t) {
  const page = await t.open();
  await serverHelpers(page);
  const seen = { clicked: [], disabled: [], failures: [] };
  // The commands of the page come with it.
  const set = async (p, id) => { await run(p, 'markets.screener'); await calm(p); await run(p, 'markets.columnSet', { set: id }); await calm(p); };

  await t.step('every set of columns has values, and the page says of how many companies', async () => {
    await run(page, 'markets.screener');
    await until(page, async () => { const r = await (await fetch('/api/markets/stocks?limit=1&cols=roe.t')).json(); return r.state === 'ok' && r.fundamentals.stocks > 500 && (r.fundamentals.left ?? 0) <= 5; }, undefined, { timeout: 300_000 }).catch(async (err) => { throw new Error(`${err.message}\n${JSON.stringify((await api(page, 'limit=1&cols=roe.t')).fundamentals)}`); });
    const empty = [];
    for (const id of SETS) {
      await set(page, id);
      await page.waitForFunction(() => /reports of 1,\d{3}/.test(document.querySelector('.mk-status').textContent));
      await page.waitForTimeout(200);
      await t.shot(page, id);
      t.ok(await page.evaluate(() => { const s = document.querySelector('.mk-status'); return s.scrollWidth <= s.clientWidth && s.scrollHeight <= s.clientHeight; }), 'the state can be read');
      // Where none of the largest has a figure, others must have it.
      const none = (await Promise.all((await heads(page)).filter((c) => c !== 'symbol').map(async (c) => ((await cells(page, c)).every((x) => x === '—') ? [c] : [])))).flat();
      for (const c of none) {
        const { rows } = await api(page, `sort=${c}&dir=desc&limit=1&cols=${c}`);
        if ((rows[0].fund?.[c] ?? rows[0][c]) === undefined) empty.push(`${id}: ${c}`);
      }
    }
    t.equal(empty, [], 'columns without any value');
  });

  await t.step('the figures are those of the page of the statements', async () => {
    const rows = {};
    const valued = { ps: '', pb: '', ev: '', evEbitda: '' };
    const cols = Object.values(ON_PAGE).flatMap((g) => Object.keys(g.rows).flatMap((f) => [...g.periods].map((p) => `${f}.${p}`)));
    await page.evaluate((c) => window.__chartwick.store.update((s) => { s.prefs['markets.screen'] = { cols: c }; }), [...Object.keys(valued), ...cols]);
    await calm(page);
    await page.waitForSelector('.mk-row:has-text("AAPL") .mk-cell[data-col="payout.t"]');
    const row = page.locator('.mk-row[data-symbol="US:AAPL"]');
    for (const c of cols) rows[c] = await row.locator(`[data-col="${c}"]`).textContent();
    for (const c of Object.keys(valued)) valued[c] = await row.locator(`[data-col="${c}"]`).textContent();
    await run(page, 'markets.close');
    let same = 0;
    for (const { sheet, rows: figures, periods } of Object.values(ON_PAGE)) {
      await run(page, 'details.enlarge', { symbol: 'US:AAPL', block: 'financials', sheet });
      for (const p of periods) {
        const big = '.dt-dialog .dt-block[data-block="financials"]';
        await page.locator(`${big} [data-of="reports"] [data-mode="${MODE[p]}"]`).click();
        await until(page, ([b, m]) => document.querySelector(`${b} [data-mode="${m}"]`)?.getAttribute('aria-pressed') === 'true' && document.querySelector(`${b} .dt-statement td`), [big, MODE[p]]);
        await page.waitForTimeout(100);
        for (const [f, id] of Object.entries(figures)) {
          const shown = await page.locator(`${big} tr:has([data-row="${id}"]) td`).last().evaluate((e) => e.firstChild.textContent);
          t.equal(rows[`${f}.${p}`].replace('+', ''), shown.replace('+', ''), `${f}.${p}`);
          if (shown !== '—') same++;
        }
      }
      if (sheet === 'ratios') {
        await until(page, () => document.querySelector('.dt-dialog .dt-valuation')?.textContent.includes('Enterprise value to EBITDA'));
        const lines = await page.locator('.dt-dialog .dt-valuation .dt-line').evaluateAll((l) => Object.fromEntries(l.map((e) => [e.children[0].textContent, e.children[1].textContent])));
        for (const [id, name] of [['ps', 'Price to sales'], ['pb', 'Price to book'], ['evEbitda', 'Enterprise value to EBITDA'], ['ev', 'Enterprise value']]) t.equal(lines[name]?.replace(' USD', ''), valued[id], name);
      }
      await page.keyboard.press('Escape');
      await page.waitForSelector('.dt-dialog', { state: 'detached' });
    }
    t.ok(same > 35, `${same} figures compared`);
    await run(page, 'markets.screener');
  });

  await t.step('a condition: range, another period, typed by hand, and what is left out', async () => {
    await reset(page);
    await set(page, 'profit');
    await page.click('[data-pill="add"]');
    await page.waitForSelector(item('ROE'));
    await t.shot(page, 'condition-menu');
    await page.click(item('ROE'));
    await page.waitForSelector('.mk-cond [data-period="t"][aria-pressed="true"]');
    t.equal(await page.locator('.mk-cond [data-period]').evaluateAll((l) => l.map((e) => e.dataset.period)), ['y', 't'], 'periods of a return');
    await t.shot(page, 'condition');
    await page.click('.mk-choices .btn:has-text("≥ 25%")');
    await page.waitForSelector('[data-cond="roe.t"]:has-text("≥ 25%")');
    await found(page);
    const want = await api(page, 'f=roe.t:25:&limit=2000&cols=roe.t');
    t.ok(want.total > 0 && want.unknown > 0, `${want.total} found, ${want.unknown} unknown`);
    const got = await cells(page, 'roe.t');
    t.ok(got.length > 0 && got.every((x) => num(x) >= 25), 'all are at least 25');
    const left = page.locator('.mk-unknown');
    t.equal([await left.textContent(), await left.getAttribute('data-tip')], [`${want.unknown.toLocaleString('en-US')} without a value`, `${want.unknown.toLocaleString('en-US')} left out: a value of a condition is not known`], 'told beside the conditions');
    // The same condition of the year takes the place of this one.
    await page.click('[data-cond="roe.t"] .mk-pill-main');
    await page.click('.mk-cond [data-period="y"]');
    await page.click('.mk-choices .btn:has-text("≥ 15%")');
    await page.waitForSelector('[data-cond="roe.y"]:has-text("≥ 15%")');
    t.equal(await page.locator('[data-cond^="roe."]').count(), 1, 'one condition');
    await found(page);
    const year = await api(page, 'f=roe.y:15:&limit=1');
    t.ok((await status(page)).includes(year.total.toLocaleString('en-US')), `${year.total} in ${await status(page)}`);
    await page.click('[data-cond="roe.y"] .mk-pill-main');
    await page.locator('.mk-cond .mk-fields input').first().fill('40');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-cond="roe.y"]:has-text("≥ 40%")');
    await page.click('.mk-head [data-col="roe.t"] .mk-sort');
    await found(page);
    await t.shot(page, 'conditions');
  });

  await t.step('ready-made screens: as many as this test counts in the values of all stocks', async () => {
    let some = 0;
    for (const name of ['Cheap by earnings, cash flow and EBITDA', 'Growth at a fair price: PEG below 1', 'Yield above 3%, covered by earnings', 'Dividend raised for 10 years', 'Revenue and earnings growing by 20%', 'High returns on capital', 'More cash than debt']) {
      await page.click('[data-pill="screens"]');
      await page.click(`.menu-item:has-text("${name}")`);
      await page.waitForTimeout(150);
      await found(page);
      const { where } = await page.evaluate(screenNow);
      const { rows } = await api(page, `limit=2000&cols=${where.map((w) => w.col).filter((c) => c !== 'pe')}`);
      const value = (r, col) => (col === 'pe' ? r.pe : r.fund?.[col]) ?? null;
      for (const { col } of where) t.ok(rows.filter((r) => value(r, col) !== null).length > 200, `${name}: many stocks have ${col}`);
      const want = rows.filter((r) => where.every((w) => value(r, w.col) !== null && value(r, w.col) >= (w.from ?? -Infinity) && value(r, w.col) <= (w.to ?? Infinity))).length;
      const got = Number((await page.textContent('.mk-count')).split(' ')[0].replace(',', ''));
      t.equal(got, want, name);
      console.log(`  ${name}: ${want}`);
      if (want > 0) some++;
    }
    t.ok(some >= 4, `${some} of 7 find something in the made-up figures`);
    await t.shot(page, 'net-cash');
  });

  await t.step('where a number is from, and why there is none', async () => {
    await reset(page);
    await set(page, 'income');
    const { rows } = await api(page, 'limit=2000&cols=revenue.t');
    const whys = new Set(rows.map((r) => r.fundWhy).filter(Boolean));
    t.ok(whys.has('none') && (whys.has('old') || whys.has('currency')), [...whys].join());
    const search = async (text) => {
      await page.fill('.mk-bar input', text);
      await page.waitForFunction((q) => (window.__chartwick.store.get().prefs['markets.screen']?.q ?? '') === q, text);
      await found(page);
    };
    const tip = async (symbol, text) => {
      await search(symbol);
      await page.mouse.move(5, 5);
      await page.locator('.mk-row .mk-cell[data-col="revenue.t"]').first().hover();
      await page.waitForFunction((x) => [...document.querySelectorAll('.tooltip')].some((e) => e.textContent.includes(x)), text);
    };
    await tip('AAPL', '12 months to ');
    await t.shot(page, 'tip');
    await tip(rows.find((r) => r.fundWhy === 'none').symbol.slice(3), 'Files no figures with the SEC');
    await search('');
  });

  await t.step('a file with the columns', async () => {
    await set(page, 'dividends');
    const [file] = await Promise.all([page.waitForEvent('download'), run(page, 'markets.export')]);
    await file.saveAs(`${t.out}/dividends.csv`);
    const lines = readFileSync(`${t.out}/dividends.csv`, 'utf8').trim().split('\r\n');
    t.ok(lines[0].includes('Payout · 12 m') && lines[0].includes('Ex-date'), lines[0]);
    t.ok(lines.length > 1000 && lines.some((l) => /,20\d\d-\d\d-\d\d,/.test(l)) && !lines.some((l) => l.includes('undefined')), `${lines.length} lines`);
  });

  const right = (selector) => async () => {
    await page.locator(selector).first().click({ button: 'right', position: { x: 30, y: 10 } });
    await page.waitForSelector('.menu-pop');
  };
  const own = {
    ...checks,
    'markets.sort': plain(screenNow, back),
    'markets.column': plain(screenNow, back),
    'markets.columnMove': plain(screenNow, back),
    'markets.columnSet': plain(screenNow, { ...back, radio: true }),
    'markets.columnPeriod': plain(screenNow, { ...back, radio: true }),
    'markets.condition': { after: async (p) => { await p.waitForSelector('.mk-cond'); await p.keyboard.press('Escape'); await p.waitForSelector('.mk-cond', { state: 'detached' }); } },
    'markets.copyRow': copies((text) => /\t\d+\.\d%\t/.test(text)),
  };
  const inTheMiddle = async (p) => { await set(p, 'profit'); await run(p, 'markets.columnMove', { column: 'roe.t', by: -1 }); await run(p, 'markets.columnPeriod', { column: 'roa.t', period: 'y' }); await calm(p); };
  await t.step('every entry of the column menu', async () => {
    await inTheMiddle(page);
    await right('.mk-head [data-col="netM.t"]')();
    await page.hover(item('Period'));
    await page.waitForSelector(item('Add the quarter beside it'));
    await t.shot(page, 'period-menu');
    await closeMenus(page);
    await clickEvery(t, page, 'markets.header, a column of reports', async () => { await inTheMiddle(page); await right('.mk-head [data-col="netM.t"]')(); }, own, seen, ['markets.sort', 'markets.column', 'markets.columnMove', 'markets.columnSet', 'markets.columnPeriod', 'markets.condition']);
  });
  await t.step('the period of a column, of one more beside it, and of all', async () => {
    await set(page, 'income');
    const choose = async (col, label) => { await right(`.mk-head [data-col="${col}"]`)(); await page.hover(item('Period')); await page.click(item(label)); await calm(page); };
    await choose('revenue.t', 'Quarter');
    t.equal((await heads(page)).filter((c) => c.includes('.')).slice(0, 2), ['revenue.q', 'gross.t'], 'one column');
    await choose('revenue.q', 'Add the year beside it');
    t.equal((await heads(page)).filter((c) => c.includes('.')).slice(0, 3), ['revenue.q', 'revenue.y', 'gross.t'], 'beside');
    await t.shot(page, 'beside');
    await choose('gross.t', 'All columns: year');
    t.equal((await heads(page)).filter((c) => c.includes('.') && !c.endsWith('.y')), [], 'all of the year');
  });
  await t.step('a row is copied', () =>
    clickEvery(t, page, 'markets.stock, columns of reports', async () => { await set(page, 'profit'); await right('.mk-row[aria-rowindex="3"]')(); }, own, seen, ['markets.copyRow']));
  await t.step('the sectors have a yield', async () => {
    const { groups } = await page.evaluate(async () => (await fetch('/api/markets/lists?market=stocks&n=1')).json());
    t.ok(groups.length > 5 && groups.every((g) => g.divYield > 0 && g.divYield < 20), JSON.stringify(groups.map((g) => g.divYield)));
    await run(page, 'markets.movers');
    const cell = page.locator(`.mv-tr[data-group="${groups[0].id}"] [data-col="divYield"]`);
    await cell.scrollIntoViewIfNeeded();
    t.equal(num(await cell.textContent()), Math.round(groups[0].divYield * 10) / 10, 'yield of the largest');
    await t.shot(page, 'sectors');
    await run(page, 'markets.view', { tab: 'screener' });
    await calm(page);
  });
  await t.step('funds have no such columns', async () => {
    await run(page, 'markets.close');
    t.expected.push(/status of 400/);
    const r = await page.evaluate(async () => (await fetch('/api/markets/funds?cols=roe.t')).status);
    t.equal(r, 400, 'asked for by hand');
  });

  await t.step('light theme', async () => {
    const light = await t.open({ theme: 'light' });
    await run(light, 'markets.screener');
    await set(light, 'growth');
    await light.waitForSelector('.mk-head [data-col="revenueG.q"]');
    await t.shot(light, 'light');
    await reset(light);
    // Saved a moment later: what a page before still has to save must not undo what the phone does.
    await until(light, async () => (await (await fetch('/api/state')).json()).prefs['markets.screen'] === undefined);
    await light.context().close();
  });

  await page.context().close();
  const zh = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN' });
  const finger = (selector) => async () => {
    const b = await zh.locator(selector).first().boundingBox();
    await longPress(zh, { x: b.x + Math.min(40, b.width / 2), y: b.y + b.height / 2 });
  };
  await t.step('on a phone, in Chinese', async () => {
    await run(zh, 'markets.screener');
    await set(zh, 'profit');
    await zh.waitForFunction(() => /财报 1,\d{3} 只/.test(document.querySelector('.mk-status')?.textContent), undefined, { timeout: 180_000 }); // alone, this step comes before they are read
    await t.shot(zh, 'phone');
    t.ok(await zh.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the page is not wider than the screen');
    const labels = (await readMenu(zh, finger('.mk-head [data-col="grossM.t"]'))).map((x) => x.label);
    t.equal(labels.filter((x) => !/[\u4e00-\u9fff]/.test(x) && !/^[A-Z/]+$/.test(x)), [], 'English in the menu of a column');
    await run(zh, 'markets.condition', { column: 'grossM.t' });
    await zh.waitForSelector('.mk-cond');
    await t.shot(zh, 'phone-condition');
    await zh.tap('.mk-cond [data-period="q"]');
    await zh.tap('.mk-choices .btn:has-text("≥ 60%")');
    await zh.waitForSelector('[data-cond="grossM.q"]');
    await reset(zh);
  });
  await t.step('every entry of the period by a long press', () =>
    clickEvery(t, zh, 'markets.header, long press', async () => { await inTheMiddle(zh); await finger('.mk-head [data-col="grossM.t"]')(); }, own, seen, ['markets.columnPeriod', 'markets.condition']));

  console.log(`  ${seen.clicked.length} entries clicked, ${seen.disabled.length} greyed out`);
  t.equal(seen.disabled, [], 'entries greyed out');
  t.equal(seen.failures, [], 'entries that do not work');
}

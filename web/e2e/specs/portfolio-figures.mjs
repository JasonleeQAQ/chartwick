/** Figures of portfolios that are easily misread: short positions, shares on credit, prices of past days, dashes with their reasons. */
import { run } from '../checks-panels.mjs';
import { PHONE, until } from '../lib.mjs';
import { drawn } from '../menus.mjs';

const NOW = Date.UTC(2026, 11, 16, 15, 30) / 1000;
export const serverArgs = ['-tick', '0', '-now', String(NOW)];

const field = (name) => `.dialog [data-field="${name}"]`;
const num = (s) => Number(s.replace(/[^\d.−-]/g, '').replace('−', '-'));
const near = (a, b, by = 0.011) => Math.abs(a - b) <= by;

export default async function portfolioFigures(t) {
  const start = async (options) => {
    const page = await t.open(options);
    await page.clock.setFixedTime(new Date(NOW * 1000));
    return page;
  };
  const settled = async (page) => {
    await page.waitForSelector('.pf[data-state="ready"]', { timeout: 60_000 });
    await drawn(page);
  };
  const show = async (page, id, tab = 'holdings') => {
    if ((await page.locator('.pf').count()) === 0) await run(page, 'markets.portfolio');
    await page.waitForSelector(`.pf-chips [data-portfolio="${id}"]`);
    await run(page, 'portfolio.open', { portfolio: id });
    await page.waitForSelector(`.pf-chips [data-portfolio="${id}"].on`);
    await page.click(`.pf-tabs [data-choice="${tab}"]`);
    await page.waitForSelector(`.pf-tabs [data-choice="${tab}"][aria-pressed="true"]`);
    await settled(page);
  };
  const figure = async (page, id) => num(await page.locator(`[data-figure="${id}"] b`).textContent());
  const column = async (page, id) => (await page.locator(`.pf-grid .st-row[data-row] [data-column="${id}"] span:first-child`).allTextContents()).filter((x) => x !== '').map(num);
  /** What was paid on the day: bars with the dividends left in are in the shares of today; 4:1 at the end of August 2025. */
  const closeOf = (page, symbol, date) => page.evaluate(async ([s, d]) => {
    const r = await (await fetch(`/api/bars?symbol=${s}&tf=1D&limit=700&adj=splits`)).json();
    const i = r.t.findIndex((x) => new Date(x * 1000).toISOString().slice(0, 10) === d);
    if (i < 0) throw new Error(`no bar of ${s} on ${d}`);
    return Number((r.c[i] * (d < '2025-08-31' ? 4 : 1)).toFixed(4));
  }, [symbol, date]);

  const page = await start();
  const put = (id, name, txs, more = {}) => page.evaluate(async ([i, data]) => {
    const r = await fetch(`/api/docs/portfolio/${i}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rev: 0, data }) });
    if (!r.ok) throw new Error(await r.text());
  }, [id, { name, currency: 'USD', benchmark: 'TVC:SPX', cash: 'on', riskFree: 2, createdAt: 1, txs: txs.map((x, i) => ({ id: `t${i}`, seq: i, ...x })), ...more }]);

  await t.step('three portfolios: long and short, on credit, and one of today', async () => {
    const at = (s, d) => closeOf(page, s, d).then(String);
    const day = '2026-02-03';
    await put('pboth', 'Both ways', [
      { type: 'deposit', date: '2026-02-02', amount: '10000' },
      { type: 'buy', date: day, symbol: 'US:AAPL', qty: '10', price: await at('US:AAPL', day) },
      { type: 'short', date: day, symbol: 'US:MSFT', qty: '6', price: await at('US:MSFT', day) },
      { type: 'dividend', date: '2026-05-14', symbol: 'US:AAPL', amount: '2.6', fee: '0.39' },
      { type: 'dividend', date: '2026-08-13', symbol: 'US:AAPL', amount: '2.7', fee: '0.41' },
    ]);
    await put('pcredit', 'On credit', [
      { type: 'deposit', date: '2026-02-02', amount: '1000' },
      { type: 'buy', date: day, symbol: 'US:AAPL', qty: '30', price: await at('US:AAPL', day) },
      { type: 'buy', date: day, symbol: 'US:MSFT', qty: '5', price: await at('US:MSFT', day) },
    ]);
    await put('plong', 'Over a year', [
      { type: 'buy', date: '2025-09-03', symbol: 'US:AAPL', qty: '10', price: await at('US:AAPL', '2025-09-03') },
      { type: 'buy', date: day, symbol: 'US:MSFT', qty: '5', price: await at('US:MSFT', day) },
    ], { cash: 'off' });
    await put('ptoday', 'Of today', [{ type: 'deposit', date: '2026-12-16', amount: '500' }]);
    await page.reload();
    await page.waitForFunction(() => window.__chartwick?.chart()?.data.length > 0);
  });

  await t.step('a short position is worth less than nothing, and the parts make the value', async () => {
    await show(page, 'pboth');
    const values = await column(page, 'value');
    t.equal(values.filter((x) => x < 0).length, 1, `one below zero: ${values}`);
    const [value, free, aside] = [await figure(page, 'value'), await figure(page, 'free'), await figure(page, 'aside')];
    t.ok(near(values.reduce((a, b) => a + b, 0) + free + aside, value, 0.03), `${values} + ${free} + ${aside} is not ${value}`);
    const sold = 6 * (await closeOf(page, 'US:MSFT', '2026-02-03'));
    t.ok(near(aside, 2 * sold, 0.02), `set aside: ${aside}, twice ${sold}`);
    await t.shot(page, 'short');
  });

  await t.step('on credit the shares are parts of a hundred, and the cash says so', async () => {
    await show(page, 'pcredit');
    const shares = (await page.locator('.pf-grid .st-row[data-row] [data-column="value"] small').allTextContents()).map(num);
    t.ok(shares.length === 2 && near(shares.reduce((a, b) => a + b, 0), 100, 0.05), `shares ${shares}`);
    t.ok((await figure(page, 'free')) < 0, 'the cash is below zero');
    t.ok((await page.locator('[data-figure="free"] small').textContent()).trim() !== '', 'and says why');
    await t.shot(page, 'credit');
  });

  await t.step('the return a year of a holding, from one year on', async () => {
    await show(page, 'plong');
    const held = (await page.evaluate(async () => (await fetch('/api/portfolios/plong/report')).json())).holdings.find((x) => x.symbol === 'US:AAPL');
    const days = (Date.parse(await page.evaluate(async () => (await (await fetch('/api/portfolios/plong/report')).json()).to)) - Date.parse('2025-09-03')) / 86_400_000;
    // Bought once and still there: the yearly rate has a formula.
    const want = (held.value / (10 * (await closeOf(page, 'US:AAPL', '2025-09-03')))) ** (365 / days) - 1;
    t.ok(days > 365 && near(held.yearly, want, 1e-6), `${held.yearly} after ${days} days, by hand ${want}`);
    const row = (name) => page.locator('.pf-grid [role="row"]', { hasText: name }).locator('[data-column="yearly"]');
    t.ok(near(num(await row('AAPL').textContent()), 100 * want, 0.006), 'and on the page');
    t.equal((await row('MSFT').textContent()).trim(), '—', 'held for less than a year');
    await t.shot(page, 'yearly');
  });

  await t.step('what is to be said stands below: nothing moves when it comes', async () => {
    const top = async () => Math.round((await page.locator('.pf-tabs').boundingBox()).y);
    await show(page, 'ptoday');
    const before = await top();
    await show(page, 'pboth');
    await page.waitForSelector('[data-notice="offers"]');
    t.equal(await top(), before, 'the tabs');
    const [tabs, notice] = [await page.locator('.pf-tabs').boundingBox(), await page.locator('.pf-notices').boundingBox()];
    t.ok(notice.y > tabs.y + tabs.height, 'the notices are below');
  });

  await t.step('no figure is a dash without its reason', async () => {
    await show(page, 'ptoday', 'performance');
    const mute = await page.locator('.pf-tile').evaluateAll((l) => l.filter((x) => x.querySelector('b').textContent === '—' && x.querySelector('small').textContent.trim() === '').map((x) => x.dataset.tile));
    t.equal(mute.filter((x) => x !== 'best' && x !== 'worst'), [], 'dashes without a word');
    await t.shot(page, 'reasons');
  });

  await t.step('beta is the slope through the days of the curve and the benchmark', async () => {
    await show(page, 'pboth', 'performance');
    await page.click('.pf-picks [data-choice="All"]');
    const r = await page.evaluate(async () => (await fetch('/api/portfolios/pboth/report')).json());
    const all = r.spans.find((x) => x.id === 'All');
    const { growth, benchmark } = r.series;
    const steps = (list) => list.slice(1).map((v, i) => v / list[i] - 1);
    // The days before the first purchase are left out.
    const from = growth.findIndex((v) => v !== 1) - 1;
    const [y, x] = [steps(growth.slice(from)), steps(benchmark.slice(from))];
    const mean = (l) => l.reduce((a, b) => a + b, 0) / l.length;
    const [mx, my] = [mean(x), mean(y)];
    const slope = x.reduce((n, v, i) => n + (v - mx) * (y[i] - my), 0) / x.reduce((n, v) => n + (v - mx) ** 2, 0);
    t.ok(near(all.beta, slope, 0.002), `beta ${all.beta}, by hand ${slope}`);
    t.ok(near(num(await page.locator('[data-tile="beta"] b').textContent()), all.beta, 0.006), 'and on the page');
    t.ok(near(num(await page.locator('[data-tile="sortino"] b').textContent()), all.sortino, 0.006), 'Sortino on the page');
    const row = page.locator('.pf-incomes [data-income="2026"]');
    t.equal((await row.locator('td').allTextContents()).map((x) => (x === '' ? 0 : num(x))), [0, 0, 0, 0, 2.21, 0, 0, 2.29, 0, 0, 0, 0, 4.5], 'dividends by month');
    await t.shot(page, 'performance');
    await row.scrollIntoViewIfNeeded();
    await t.shot(page, 'income');
  });

  await t.step('the form offers the close of the day of the trade, in the shares of that day', async () => {
    await run(page, 'portfolio.tx.add', { portfolio: 'pboth', symbol: 'US:AAPL' });
    await page.waitForSelector('.pf-form');
    await page.click('.pf-form [data-choice="buy"]');
    if (!(await page.locator(`${field('symbol')}[data-symbol="US:AAPL"]`).count())) {
      await page.click(field('symbol'));
      await page.fill('.search-dialog input', 'AAPL');
      await page.locator('.search-row[data-symbol="US:AAPL"]').click();
    }
    const day = async (d) => {
      await page.fill(field('date'), d);
      await page.press(field('date'), 'Tab');
      await page.locator('.pf-offer-price', { hasText: d }).waitFor();
    };
    await day('2025-03-04');
    await page.click('.pf-offer-price');
    t.ok(near(Number(await page.inputValue(field('price'))), await closeOf(page, 'US:AAPL', '2025-03-04'), 0.0051), `before the split: ${await page.inputValue(field('price'))}`);
    await t.shot(page, 'offer');
    await day('2026-02-03');
    t.equal(await page.inputValue(field('price')), '', 'the price of the other day is gone');
    await page.click('.pf-offer-price');
    t.ok(near(Number(await page.inputValue(field('price'))), await closeOf(page, 'US:AAPL', '2026-02-03'), 0.0051), 'after it');
    // One's own price stays, whatever the day.
    await page.fill(field('price'), '123.4');
    await day('2026-02-04');
    t.equal(await page.inputValue(field('price')), '123.4', 'a typed price');
    t.ok(await page.locator(field('price')).getAttribute('aria-label'), 'the field has a name');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.pf-dialog', { state: 'detached' });
  });

  await t.step('prices in the list keep their cents', async () => {
    await run(page, 'portfolio.tx.add', { portfolio: 'ptoday' });
    await page.click('.pf-form [data-choice="buy"]');
    await page.click(field('symbol'));
    await page.fill('.search-dialog input', 'AAPL');
    await page.locator('.search-row[data-symbol="US:AAPL"]').click();
    await page.fill(field('date'), '2026-12-15');
    await page.fill(field('qty'), '1');
    await page.fill(field('price'), '200.5');
    await page.click('.pf-dialog .dialog-foot .btn.primary');
    if (await page.locator('.pf-dialog .form-error:not([hidden])').count()) await page.click('.pf-dialog .dialog-foot .btn.primary');
    await page.waitForSelector('.pf-dialog', { state: 'detached' });
    await show(page, 'ptoday', 'transactions');
    await page.locator('.pf-grid [data-column="price"]', { hasText: '200.50' }).waitFor();
  });

  await t.step('the equity of paper trading is read off by the pointer', async () => {
    await page.evaluate(async () => {
      const { accounts } = await (await fetch('/api/paper/accounts')).json();
      for (const side of ['buy', 'sell']) {
        const r = await fetch(`/api/paper/accounts/${accounts[0].id}/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol: 'US:AAPL', side, type: 'market', qty: 3 }) });
        if (!r.ok) throw new Error(await r.text());
      }
    });
    await run(page, 'markets.close');
    await run(page, 'panel.paper');
    await page.click('.paper-tabs [data-tab=account]');
    await page.waitForSelector('.paper-curve svg');
    const box = await page.locator('.paper-curve svg').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    t.ok(/100,000\.00/.test(await page.locator('.paper-curve-read').innerText()), await page.locator('.paper-curve-read').innerText());
    await t.shot(page, 'paper-curve');
  });

  await t.step('phone in Chinese, light', async () => {
    const phone = await start({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    for (const [id, tab] of [['pboth', 'holdings'], ['pcredit', 'breakdown'], ['pboth', 'performance']]) {
      await show(phone, id, tab);
      t.equal(await phone.evaluate(() => document.documentElement.scrollWidth), 390, `the width of ${tab}`);
      await t.shot(phone, `phone-${id}-${tab}`);
    }
    t.equal(await phone.locator('[data-tile="beta"] span').textContent(), '贝塔系数');
    await phone.locator('[data-tile="beta"]').scrollIntoViewIfNeeded();
    await t.shot(phone, 'phone-tiles');
    await run(phone, 'portfolio.tx.add', { portfolio: 'pboth' });
    await phone.waitForSelector('.pf-form');
    await until(phone, async () => document.documentElement.scrollWidth === 390);
    await t.shot(phone, 'phone-form');
  });
}

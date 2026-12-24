/** The table of the holdings: sums, groups, figures of the companies; and the trades of paper trading into a portfolio that is there. */
import { run } from '../checks-panels.mjs';
import { PHONE, until } from '../lib.mjs';
import { drawn } from '../menus.mjs';
import { account } from '../trade.mjs';

const NOW = Date.UTC(2026, 11, 16, 15, 30) / 1000;
export const serverArgs = ['-tick', '0', '-now', String(NOW)];

const num = (s) => Number(s.replace(/[^\d.−-]/g, '').replace('−', '-'));
const near = (a, b, by = 0.011) => Math.abs(a - b) <= by;
const ID = 'ptable';
const stored = async (id) => (await (await fetch(`/api/docs/portfolio/${id}`)).json()).data.txs.map((x) => x.id);

export default async function portfolioTable(t) {
  const start = async (options) => {
    const page = await t.open(options);
    await page.clock.setFixedTime(new Date(NOW * 1000));
    return page;
  };
  const settled = async (page) => {
    await page.waitForSelector('.pf[data-state="ready"]', { timeout: 60_000 });
    await drawn(page);
  };
  const show = async (page) => {
    await run(page, 'markets.portfolio');
    await page.waitForSelector(`.pf-chips [data-portfolio="${ID}"]`);
    await run(page, 'portfolio.open', { portfolio: ID });
    await page.click('.pf-tabs [data-choice="holdings"]');
    await settled(page);
  };
  const cells = async (page, rows, id, part = 'span:first-child') => (await page.locator(`.pf-grid ${rows} [data-column="${id}"] ${part}`).allTextContents()).map(num);
  const sum = (l) => l.reduce((a, b) => a + b, 0);
  const HOLDING = '.st-row[data-row]:not(.pf-group)';
  const wide = (page) => page.evaluate(() => document.documentElement.scrollWidth);

  // About what the fixture has the figures for: a price that is far from it gets no ratio.
  const r = await fetch(`${t.server.url}/__fixture/price`, { method: 'POST', body: JSON.stringify({ symbol: 'US:META', price: 55 }) });
  t.ok(r.ok, 'the price of META');
  const page = await start();
  await t.step('a portfolio with shares, a coin and a short position', async () => {
    const close = (symbol) => page.evaluate(async (s) => {
      const r = await (await fetch(`/api/bars?symbol=${s}&tf=1D&limit=700`)).json();
      return String(r.c[r.t.findIndex((x) => new Date(x * 1000).toISOString().slice(0, 10) === '2026-02-03')]);
    }, symbol);
    const txs = [{ type: 'deposit', date: '2026-02-02', amount: '20000' }];
    for (const [type, symbol, qty] of [['buy', 'US:AAPL', '10'], ['buy', 'US:MSFT', '5'], ['buy', 'US:META', '20'], ['short', 'US:NVDA', '4'], ['buy', 'BITSTAMP:BTCUSD', '0.02']]) txs.push({ type, symbol, qty, date: '2026-02-03', price: await close(symbol) });
    await page.evaluate(async ([i, data]) => {
      const r = await fetch(`/api/docs/portfolio/${i}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rev: 0, data }) });
      if (!r.ok) throw new Error(await r.text());
    }, [ID, { name: 'Savings', currency: 'USD', benchmark: 'TVC:SPX', cash: 'on', riskFree: 2, createdAt: 1, txs: txs.map((x, i) => ({ id: `t${i}`, seq: i, ...x })) }]);
    await page.reload();
    await page.waitForFunction(() => window.__chartwick?.chart()?.data.length > 0);
    await show(page);
    t.equal(await page.locator(`.pf-grid ${HOLDING}`).count(), 5, 'holdings');
  });

  await t.step('the last line is what the rows come to, and with the cash it is the value', async () => {
    for (const id of ['value', 'open', 'total']) {
      const [all] = await cells(page, '.st-foot', id);
      t.ok(near(sum(await cells(page, HOLDING, id)), all, 0.03), `${id}: ${await cells(page, HOLDING, id)} make ${all}`);
    }
    const figure = async (id) => num(await page.locator(`[data-figure="${id}"] b`).textContent());
    const [all] = await cells(page, '.st-foot', 'value');
    t.ok(near(all + (await figure('free')) + (await figure('aside')), await figure('value'), 0.03), 'positions, cash and what is set aside');
    const [foot, grid] = [await page.locator('.pf-grid .st-foot').boundingBox(), await page.locator('.pf-grid').boundingBox()];
    t.ok(foot.y + foot.height <= grid.y + grid.height + 1, 'it is in sight');
    await t.shot(page, 'sums');
  });

  await t.step('groups have their own sums and can be folded', async () => {
    await page.selectOption('[data-pick="by"]', 'kind');
    await page.locator('.pf-group').nth(1).waitFor();
    const [all] = await cells(page, '.st-foot', 'value');
    t.ok(near(sum(await cells(page, '.pf-group', 'value')), all, 0.03), 'the groups make the whole');
    await t.shot(page, 'groups');
    const n = await page.locator(`.pf-grid ${HOLDING}`).count();
    await page.locator('.pf-group').first().click();
    await until(page, ([sel, k]) => document.querySelectorAll(`.pf-grid ${sel}`).length < k, [HOLDING, n]);
    t.equal((await cells(page, '.st-foot', 'value'))[0], all, 'folded, the sum is the same');
    await page.locator('.pf-group').first().click();
    await until(page, ([sel, k]) => document.querySelectorAll(`.pf-grid ${sel}`).length === k, [HOLDING, n]);
  });

  await t.step('the figures of the companies as columns, with those of the whole', async () => {
    await page.selectOption('[data-pick="cols"]', 'financials');
    await until(page, () => /\d/.test(document.querySelector('.pf-grid .st-row[data-row="US:MSFT"] [data-column="revenue"]')?.textContent ?? ''), undefined, { timeout: 30_000 });
    // The first answer says that the filings are being read; later there is a ratio.
    await page.clock.setFixedTime(new Date((NOW + 120) * 1000));
    await page.selectOption('[data-pick="cols"]', 'risk');
    await page.selectOption('[data-pick="cols"]', 'financials');
    await until(page, () => /\d/.test(document.querySelector('.pf-grid .st-row[data-row="US:META"] [data-column="pe"]')?.textContent ?? ''), undefined, { timeout: 30_000 });
    await drawn(page);
    await t.shot(page, 'financials');
    let [worth, earned, n] = [0, 0, 0];
    for (const s of ['US:AAPL', 'US:MSFT', 'US:META']) {
      const row = page.locator(`.pf-grid .st-row[data-row="${s}"]`);
      const [v, pe] = [num(await row.locator('[data-column="value"] span').first().textContent()), await row.locator('[data-column="pe"]').textContent()];
      if (!/\d/.test(pe)) continue; // it earns nothing
      worth += v;
      earned += v / num(pe);
      n++;
    }
    const foot = page.locator('.pf-grid .st-foot [data-column="pe"] span');
    t.ok(near(num(await foot.textContent()), worth / earned, 0.02), `${await foot.textContent()}, by hand ${worth / earned}`);
    t.ok((await foot.getAttribute('data-tip')).includes(String(n)), 'of how many it is');
    for (const set of ['price', 'performance', 'risk', 'technical', 'earnings', 'dividends']) {
      await page.selectOption('[data-pick="cols"]', set);
      await drawn(page);
      t.ok((await page.locator('.pf-grid [role="columnheader"][data-column]').count()) > 3, set);
      t.ok(!/wt\.|undefined|NaN/.test(await page.locator('.pf-grid').innerText()), `${set}: words`);
    }
    await t.shot(page, 'dividends');
    await page.reload();
    await page.waitForFunction(() => window.__chartwick?.chart()?.data.length > 0);
    await show(page);
    t.equal([await page.inputValue('[data-pick="cols"]'), await page.inputValue('[data-pick="by"]')], ['dividends', 'kind'], 'kept');
    await page.selectOption('[data-pick="cols"]', 'position');
    await page.selectOption('[data-pick="by"]', 'holding');
  });

  const order = (symbol, side, qty) => page.evaluate(async ([id, o]) => {
    const r = await fetch(`/api/paper/accounts/${id}/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...o, type: 'market' }) });
    if (!r.ok) throw new Error(await r.text());
  }, [paperId, { symbol, side, qty }]);
  const take = async (p = page) => {
    await run(p, 'portfolio.fromPaper', { portfolio: ID });
    await p.waitForSelector('.pf-paper');
  };
  const go = page.locator('.dialog [data-act="take"]');
  const own = ['t0', 't1', 't2', 't3', 't4', 't5'];
  let paperId = '';

  await t.step('paper trades into it: asked first, only what is not there, one undo', async () => {
    paperId = (await account(page)).id;
    await order('US:AAPL', 'buy', 3);
    await order('US:MSFT', 'buy', 2);
    await take();
    t.equal(await page.inputValue('.pf-paper [data-field="target"]'), ID, 'where to');
    t.ok(/\b2\b.*Savings/.test(await go.textContent()), await go.textContent());
    t.equal(await page.locator('.pf-paper .pf-import-table tbody tr').count(), 2, 'the preview');
    await t.shot(page, 'take');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.pf-paper', { state: 'detached' });
    t.equal(await page.evaluate(stored, ID), own, 'nothing without the button');
    await take();
    await go.click();
    await until(page, async (id) => (await (await fetch(`/api/docs/portfolio/${id}`)).json()).data.txs.length === 8, ID);
    await page.locator('.toast', { hasText: 'Savings' }).getByRole('button', { name: 'Undo' }).click();
    await until(page, async (id) => (await (await fetch(`/api/docs/portfolio/${id}`)).json()).data.txs.length === 6, ID);
    t.equal(await page.evaluate(stored, ID), own, 'one step takes back both, and nothing else');
  });

  await t.step('again: what is there is left out, a later trade is not', async () => {
    await take();
    await go.click();
    await until(page, async (id) => (await (await fetch(`/api/docs/portfolio/${id}`)).json()).data.txs.length === 8, ID);
    await take();
    t.ok(await go.isDisabled(), 'nothing to add');
    await t.shot(page, 'take-nothing');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.pf-paper', { state: 'detached' });
    await order('US:AAPL', 'sell', 5);
    // Without a word where to, it goes where the others are.
    await run(page, 'portfolio.fromPaper');
    await page.waitForSelector('.pf-paper');
    t.equal(await page.inputValue('.pf-paper [data-field="target"]'), ID, 'where the others are');
    t.equal(await page.locator('.pf-paper .pf-import-table tbody tr').count(), 2, 'a sale that turns the position around is two');
    await go.click();
    await until(page, async (id) => (await (await fetch(`/api/docs/portfolio/${id}`)).json()).data.txs.length === 10, ID);
    t.equal(new Set(await page.evaluate(stored, ID)).size, 10, 'each once');
    await settled(page);
    await t.shot(page, 'taken');
  });

  await t.step('phone in Chinese, light', async () => {
    await order('US:MSFT', 'buy', 1);
    const phone = await start({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await show(phone);
    await t.shot(phone, 'phone-sums');
    await phone.selectOption('[data-pick="by"]', 'kind');
    await phone.locator('.pf-group').first().waitFor();
    await t.shot(phone, 'phone-groups');
    await phone.selectOption('[data-pick="cols"]', 'financials');
    await until(phone, () => /\d/.test(document.querySelector('.pf-grid .st-row[data-row="US:AAPL"] [data-column="revenue"]')?.textContent ?? ''), undefined, { timeout: 30_000 });
    await t.shot(phone, 'phone-financials');
    t.equal(await wide(phone), 390, 'the width of the table');
    await take(phone);
    await t.shot(phone, 'phone-take');
    t.equal(await wide(phone), 390, 'the width of the dialog');
    t.equal(await phone.locator('.pf-paper > :not([hidden])').evaluateAll((l) => l.filter((x) => x.getBoundingClientRect().right > 390).map((x) => x.className)), [], 'nothing in it is cut off');
    await phone.selectOption('.pf-paper [data-field="target"]', '');
    await t.shot(phone, 'phone-take-new');
    await phone.keyboard.press('Escape');
  });
}

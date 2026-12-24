/** What is ahead of the holdings, what each has gained, and the quantity that is held set by itself. */
import { run } from '../checks-panels.mjs';
import { PHONE, until } from '../lib.mjs';
import { drawn } from '../menus.mjs';
import { menuAt, menuItem } from '../trade.mjs';

/** Tuesday the 10th of November: US shares went ex on the 9th with 0.25, which is paid on the 13th. */
const NOW = Date.UTC(2026, 10, 10, 16, 0) / 1000;
export const serverArgs = ['-tick', '0', '-now', String(NOW)];

const num = (s) => Number(s.replace(/[^\d.−-]/g, '').replace('−', '-'));

export default async function portfolioUpcoming(t) {
  const start = async (options) => {
    const page = await t.open(options);
    await page.clock.setFixedTime(new Date(NOW * 1000));
    return page;
  };
  const show = async (page, tab) => {
    if ((await page.locator('.pf').count()) === 0) await run(page, 'markets.portfolio');
    await page.waitForSelector('.pf-tabs');
    await page.click(`.pf-tabs [data-choice="${tab}"]`);
    await page.waitForSelector(`.pf-tabs [data-choice="${tab}"][aria-pressed="true"]`);
    await page.waitForSelector('.pf[data-state="ready"]', { timeout: 60_000 });
    await drawn(page);
  };
  const doc = (page) => page.evaluate(async () => (await (await fetch('/api/docs/portfolio/pcoming')).json()).data);
  const page = await start();

  await t.step('reports and dividends ahead, with what is paid out', async () => {
    await page.evaluate(async () => {
      const day = '2026-11-02';
      const txs = [
        { type: 'deposit', date: day, amount: '20000' },
        { type: 'buy', date: day, symbol: 'US:AAPL', qty: '10', price: '180' },
        { type: 'short', date: day, symbol: 'US:AMZN', qty: '6', price: '60' },
        { type: 'buy', date: day, symbol: 'US:GOOG', qty: '4', price: '400' },
        { type: 'sell', date: '2026-11-09', symbol: 'US:GOOG', qty: '4', price: '410' },
        { type: 'buy', date: '2026-11-09', symbol: 'US:TEST', qty: '5', price: '60' },
      ].map((x, i) => ({ id: `t${i}`, seq: i, ...x }));
      const r = await fetch('/api/docs/portfolio/pcoming', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rev: 0, data: { name: 'Mine', currency: 'USD', benchmark: '', cash: 'on', riskFree: 0, createdAt: 1, txs } }) });
      if (!r.ok) throw new Error(await r.text());
    });
    await page.reload();
    await page.waitForFunction(() => window.__chartwick?.chart()?.data.length > 0);
    await show(page, 'upcoming');
    const rows = () => page.locator('.pf-grid [role="row"]').allTextContents();
    await until(page, () => !/Still reading/.test(document.querySelector('.pf-foot').textContent) && document.querySelectorAll('.pf-grid .st-grid-body [role="row"]').length >= 6);
    const all = (await rows()).slice(1);
    const paid = all.filter((x) => /Dividend is paid/.test(x));
    // Bought on the ex-date gets none, sold on it does; who is short pays.
    t.equal(paid.map((x) => [/AAPL|AMZN|GOOG|TEST/.exec(x)[0], num(/[+−][\d.]+$/.exec(x)[0])]).sort(), [['AAPL', 2.5], ['AMZN', -1.5], ['GOOG', 1]], `what is paid: ${all.join(' | ')}`);
    t.ok(paid.every((x) => x.includes('2026-11-13')), `on the 13th: ${paid}`);
    t.ok(all.some((x) => /Earnings report/.test(x) && /AAPL/.test(x)), `a report ahead: ${all}`);
    await t.shot(page, 'upcoming');
    const box = await page.locator('.pf-grid .st-grid-body [role="row"]').first().boundingBox();
    await menuAt(page, { x: box.x + 40, y: box.y + 20 });
    t.ok(await menuItem(page, 'portfolio.holding.set').isVisible(), 'its menu is that of the holding');
    await page.keyboard.press('Escape');
  });

  await t.step('gains as bars, the most first, with what was sold', async () => {
    await show(page, 'breakdown');
    await page.click('.pf-picks [data-choice="gains"]');
    await page.waitForSelector('.pf-parts.gains .pf-part');
    const values = (await page.locator('.gains .pf-part-value').allTextContents()).map(num);
    t.equal(values, [...values].sort((a, b) => b - a), 'the order');
    t.equal(values.length, 4, 'all four, of which one is sold');
    const sold = await page.locator('.gains .pf-part', { hasText: 'sold' }).textContent();
    t.ok(/GOOG/.test(sold) && /\+40\.00/.test(sold), `4 × 10 dollars: ${sold}`);
    await t.shot(page, 'gains');
    await page.locator('.gains .pf-part').first().click({ button: 'right' });
    await menuItem(page, 'portfolio.copyText').waitFor();
    await page.keyboard.press('Escape');
  });

  await t.step('the quantity held is set, and the difference becomes a trade', async () => {
    await show(page, 'holdings');
    const row = page.locator('.pf-grid .st-grid-body [role="row"]', { hasText: 'AAPL' });
    const box = await row.boundingBox();
    await menuAt(page, { x: box.x + 60, y: box.y + 20 });
    await t.shot(page, 'menu');
    await menuItem(page, 'portfolio.holding.set').click();
    await page.waitForSelector('.dialog input.field');
    await page.fill('.dialog input.field', 'ten');
    await page.keyboard.press('Enter');
    await page.locator('.dialog .form-error', { hasText: 'Enter a number' }).waitFor();
    await page.fill('.dialog input.field', '7.5');
    await t.shot(page, 'quantity');
    await page.keyboard.press('Enter');
    await until(page, async () => (await (await fetch('/api/docs/portfolio/pcoming')).json()).data.txs.length === 7);
    const last = (await doc(page)).txs.find((x) => !/^t\d$/.test(x.id));
    t.equal([last.type, last.symbol, last.qty], ['sell', 'US:AAPL', '2.5'], 'the trade');
    t.ok(Number(last.price) > 0, `at the last price: ${last.price}`);
    await page.locator('.toast button', { hasText: 'Undo' }).click();
    await until(page, async () => (await (await fetch('/api/docs/portfolio/pcoming')).json()).data.txs.length === 6);
  });

  await t.step('in Chinese on a phone', async () => {
    const phone = await start({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await show(phone, 'upcoming');
    await until(phone, () => document.querySelectorAll('.pf-grid .st-grid-body [role="row"]').length >= 5);
    await t.shot(phone, 'phone-upcoming');
    await show(phone, 'breakdown');
    await phone.waitForSelector('.pf-parts.gains .pf-part');
    await t.shot(phone, 'phone-gains');
    t.ok((await phone.evaluate(() => document.documentElement.scrollWidth)) <= 390, 'the page is too wide');
  });
}

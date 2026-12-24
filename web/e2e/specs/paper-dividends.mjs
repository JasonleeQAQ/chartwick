/** Dividends of a paper account: earned when the ex-date begins, booked on the day of payment, by a short position paid. */
import { DESKTOP, PHONE, ready } from '../lib.mjs';
import { account, run } from '../trade.mjs';

/** Friday the 6th of November, 1 pm in New York. US shares go ex on Monday the 9th with 0.25, paid on Friday the 13th. */
const NOW = Date.UTC(2026, 10, 6, 18, 0) / 1000;
export const serverArgs = ['-tick', '1s', '-paper-every', '1s', '-now', String(NOW)];

const LONG = 'US:TEST';
const SHORT = 'US:AAPL';
const DAY = 86_400;

export default async function paperDividends(t) {
  const page = await t.open({ viewport: DESKTOP });
  const advance = async (seconds) => {
    const r = await fetch(`${t.server.url}/__fixture/clock`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ advance: seconds }) });
    t.equal(r.status, 200, 'the clock');
  };
  const api = (method, path, body) => page.evaluate(async ([m, p, b]) => {
    const r = await fetch(`/api/paper/${p}`, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) });
    return r.json();
  }, [method, path, body]);
  const until = async (test, what, patience = 20_000) => {
    const end = Date.now() + patience;
    for (;;) {
      const a = await account(page);
      if (test(a)) return a;
      if (Date.now() > end) throw new Error(`${what}: ${JSON.stringify({ positions: a.positions, due: a.due, earned: a.earned, balance: a.balance })}`);
      await page.waitForTimeout(200);
    }
  };
  await ready(page);
  await run(page, 'paper.confirm');
  let start = 0;

  await t.step('a tax on dividends is a setting of the account', async () => {
    await run(page, 'panel.paper');
    await page.waitForSelector('.paper-panel');
    const { id } = await account(page);
    await run(page, 'paper.account.edit', { data: { id } });
    const field = page.locator('.paper-account-dialog').getByLabel('Tax on dividends, %');
    await field.scrollIntoViewIfNeeded();
    await field.fill('20');
    await t.shot(page, 'settings');
    await page.locator('.paper-account-dialog .btn.primary').click();
    await until((a) => a.settings.dividendTax === 20, 'the tax');
    for (const [symbol, side, qty] of [[LONG, 'buy', 10], [SHORT, 'sell', 4]]) await api('POST', `accounts/${id}/orders`, { symbol, side, type: 'market', qty });
    const a = await until((x) => x.positions[LONG] && x.positions[SHORT], 'the positions');
    start = a.balance;
    t.equal(a.due ?? [], [], 'nothing is earned yet');
  });

  await t.step('from the ex-date on they are to come', async () => {
    await advance(3 * DAY);
    // 10 × 0.25 less a fifth; the short one owes 4 × 0.25 whole
    const a = await until((x) => x.due?.length === 2, 'the dividends to come');
    t.equal(a.due.map((d) => [d.symbol, d.qty, d.each, d.tax ?? 0, d.amount]).sort(), [[SHORT, -4, 0.25, 0, -1], [LONG, 10, 0.25, 0.5, 2]], 'what is earned');
    t.equal(a.balance, start, 'nothing is booked before the day of payment');
    await page.click('.paper-tabs [data-tab=account]');
    await page.locator('.paper-coming tbody tr').nth(1).waitFor();
    const text = await page.textContent('.paper-coming');
    t.ok(/2026-11-09/.test(text) && /2026-11-13/.test(text), `the days: ${text}`);
    await t.shot(page, 'coming');
  });

  await t.step('on the day of payment they are booked, once', async () => {
    await advance(4 * DAY);
    const a = await until((x) => x.earned === 1, 'the payment');
    t.equal([Math.round((a.balance - start) * 1e6) / 1e6, a.due ?? []], [1, []], 'the balance');
    await page.locator('.toast', { hasText: 'Dividend' }).first().waitFor();
    await t.shot(page, 'booked');
    await page.locator('.paper-stats [data-stat=dividends]', { hasText: '+1.00' }).waitFor();
    await page.locator('.paper-curve-paid').first().waitFor({ state: 'attached' });
    const at = await page.locator('.paper-curve-paid').first().boundingBox();
    await page.mouse.move(at.x + at.width / 2, at.y - 20);
    await page.locator('.paper-curve-read', { hasText: 'Dividends' }).waitFor();
    await t.shot(page, 'curve');
    await page.click('.paper-tabs [data-tab=history]');
    await page.selectOption('.paper-tools select', 'payouts');
    await page.locator('.paper-body tbody tr').nth(1).waitFor();
    await t.shot(page, 'dividends');
    await page.selectOption('.paper-tools select', 'ledger');
    await page.locator('.paper-body tbody tr', { hasText: 'Dividend' }).nth(1).waitFor();
    await page.click('.paper-tabs [data-tab=journal]');
    await page.locator('.paper-body tbody tr', { hasText: 'Dividend: 10 TEST × 0.25 USD = +2.00 USD after 0.50 USD of tax' }).waitFor();
    await page.locator('.paper-body tbody tr', { hasText: 'Dividend owed for 4 AAPL sold short' }).waitFor();
    await t.shot(page, 'journal');
    // It looks again each second: a day later there is nothing new.
    await advance(DAY);
    await page.waitForTimeout(3000);
    t.equal((await account(page)).earned, 1, 'paid twice');
  });

  await t.step('in Chinese on a phone', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await ready(phone);
    await run(phone, 'panel.paper');
    await phone.waitForSelector('.paper-panel');
    await phone.click('.paper-tabs [data-tab=account]');
    await phone.locator('.paper-stats [data-stat=dividends]').waitFor();
    await t.shot(phone, 'phone-account');
    await phone.click('.paper-tabs [data-tab=history]');
    await phone.selectOption('.paper-tools select', 'payouts');
    await phone.locator('.paper-body tbody tr').nth(1).waitFor();
    await t.shot(phone, 'phone-dividends');
    t.ok((await phone.evaluate(() => document.documentElement.scrollWidth)) <= 390, 'the page is too wide');
  });
}

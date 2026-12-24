/** Two orders of which one cancels the other: from the menu of the chart, in the ticket, on their lines and in the list. */
import { DESKTOP, PHONE, ready, until } from '../lib.mjs';
import { pick } from '../menus.mjs';
import { account, menuAt, menuItem, run, spot } from '../trade.mjs';

export const serverArgs = ['-tick', '1s'];

const SYM = 'US:TEST';
const go = async (page) => {
  await page.evaluate((s) => {
    window.__chartwick.workspace.setSymbol(s);
    window.__chartwick.workspace.setInterval('5m');
  }, SYM);
  await page.waitForFunction((s) => window.__chartwick.chart().symbol === s && window.__chartwick.chart().tf === '5m', SYM);
  await ready(page);
  await page.evaluate(() => window.__chartwick.chart().settings.update({ canvas: { marginTop: 30, marginBottom: 30 } }));
};
const last = (page) => page.evaluate(() => window.__chartwick.chart().data.allSourceBars().at(-1).close);
const near = (a, b, by) => Math.abs(a - b) <= by;

export default async function paperPairs(t) {
  const page = await t.open({ viewport: DESKTOP });
  const price = async (p) => {
    const r = await fetch(`${t.server.url}/__fixture/price`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol: SYM, price: p }) });
    t.equal(r.status, 200, 'the price');
  };
  const orders = async (test, what) => {
    const end = Date.now() + 15_000;
    for (;;) {
      const a = await account(page);
      if (test(a)) return a;
      if (Date.now() > end) throw new Error(`${what}: ${JSON.stringify({ positions: a.positions, orders: a.orders })}`);
      await page.waitForTimeout(100);
    }
  };
  /** The label of an order's line, once the lines stand still */
  const lineOf = async (p, id) => {
    const at = await until(p, async (key) => {
      const look = () => {
        const r = document.querySelector(`.paper-line[data-line="${key}"]:not([hidden]) .paper-line-text`)?.getBoundingClientRect();
        return r && r.width > 0 ? { x: r.left + 8, y: r.top + r.height / 2 } : null;
      };
      const a = look();
      await new Promise((done) => setTimeout(done, 200));
      const b = look();
      return a && b && a.x === b.x && a.y === b.y && b;
    }, id);
    return at;
  };
  await go(page);
  await run(page, 'paper.confirm');
  let base = 0;

  await t.step('the menu of the chart offers a pair around the last price', async () => {
    base = Math.round((await last(page)) * 100) / 100;
    await price(base);
    await until(page, (p) => window.__chartwick.chart().data.allSourceBars().at(-1).close === p, base);
    const above = await spot(page, { back: 30, price: base * 1.008 });
    await menuAt(page, above);
    await menuItem(page, 'paper.at').waitFor();
    await page.locator('.menu').first().getByText('Pair of orders (OCO)').hover();
    await page.locator('.menu [data-item="paper.pair"]').first().waitFor();
    await t.shot(page, 'menu');
    const texts = await page.locator('.menu [data-item="paper.pair"]').allTextContents();
    t.equal(texts.length, 2, `a breakout and a range: ${texts}`);
    await menuItem(page, 'paper.pair', 'Breakout').click();
    const a = await orders((x) => x.orders.length === 2, 'the pair');
    const [buy, sell] = ['buy', 'sell'].map((s) => a.orders.find((o) => o.side === s));
    t.equal([buy.type, sell.type, buy.group === sell.group, Boolean(buy.group)], ['stop', 'stop', true, true], 'two stops of one group');
    t.ok(buy.stop > base && sell.stop < base && near(buy.stop - base, base - sell.stop, 0.011), `as far above as below ${base}: ${buy.stop}, ${sell.stop}`);
    const at = await lineOf(page, buy.id);
    await page.mouse.move(at.x, at.y);
    await page.waitForSelector(`.paper-line.pair[data-line="${sell.id}"]`);
    t.ok(/OCO/.test(await page.textContent(`.paper-line[data-line="${sell.id}"]`)), 'the line does not say that it is one of a pair');
    await t.shot(page, 'lines');
  });

  await t.step('the price reaches one: it fills, and the other is cancelled', async () => {
    const { orders: [one, two] } = await account(page);
    const buy = one.side === 'buy' ? one : two;
    // What a feed says in its first two seconds fills nothing.
    await page.waitForTimeout(2600);
    await price(buy.stop + 0.05);
    const a = await orders((x) => x.positions[SYM], 'the position');
    t.equal([a.orders.length, a.positions[SYM].qty], [0, buy.qty], 'nothing is left of the pair');
    const h = await page.evaluate(async (id) => (await fetch(`/api/paper/accounts/${id}/history`)).json(), a.id);
    t.equal(h.history.filter((o) => o.id === one.id || o.id === two.id).map((o) => [o.side, o.status, o.reason ?? '']).sort(), [['buy', 'filled', ''], ['sell', 'cancelled', 'other_side_filled']], 'how they ended');
    await page.evaluate(async (id) => fetch(`/api/paper/accounts/${id}/reset`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }), a.id);
    await orders((x) => !x.positions[SYM], 'an empty account');
  });

  await t.step('the ticket has a second order; what is not typed follows the first', async () => {
    base = await last(page);
    await run(page, 'paper.order', { side: 'buy', type: 'limit', limit: Math.round(base * 98) / 100 });
    await page.waitForSelector('.paper-ticket');
    t.ok(await page.locator('[data-field="second.price"]').isHidden(), 'the second order is there before it is wanted');
    await page.check('.paper-ticket [data-field=second]');
    t.ok((await page.locator('.paper-types').boundingBox()).height > 24, 'the types of the order are pressed flat');
    const value = (f) => page.inputValue(`.paper-ticket [data-field="${f}"]`);
    t.equal([await value('second.side'), await value('second.type')], ['sell', 'limit'], 'the second order');
    const first = Math.round(base * 98) / 100;
    const now = Number(await page.textContent('.paper-side.buy b'));
    t.ok(near(Number(await value('second.price')), 2 * now - first, 0.02), `as far above ${now}: ${await value('second.price')}`);
    await page.fill('.paper-ticket [data-field=qty]', '7');
    t.equal(await value('second.qty'), '7', 'the quantity follows');
    await page.fill('.paper-ticket [data-field="second.qty"]', '4');
    await page.check('.paper-ticket [data-field=slOn]');
    await page.locator('.paper-second', { hasText: 'Its exits are as far away: SL' }).waitFor();
    await t.shot(page, 'ticket');
    await page.click('.paper-submit');
    const a = await orders((x) => x.orders.length === 2, 'both orders');
    t.equal(a.orders.map((o) => [o.side, o.type, o.qty, o.levels?.length]).sort(), [['buy', 'limit', 7, 1], ['sell', 'limit', 4, 1]], 'the orders');
    const sell = a.orders.find((o) => o.side === 'sell');
    t.ok(sell.levels[0].sl > sell.limit, `the stop loss of the sale is above it: ${JSON.stringify(sell.levels)}`);
    await page.waitForSelector('.paper-ticket', { state: 'detached' });
  });

  await t.step('one that would fill at once is refused with the other', async () => {
    const before = (await account(page)).orders.map((o) => o.id).sort();
    const r = await page.evaluate(async ([id, symbol, p]) => {
      const x = await fetch(`/api/paper/accounts/${id}/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol, side: 'buy', type: 'limit', limit: p * 1.05, qty: 1, oco: { side: 'sell', type: 'stop', stop: p * 0.9, qty: 1 } }) });
      return x.json();
    }, [(await account(page)).id, SYM, base]);
    t.equal([r.order?.status, r.order?.reason], ['rejected', 'pair_fills_at_once'], 'the answer');
    t.equal((await account(page)).orders.map((o) => o.id).sort(), before, 'the orders there were');
    await page.locator('.toast', { hasText: 'would fill at once' }).waitFor();
    await page.locator('.toast .icon-btn, .toast button').first().click();
  });

  await t.step('on the line: separate, join again, cancel both', async () => {
    let a = await account(page);
    const [buy, sell] = ['buy', 'sell'].map((s) => a.orders.find((o) => o.side === s));
    await menuAt(page, await lineOf(page, buy.id));
    await t.shot(page, 'line-menu');
    t.ok(await menuItem(page, 'paper.cancelPair').isVisible(), 'both cannot be cancelled');
    await menuItem(page, 'paper.unlink').click();
    a = await orders((x) => x.orders.every((o) => !o.group), 'the orders by themselves');
    t.equal(a.orders.length, 2, 'both still wait');
    await menuAt(page, await lineOf(page, sell.id));
    t.equal(await page.locator('.menu [data-item="paper.unlink"], .menu [data-item="paper.cancelPair"]').count(), 0, 'dead entries');
    await pick(page, 'paper.link');
    await orders((x) => x.orders[0]?.group && x.orders[0].group === x.orders[1]?.group, 'the pair again');
    await run(page, 'panel.paper');
    await page.click('.paper-tabs [data-tab=orders]');
    await page.locator('.paper-body tbody tr', { hasText: 'Limit · OCO' }).nth(1).waitFor();
    await t.shot(page, 'orders');
    // Modifying one says what it is a pair with.
    await page.locator('.paper-body tbody tr', { hasText: 'Sell' }).locator('[data-command="paper.modify"]').click();
    await page.locator('.paper-ticket', { hasText: 'One cancels the other: Buy limit' }).waitFor();
    t.equal(await page.locator('.paper-ticket [data-field=second]').count(), 0, 'a third order');
    await page.keyboard.press('Escape');
    const row = await page.locator('.paper-body tbody tr', { hasText: 'Sell' }).boundingBox();
    await menuAt(page, { x: row.x + 60, y: row.y + row.height / 2 });
    await menuItem(page, 'paper.cancelPair').click();
    await orders((x) => x.orders.length === 0, 'none left');
    await run(page, 'panel.paper');
  });

  await t.step('light and Chinese, on a phone, by long press', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await go(phone);
    const p = await last(phone);
    await menuAt(phone, await spot(phone, { back: 15, price: p * 1.006 }), true);
    await pick(phone, 'paper.pair', '区间');
    const a = await orders((x) => x.orders.length === 2, 'the pair');
    t.equal(a.orders.map((o) => o.type), ['limit', 'limit'], 'two limits');
    await lineOf(phone, a.orders[0].id);
    await t.shot(phone, 'phone-lines');
    await menuAt(phone, await lineOf(phone, a.orders[0].id), true);
    await t.shot(phone, 'phone-line-menu');
    await menuItem(phone, 'paper.cancelPair').tap();
    await orders((x) => x.orders.length === 0, 'none left');
    await menuAt(phone, await spot(phone, { back: 15, price: p * 1.006 }), true);
    await pick(phone, 'paper.order', '下单窗口中设置');
    await phone.waitForSelector('.paper-ticket');
    t.ok(await phone.isChecked('.paper-ticket [data-field=second]'), 'the second order is not switched on');
    await phone.locator('.paper-second').scrollIntoViewIfNeeded();
    await t.shot(phone, 'phone-ticket');
    t.ok((await phone.evaluate(() => document.documentElement.scrollWidth)) <= 390, 'the page is too wide');
  });
}

import { DESKTOP, PHONE, ready, until as settled } from '../lib.mjs';
import { closeDialog, openSettings, setField } from '../chart.mjs';
import { closeMenus } from '../menus.mjs';
import { account, menuAt, menuItem, run, spot } from '../trade.mjs';
import { draw, drawings, plot } from './drawing.mjs';
import { spot as drawingSpot } from './drawing-menu.mjs';

/** Few ticks: on a busy machine the price must not wander to an order while the spec looks at it. */
export const serverArgs = ['-tick', '1s'];

const SYM = 'US:TEST';
const go = async (page, symbol = SYM, tf = '5m') => {
  await page.evaluate(([s, i]) => {
    window.__chartwick.workspace.setSymbol(s);
    window.__chartwick.workspace.setInterval(i);
  }, [symbol, tf]);
  await page.waitForFunction(([s, i]) => window.__chartwick.chart().symbol === s && window.__chartwick.chart().tf === i, [symbol, tf]);
  await ready(page);
};
const last = (page) => page.evaluate(() => window.__chartwick.chart().data.allSourceBars().at(-1).close);
const lines = (page) => page.evaluate(() => window.__chartwick.chart().plugin('paper-lines').items().map((l) => ({ key: l.key, kind: l.kind, field: l.field, price: l.price, type: l.order?.type, side: l.order?.side, role: l.order?.role, id: l.order?.id })));
/** The server's answer comes before the lines are drawn anew: wait until they show it and stand still. */
const still = (page) => page.evaluate(async () => {
  const look = () => [...document.querySelectorAll('.paper-line')].map((e) => `${e.dataset.line} ${e.hidden} ${e.style.transform}`).join();
  for (let was = null, same = 0, i = 0; same < 3 && i < 100; i++) {
    const now = look();
    same = now === was ? same + 1 : 0;
    was = now;
    await new Promise((r) => setTimeout(r, 50));
  }
});
/** Client position of a line's label text, or of its line further left. */
const lineAt = async (page, key, onLabel = true) => {
  await page.waitForSelector(`.paper-line[data-line="${key}"] .paper-line-text`);
  await still(page);
  return page.evaluate(([k, label]) => {
    const r = document.querySelector(`.paper-line[data-line="${k}"] .paper-line-text`).getBoundingClientRect();
    if (label) return { x: r.left + 8, y: r.top + r.height / 2 };
    // Labels make room for each other: the line itself is at its price.
    const c = window.__chartwick.chart();
    const { price } = c.plugin('paper-lines').items().find((l) => l.key === k);
    return { x: r.left - 150, y: c.root.getBoundingClientRect().top + c.panes.rects()[0].top + c.mainSeries().priceToCoordinate(price) };
  }, [key, onLabel]);
};
/** Middle of a button on a line. A change of the account draws the lines anew, so the button is looked up and measured at once. */
const buttonAt = async (page, selector) => (await still(page), await page.waitForFunction((s) => {
  const r = document.querySelector(s)?.getBoundingClientRect();
  return r && r.width > 0 && { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}, selector, { timeout: 10_000 })).jsonValue();
const drag = async (page, from, to, { shift = false } = {}) => {
  await page.mouse.move(from.x, from.y);
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(from.x + ((to.x ?? from.x) - from.x) * (i / 6), from.y + (to.y - from.y) * (i / 6));
  await page.mouse.up();
  if (shift) await page.keyboard.up('Shift');
};
const until = async (page, test, what) => {
  const end = Date.now() + 10_000;
  for (;;) {
    const a = await account(page);
    if (test(a)) return a;
    if (Date.now() > end) throw new Error(`${what}: ${JSON.stringify({ positions: a.positions, orders: a.orders })}`);
    await page.waitForTimeout(100);
  }
};
const confirm = (page) => page.locator('.dialog .btn.primary, .dialog .btn.danger').last().click();
const clear = async (page) => {
  await page.evaluate(async () => {
    const { accounts } = await (await fetch('/api/paper/accounts')).json();
    for (const a of accounts) await fetch(`/api/paper/accounts/${a.id}/reset`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  });
  await page.waitForFunction(() => window.__chartwick.chart().plugin('paper-lines').items().length === 0);
};

export default async function (t) {
  const page = await t.open({ viewport: DESKTOP });
  await go(page);
  // Lines do not widen the scale: a trailing stop that follows the price must stay in sight.
  await page.evaluate(() => window.__chartwick.chart().settings.update({ canvas: { marginTop: 25, marginBottom: 25 } }));

  await t.step('the menu offers the order that would wait at the clicked price', async () => {
    const p = await last(page);
    const below = await spot(page, { back: 30, price: p * 0.992 });
    await menuAt(page, below);
    const text = await page.locator('.menu [data-item="paper.at"]').allTextContents();
    t.ok(/Buy limit/.test(text[0]) && /Sell stop/.test(text[1]), `below the market: ${text}`);
    await t.shot(page, 'menu');
    await menuItem(page, 'paper.at', 'Buy limit').click();
    await page.waitForSelector('.dialog .paper-ask');
    t.ok(/play money/.test(await page.textContent('.paper-ask')), 'the question does not say that it is paper');
    await t.shot(page, 'confirm');
    await page.check('.paper-ask input');
    await confirm(page);
    const a = await until(page, (x) => x.orders.length === 1, 'the order');
    t.equal([a.orders[0].type, a.orders[0].side, a.orders[0].qty], ['limit', 'buy', 1], 'the order');
    await page.waitForSelector('.paper-line.order');
    // From here on nothing asks any more.
    const above = await spot(page, { back: 30, price: p * 1.004 });
    await menuAt(page, above);
    const up = await page.locator('.menu [data-item="paper.at"]').allTextContents();
    t.ok(/Buy stop/.test(up[0]) && /Sell limit/.test(up[1]), `above the market: ${up}`);
    await menuItem(page, 'paper.at', 'Buy stop').click();
    await until(page, (x) => x.orders.some((o) => o.type === 'stop'), 'the stop');
  });

  await t.step('from the price axis, and with the ticket', async () => {
    const p = await last(page);
    await menuAt(page, await spot(page, { price: p * 1.003, axis: true }));
    await page.locator('.menu-item').filter({ hasText: 'Order at this price' }).click();
    await menuItem(page, 'paper.at', 'Sell limit').click();
    const { orders } = await until(page, (x) => x.orders.length === 3, 'the third order');
    // Clear of the line of the first order, whatever the ticks did meanwhile
    await menuAt(page, await spot(page, { back: 30, price: orders[0].limit + 0.12 }));
    await menuItem(page, 'paper.order').click();
    await page.waitForSelector('.paper-ticket');
    t.equal(await page.evaluate(() => document.querySelector('.paper-types .active').dataset.type), 'limit', 'the type');
    await page.fill('.paper-ticket [data-field=qty]', '10');
    await page.check('.paper-ticket [data-field=tpOn]');
    await page.check('.paper-ticket [data-field=slOn]');
    await page.fill('.paper-ticket [data-field=tp]', (p * 1.001).toFixed(2));
    await page.waitForSelector('.paper-ticket [data-info=ratio]');
    await t.shot(page, 'ticket');
    await page.click('.paper-submit');
    await page.waitForFunction(() => !document.querySelector('.paper-ticket'));
    const a = await until(page, (x) => x.orders.length === 4, 'the ticket');
    const o = a.orders.at(-1);
    t.ok(o.levels[0].tp > o.limit && o.levels[0].sl < o.limit, `levels ${JSON.stringify(o)}`);
    await page.waitForFunction(() => document.querySelectorAll('.paper-line.level').length === 2);
    await t.shot(page, 'lines');
  });

  await t.step('from the “+” at the price axis', async () => {
    const at = await spot(page, { back: 30, price: (await last(page)) * 1.0035 });
    await page.mouse.move(at.x, at.y);
    await page.waitForSelector('.plus-btn:not([hidden])');
    await page.click('.plus-btn');
    const text = await page.locator('.menu [data-item="paper.at"]').allTextContents();
    t.ok(/Buy stop/.test(text[0]) && /Sell limit/.test(text[1]), `the “+” offers ${text}`);
    await t.shot(page, 'plus');
    const before = (await account(page)).orders.length;
    await menuItem(page, 'paper.at', 'Sell limit').click();
    const a = await until(page, (x) => x.orders.length === before + 1, 'the order of the “+”');
    await page.evaluate(([id, order]) => fetch(`/api/paper/accounts/${id}/orders/${order}`, { method: 'DELETE' }), [a.id, a.orders.at(-1).id]);
    await until(page, (x) => x.orders.length === before, 'its end');
  });

  await t.step('lines are dragged; with Shift the exits come along', async () => {
    const o = (await lines(page)).find((l) => l.kind === 'order' && l.type === 'limit' && l.side === 'buy');
    const from = await lineAt(page, o.key, false);
    await drag(page, from, { y: from.y + 25 });
    let a = await until(page, (x) => x.orders.find((y) => y.id === o.id)?.limit < o.price, 'the dragged order');
    const e = a.orders.find((x) => x.levels);
    const grip = await lineAt(page, e.id);
    await drag(page, grip, { y: grip.y - 20 }, { shift: true });
    a = await until(page, (x) => x.orders.find((y) => y.id === e.id)?.limit > e.limit, 'the group');
    const n = a.orders.find((x) => x.id === e.id);
    const by = n.limit - e.limit;
    t.ok(Math.abs(n.levels[0].tp - e.levels[0].tp - by) < 0.011 && Math.abs(n.levels[0].sl - e.levels[0].sl - by) < 0.011, `exits moved by ${n.levels[0].tp - e.levels[0].tp}, entry by ${by}`);
    const tp = await lineAt(page, `${e.id}:tp0`);
    await drag(page, tp, { y: tp.y - 15 });
    await until(page, (x) => x.orders.find((y) => y.id === e.id)?.levels[0].tp > n.levels[0].tp, 'the target');
    // The stop is held while the target is changed on another device: letting go moves the stop and leaves the target.
    a = await account(page);
    const { levels } = a.orders.find((y) => y.id === e.id);
    const elsewhere = Math.round((levels[0].tp + 0.5) * 100) / 100;
    const sl = await lineAt(page, `${e.id}:sl0`);
    await page.mouse.move(sl.x, sl.y);
    await page.mouse.down();
    await page.mouse.move(sl.x, sl.y + 8);
    const status = await page.evaluate(async ([acc, id, l]) => (await fetch(`/api/paper/accounts/${acc}/orders/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ levels: l }) })).status, [a.id, e.id, [{ ...levels[0], tp: elsewhere }]]);
    t.equal(status, 200, 'the change elsewhere');
    await page.waitForFunction(([id, tp]) => window.__chartwick.chart().plugin('paper-lines').account().orders.find((y) => y.id === id)?.levels[0].tp === tp, [e.id, elsewhere]);
    await page.mouse.move(sl.x, sl.y + 24, { steps: 4 });
    await page.mouse.up();
    a = await until(page, (x) => x.orders.find((y) => y.id === e.id)?.levels[0].sl < levels[0].sl, 'the stop');
    t.equal(a.orders.find((y) => y.id === e.id).levels[0].tp, elsewhere, 'the target changed elsewhere');
  });

  await t.step('every item of an order’s menu works', async () => {
    const [o] = (await lines(page)).filter((l) => l.type === 'stop');
    const open = async (key = o.key) => menuAt(page, await lineAt(page, key));
    await open();
    await t.shot(page, 'order-menu');
    t.ok((await page.locator('.menu [data-item="paper.summary"]').textContent()).includes('Buy stop'), 'no summary');
    await menuItem(page, 'paper.trailing').click();
    await until(page, (x) => x.orders.find((y) => y.id === o.id)?.type === 'trailing', 'trailing');
    await page.waitForFunction((id) => window.__chartwick.chart().plugin('paper-lines').items().some((l) => l.key === id && l.order.type === 'trailing'), o.id);
    await open();
    await menuItem(page, 'paper.trailing').click();
    await until(page, (x) => x.orders.find((y) => y.id === o.id)?.type === 'stop', 'fixed again');
    await open();
    await menuItem(page, 'paper.modify', 'Modify').click();
    await page.fill('.paper-ticket [data-field=qty]', '7');
    await page.click('.paper-submit');
    await until(page, (x) => x.orders.find((y) => y.id === o.id)?.qty === 7, 'the quantity');
    await open();
    await menuItem(page, 'paper.modify', 'Add take profit').click();
    await page.check('.paper-ticket [data-field=slOn]');
    await page.click('.paper-submit');
    await until(page, (x) => x.orders.find((y) => y.id === o.id)?.levels?.[0]?.sl > 0, 'the added stop');
    await page.waitForSelector(`.paper-line[data-line="${o.id}:sl0"]`);
    await open(`${o.id}:sl0`);
    await menuItem(page, 'paper.cancel', 'Remove').click();
    await until(page, (x) => !x.orders.find((y) => y.id === o.id)?.levels?.length, 'the removed stop');
    await open();
    await menuItem(page, 'alert.create').click();
    await page.waitForSelector('.dialog');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.dialog'));
    await open();
    await menuItem(page, 'paper.cancel', 'Cancel order').click();
    await until(page, (x) => !x.orders.some((y) => y.id === o.id), 'the cancelled order');
    const [other] = (await lines(page)).filter((l) => l.kind === 'order');
    await open(other.key);
    await menuItem(page, 'paper.cancelSymbol').click();
    await until(page, (x) => x.orders.length === 0, 'all cancelled');
  });

  await t.step('the buttons trade at the market, the position has a line', async () => {
    await clear(page); // a tick may have filled one of the orders
    await page.fill('.paper-quick-qty', '10');
    await page.keyboard.press('Tab');
    await page.click('.paper-quick.buy');
    const a = await until(page, (x) => x.positions[SYM]?.qty === 10, 'the position');
    t.ok(a.positions[SYM].avg > 0, 'no price');
    await page.waitForSelector('.paper-line.position');
    await page.waitForSelector('.toast');
    await t.shot(page, 'position');
  });

  await t.step('exits are pulled out of the position, and dragged', async () => {
    for (const [kind, dy] of [['tp', -70], ['sl', 70]]) {
      const from = await buttonAt(page, `.paper-line.position [data-action=${kind}]`);
      await drag(page, from, { y: from.y + dy });
      await until(page, (x) => x.orders.some((o) => o.role === kind), kind);
    }
    let a = await account(page);
    t.equal(a.orders.map((o) => o.role).sort(), ['sl', 'tp'], 'exits');
    t.ok(a.orders[0].group && a.orders[0].group === a.orders[1].group, 'they do not cancel each other');
    const tp = a.orders.find((o) => o.role === 'tp');
    await page.waitForSelector(`.paper-line[data-line="${tp.id}"]`);
    const at = await lineAt(page, tp.id);
    await drag(page, at, { y: at.y - 25 });
    a = await until(page, (x) => x.orders.find((o) => o.id === tp.id)?.limit > tp.limit, 'the dragged target');
    await t.shot(page, 'protected');
  });

  await t.step('a screenshot shows what is written on the lines, or no lines', async () => {
    /** What the picture says, and how many pixels of the position's colour it has. */
    const picture = () => page.evaluate(async () => {
      const own = CanvasRenderingContext2D.prototype.fillText;
      const said = [];
      CanvasRenderingContext2D.prototype.fillText = function (text, ...at) { said.push(String(text)); return own.call(this, text, ...at); };
      const blob = new Promise((done) => { const make = URL.createObjectURL; URL.createObjectURL = (b) => { URL.createObjectURL = make; done(b); return make.call(URL, b); }; });
      await window.__chartwick.commands.run('chart.screenshot.save');
      const img = await createImageBitmap(await blob);
      CanvasRenderingContext2D.prototype.fillText = own;
      const ctx = new OffscreenCanvas(img.width, img.height).getContext('2d');
      ctx.drawImage(img, 0, 0);
      const [r, g, b] = getComputedStyle(document.querySelector('.paper-line.position .paper-line-text')).backgroundColor.match(/\d+/g).map(Number);
      const d = ctx.getImageData(0, 0, img.width, img.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] === r && d[i + 1] === g && d[i + 2] === b) n++;
      return { said, n };
    });
    const text = await page.textContent('.paper-line.position .paper-line-text');
    const on = await picture();
    t.ok(on.said.includes(text), `"${text}" is not on the picture`);
    await openSettings(page, 'trading');
    await setField(page, 'trading.pictures', false);
    await closeDialog(page);
    const off = await picture();
    t.ok(!off.said.includes(text) && off.n < on.n / 2, `lines on the picture: ${off.n} of ${on.n} points`);
    t.ok(await page.evaluate(() => window.__chartwick.chart().mainSeries().priceLines().filter((l) => String(l.options().id).startsWith('paper:')).every((l) => l.options().lineVisible)), 'the lines are gone from the chart');
    await openSettings(page, 'trading');
    await setField(page, 'trading.pictures', true);
    await closeDialog(page);
  });

  await t.step('lines drawn anew under a pressed button lose neither the drag nor the click', async () => {
    const anew = (marginTop) => page.evaluate((m) => window.__chartwick.chart().settings.update({ canvas: { marginTop: m } }), marginTop);
    const stop = (x) => x.orders.find((o) => o.role === 'sl')?.stop;
    const before = stop(await account(page));
    const sl = await buttonAt(page, '.paper-line.position [data-action=sl]');
    await page.mouse.move(sl.x, sl.y);
    await page.mouse.down();
    await anew(26);
    await page.waitForTimeout(100);
    for (let i = 1; i <= 6; i++) await page.mouse.move(sl.x, sl.y + i * 18);
    await page.mouse.up();
    await until(page, (x) => stop(x) !== undefined && stop(x) !== before, 'the stop after a redraw');
    const tp = await buttonAt(page, '.paper-line.position [data-action=tp]');
    await page.mouse.move(tp.x, tp.y);
    await page.mouse.down();
    await anew(25);
    await page.waitForTimeout(100);
    await page.mouse.up();
    await page.waitForSelector('.paper-ticket');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.dialog'));
  });

  await t.step('every item of the position’s menu works', async () => {
    const open = async () => menuAt(page, await lineAt(page, 'position'));
    await open();
    await t.shot(page, 'position-menu');
    await menuItem(page, 'paper.protect').click();
    await page.waitForSelector('.paper-ticket');
    t.ok(await page.isChecked('.paper-ticket [data-field=tpOn]'), 'the target is not in the dialog');
    await page.selectOption('.paper-ticket [data-field=exitUnit]', 'percent');
    await page.fill('.paper-ticket [data-field=tp]', '5');
    await t.shot(page, 'protect');
    await page.locator('.dialog-foot .btn.primary').click();
    await until(page, (x) => ((o) => o && Math.abs(o.limit / x.positions[SYM].avg - 1.05) < 0.001)(x.orders.find((y) => y.role === 'tp')), 'five percent');
    await open();
    await page.locator('.menu').getByText('Close part…').first().hover();
    await menuItem(page, 'paper.closePart', '50%').click();
    await until(page, (x) => x.positions[SYM]?.qty === 5, 'half');
    t.ok((await account(page)).orders.every((o) => o.qty === 5), 'the exits did not follow');
    await open();
    await menuItem(page, 'paper.reverse').click();
    await until(page, (x) => x.positions[SYM]?.qty === -5, 'reversed');
    await page.waitForFunction(() => /Short/.test(document.querySelector('.paper-line.position')?.textContent ?? ''));
    await open();
    await menuItem(page, 'paper.order').click();
    await page.waitForSelector('.paper-ticket');
    await page.keyboard.press('Escape');
    await open();
    await menuItem(page, 'paper.close').click();
    await until(page, (x) => !x.positions[SYM], 'closed');
  });

  await t.step('an order is filled by the ticks, and the fill is marked', async () => {
    const p = await last(page);
    const limit = Number((p * 1.002).toFixed(2));
    await page.evaluate(async ([symbol, stop]) => {
      const { accounts } = await (await fetch('/api/paper/accounts')).json();
      await fetch(`/api/paper/accounts/${accounts[0].id}/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol, side: 'buy', type: 'limit', qty: 3, limit: stop }) });
    }, [SYM, limit]);
    await until(page, (x) => x.positions[SYM]?.qty === 3, 'filled');
    await page.waitForFunction(() => window.__chartwick.chart().plugin('paper-marks').list().length >= 5);
    const m = await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const x = c.plugin('paper-marks').list().at(-1);
      const r = c.root.getBoundingClientRect();
      const pane = c.panes.rects()[0];
      return { x: r.left + pane.left + x.x, y: r.top + pane.top + x.y + (x.fill.side === 'buy' ? 8 : -8) };
    });
    await page.mouse.move(m.x, m.y);
    await page.waitForSelector('.paper-tip:not([hidden])');
    await t.shot(page, 'mark');
    await menuAt(page, m);
    await menuItem(page, 'paper.fill.details').click();
    await page.waitForSelector('.dialog .paper-info');
    await page.keyboard.press('Escape');
  });

  await t.step('the panel shows positions, orders, history, statistics and the journal', async () => {
    await page.evaluate(() => window.__chartwick.commands.run('panel.paper'));
    await page.waitForSelector('.paper-panel tbody tr[data-key]');
    await t.shot(page, 'panel-positions');
    const out = await page.evaluate(() => {
      const body = document.querySelector('.paper-body');
      body.style.width = '700px';
      const inside = [...body.querySelectorAll('.paper-row-actions .icon-btn')].filter((b) => b.getBoundingClientRect().right > body.getBoundingClientRect().right).length;
      const cut = body.scrollWidth > body.clientWidth || [...body.querySelectorAll('*')].some((e) => e.scrollWidth > e.clientWidth + 1);
      body.style.width = '';
      return { inside, cut };
    });
    t.equal(out, { inside: 0, cut: true }, 'the buttons of a row stay in sight in a narrow panel');
    for (const tab of ['orders', 'history', 'account', 'journal']) {
      await page.click(`.paper-tabs [data-tab=${tab}]`);
      if (tab === 'orders') await page.selectOption('.paper-tools select', 'all');
      await page.waitForSelector(tab === 'account' ? '.paper-stats' : '.paper-panel tbody tr[data-key]');
      await t.shot(page, `panel-${tab}`);
    }
    t.ok(!/paper\.|undefined|NaN/.test(await page.textContent('.paper-panel')), 'raw texts in the panel');
    await page.click('.paper-tabs [data-tab=history]');
    await page.waitForSelector('.paper-panel tbody tr[data-key]');
    // Trades, fills and the balance are the server's, number by number.
    const kept = await page.evaluate(async (id) => (await fetch(`/api/paper/accounts/${id}/history`)).json(), (await account(page)).id);
    const written = (v) => Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const says = { trades: (x) => [String(x.qty), written(x.entry), written(x.exit), written(x.pnl)], fills: (x) => [String(x.qty), written(x.price)], ledger: (x) => [written(x.amount), written(x.after)] };
    for (const [view, parts] of Object.entries(says)) {
      await page.selectOption('.paper-tools select', view);
      t.ok(kept[view].length > 0, `the server has no ${view}`);
      await settled(page, (n) => document.querySelectorAll('.paper-panel tbody tr[data-key]').length === n, kept[view].length);
      const rows = await page.locator('.paper-panel tbody tr[data-key]').evaluateAll((l) => l.map((r) => Array.from(r.cells, (c) => c.textContent)));
      const missing = kept[view].filter((x) => !rows.some((r) => parts(x).every((p) => r.some((c) => c.replace(/[^\d.,]/g, '') === p))));
      t.equal(missing, [], `${view} of the server that no row shows`);
    }
    await page.selectOption('.paper-tools select', 'trades');
    await page.waitForSelector('.paper-panel tbody tr[data-key]');
    const [file] = await Promise.all([page.waitForEvent('download'), page.click('.paper-tools [data-command="paper.export"]')]);
    t.ok(file.suggestedFilename().endsWith('.csv'), 'no CSV');
    await page.locator('.paper-panel thead').click({ button: 'right' });
    await menuItem(page, 'paper.column', 'Commission').click();
    await page.waitForFunction(() => !/Commission/.test(document.querySelector('.paper-panel thead').textContent));
    t.equal(await menuItem(page, 'paper.column', 'Commission').getAttribute('aria-checked'), 'false', 'the tick in the open menu');
    await closeMenus(page);
    await page.click('.paper-tabs [data-tab=positions]');
    await page.locator('.paper-panel tbody tr[data-key]').first().click({ button: 'right' });
    await menuItem(page, 'paper.close').click();
    await until(page, (x) => !x.positions[SYM], 'closed from the table');
  });

  await t.step('accounts are made, changed, reset, restored and deleted', async () => {
    const menu = async (id, text) => {
      await page.click('.paper-panel [data-open=account]');
      await menuItem(page, id, text).click();
    };
    await page.click('.paper-panel [data-open=account]');
    await t.shot(page, 'account-menu');
    await menuItem(page, 'paper.account.new').click();
    await page.waitForSelector('.paper-account-dialog');
    await page.fill('.paper-account-dialog [data-key=name] input', 'Second');
    await page.fill('.paper-account-dialog [data-key=start] input', '5000');
    await page.check('.paper-account-dialog [data-key="goal.on"] input');
    await t.shot(page, 'account-new');
    await page.locator('.dialog-foot .btn.primary').click();
    await page.waitForFunction(() => /Second/.test(document.querySelector('.paper-panel [data-open=account]').textContent));
    await page.waitForSelector('.paper-goal:not([hidden])');
    await menu('paper.account.select', 'Paper account');
    await page.waitForFunction(() => !/Second/.test(document.querySelector('.paper-panel [data-open=account]').textContent));
    await menu('paper.account.reset');
    await page.waitForSelector('.paper-warning');
    await page.fill('.paper-account-dialog [data-key=start] input', '20000');
    await page.locator('.dialog-foot .btn.primary').click();
    await until(page, (x) => x.balance === 20000, 'reset');
    await menu('paper.account.backups');
    await page.locator('.paper-backup .btn').first().click();
    await settled(page, async () => (await (await fetch('/api/paper/accounts')).json()).accounts.length === 3);
    await page.waitForFunction(() => window.document.querySelector('.paper-panel [data-open=account]') !== null);
    await menu('paper.account.delete');
    await page.locator('.dialog .btn.danger').click();
    await settled(page, async () => (await (await fetch('/api/paper/accounts')).json()).accounts.length === 2);
  });

  await t.step('the ticket takes every type, unit and validity, and keeps presets', async () => {
    await clear(page);
    const sel = (label, value) => page.selectOption(`.paper-ticket select[aria-label="${label}"]:visible`, value);
    const type = (x) => page.click(`.paper-types [data-type=${x}]`);
    const send = async (what) => {
      const n = (await account(page)).orders.length;
      await page.click('.paper-submit');
      await page.waitForFunction(() => !document.querySelector('.paper-ticket'));
      return (await until(page, (x) => x.orders.length > n, what)).orders.at(-1);
    };
    const near = (a, b, by, what) => t.ok(Math.abs(a - b) <= by, `${what}: ${a}, not ${b}`);
    const open = async () => {
      await run(page, 'paper.order', { side: 'buy', type: 'limit' });
      await page.waitForSelector('.paper-ticket');
    };

    // 100 ticks under the price, for 1,000 dollars, for the week
    await open();
    await sel('price', 'ticks');
    await page.fill('.paper-ticket [data-field=limit]', '-100');
    await sel('Quantity', 'value');
    await page.fill('.paper-ticket [data-field=qty]', '1000');
    await sel('Valid', 'week');
    let p = await last(page);
    let o = await send('ticks and money');
    near(o.limit, p - 1, 0.15, 'the limit');
    near(o.qty * o.limit, 1000, o.limit, 'the value');
    // By the clock of the device: the fixture's stands on another day.
    const left = await page.evaluate((x) => ({ days: (x * 1000 - Date.now()) / 86_400_000, day: new Date(x * 1000).getDay() }), o.expiresAt);
    t.ok(o.tif === 'gtd' && left.days > 0 && left.days <= 7 && left.day === 6, `the week: ${JSON.stringify([o, left])}`);

    // Good till a day that is typed without its year: the next one, to its end
    await open();
    p = await last(page);
    await page.fill('.paper-ticket [data-field=limit]', (p - 2).toFixed(2));
    await page.fill('.paper-ticket [data-field=qty]', '10');
    await sel('Valid', 'gtd');
    const day = await page.evaluate(() => { const d = new Date(Date.now() + 40 * 86_400_000); return [d.getFullYear(), d.getMonth() + 1, d.getDate()]; });
    await page.fill('.paper-ticket [data-field=until]', `${day[1]}/${day[2]}`);
    o = await send('till a day');
    t.equal(await page.evaluate((x) => { const d = new Date(x * 1000); return [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()]; }, o.expiresAt), [...day, 23, 59], 'till the end of that day');

    // Risk of 0.1 % of the account to the stop
    await open();
    p = await last(page);
    await page.fill('.paper-ticket [data-field=limit]', (p - 1).toFixed(2));
    await sel('Quantity', 'riskPct');
    await page.fill('.paper-ticket [data-field=qty]', '0.1');
    t.ok(/stop/i.test(await page.textContent('.paper-qty-note')), 'risk without a stop');
    await page.check('.paper-ticket [data-field=slOn]');
    await page.fill('.paper-ticket [data-field=sl]', (p - 3).toFixed(2));
    await sel('Valid', 'day');
    await page.click('.paper-ticket [data-open=presets]');
    await page.locator('.menu [data-item="preset.save"]').click();
    await page.locator('.dialog input[type=text], .dialog input:not([type])').last().fill('Small risk');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('.dialog').length === 1);
    o = await send('risk');
    near(o.qty, (await account(page)).balance / 1000 / 2, 1, 'a thousandth of the account over 2.00');
    t.equal(o.tif, 'day', 'for the day');

    // Stop and limit, then a trailing stop
    await open();
    await type('stop_limit');
    p = await last(page);
    await page.fill('.paper-ticket [data-field=stop]', (p + 1).toFixed(2));
    await page.fill('.paper-ticket [data-field=limit]', (p + 1.2).toFixed(2));
    o = await send('stop limit');
    t.ok(o.type === 'stop_limit' && o.limit > o.stop, JSON.stringify(o));
    await open();
    await page.click('.paper-side.sell');
    await type('trailing');
    await page.fill('.paper-ticket [data-field=trail]', '200');
    p = await last(page);
    o = await send('trailing');
    t.ok(o.side === 'sell' && o.type === 'trailing' && o.trail.value === 200, JSON.stringify(o));
    near(o.stop, p - 2, 0.15, 'the trailing stop');

    // The preset brings back the unit, the stop and the validity.
    await open();
    await page.click('.paper-ticket [data-open=presets]');
    await page.locator('.menu .menu-item', { hasText: 'Small risk' }).click();
    t.equal(await page.evaluate(() => ['Quantity', 'Valid'].map((x) => document.querySelector(`.paper-ticket select[aria-label="${x}"]`).value)), ['riskPct', 'day'], 'the preset');
    t.ok(await page.isChecked('.paper-ticket [data-field=slOn]'), 'the stop of the preset');
    await t.shot(page, 'preset');
    await page.keyboard.press('Escape');
  });

  await t.step('hotkeys trade only when they are switched on', async () => {
    await page.evaluate(() => window.__chartwick.commands.run('panel.paper'));
    await clear(page);
    await page.keyboard.press('Shift+KeyB');
    await page.waitForTimeout(400);
    t.equal(Object.keys((await account(page)).positions), [], 'a hotkey that is off');
    // Then it is a letter like any other, which opens the symbol search.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.dialog'));
    await run(page, 'paper.hotkeys');
    await page.keyboard.press('Shift+KeyB');
    await until(page, (x) => x.positions[SYM]?.qty === 10, 'Shift+B');
    // With Alt a limit order at the pointer
    const at = await spot(page, { back: 40, price: (await last(page)) * 0.993 });
    await page.mouse.move(at.x, at.y);
    await page.keyboard.press('Alt+Shift+KeyB');
    const { id, orders } = await until(page, (x) => x.orders.length === 1, 'Alt+Shift+B');
    t.ok(orders[0].type === 'limit' && orders[0].side === 'buy' && Math.abs(orders[0].limit / (await last(page)) - 0.993) < 0.002, JSON.stringify(orders));
    await page.evaluate(([a, o]) => fetch(`/api/paper/accounts/${a}/orders/${o}`, { method: 'DELETE' }), [id, orders[0].id]);
    await page.waitForFunction(() => !document.querySelector('.paper-line.order'));
    await page.keyboard.press('Shift+KeyT');
    await page.waitForSelector('.paper-ticket');
    await page.keyboard.press('Escape');
    await run(page, 'paper.hotkeys');
  });

  await t.step('the other menu items do what they say', async () => {
    const pref = (key) => page.evaluate(async (k) => (await (await fetch('/api/state')).json()).prefs?.[k], key);
    const position = async () => menuAt(page, await lineAt(page, 'position'));
    const sub = async (title) => page.locator('.menu .menu-item', { hasText: title }).first().hover();
    const chart = async (id, text) => {
      await menuAt(page, await spot(page, { back: 60, dy: 330 }));
      await sub('Paper trade');
      await menuItem(page, id, text).click();
    };
    const count = (sel, n) => page.waitForFunction(([q, k]) => [...document.querySelectorAll(q)].filter((e) => e.offsetParent !== null).length === k, [sel, n]);
    for (const [id, sel] of [['paper.buttons', '.paper-quick-box'], ['paper.lines.positions', '.paper-line.position']]) {
      await count(sel, 1);
      await chart(id);
      await count(sel, 0);
      await chart(id);
      await count(sel, 1);
    }
    await run(page, 'paper.order', { side: 'sell', type: 'limit', limit: (await last(page)) * 1.004 });
    await page.click('.paper-submit');
    // The line may come over the socket before the reply closes the ticket.
    await page.waitForSelector('.paper-ticket', { state: 'detached' });
    await count('.paper-line.order', 1);
    await chart('paper.lines.orders');
    await count('.paper-line.order', 0);
    await chart('paper.lines.orders');
    await count('.paper-line.order', 1);
    await chart('paper.marks');
    await page.waitForFunction(() => window.__chartwick.chart().plugin('paper-marks').list().length === 0);
    await chart('paper.marks');
    await page.waitForFunction(() => window.__chartwick.chart().plugin('paper-marks').list().length > 0);
    // All of it at once, from the menu, from the bar with the tools, and with the drawings and indicators.
    const arrows = () => page.evaluate(() => window.__chartwick.chart().plugin('paper-marks').list().length);
    const hidden = async (what) => {
      await count('.paper-line', 0);
      await page.waitForFunction(() => window.__chartwick.chart().plugin('paper-marks').list().length === 0);
      t.ok(await page.evaluate(() => window.__chartwick.commands.get('paper.hide').checked()), what);
    };
    const back = async () => {
      await page.waitForFunction(() => document.querySelector('.paper-line.position') && document.querySelector('.paper-line.order') && window.__chartwick.chart().plugin('paper-marks').list().length > 0);
      t.ok((await arrows()) > 0, 'the arrows are back');
    };
    await position();
    await menuItem(page, 'paper.hide').click();
    await hidden('from the menu of a line');
    await chart('paper.hide');
    await back();
    const eye = async (id) => {
      await page.locator('[data-draw="hideAll"]').click({ button: 'right' });
      await page.locator(`.menu [data-item="${id}"]`).waitFor();
      if (id === 'paper.hide') await t.shot(page, 'hide-menu');
      await page.locator(`.menu [data-item="${id}"]`).click();
    };
    await eye('paper.hide');
    await hidden('from the bar with the tools');
    await eye('drawing.hideBoth');
    await hidden('all: the positions already were');
    t.ok(await page.evaluate(() => window.__chartwick.commands.get('drawing.hideAll').checked()), 'the drawings too');
    await eye('drawing.hideBoth');
    await back();
    await run(page, 'paper.hide');
    await hidden('once more');
    await run(page, 'paper.order', { side: 'buy', type: 'limit', limit: (await last(page)) * 0.9 });
    await page.click('.paper-submit');
    await page.waitForSelector('.paper-ticket', { state: 'detached' });
    await back();
    await run(page, 'paper.cancel', { data: { order: await page.evaluate(() => window.__chartwick.chart().plugin('paper-lines').items().find((l) => l.kind === 'order' && l.order.side === 'buy').order.id) } });
    await count('.paper-line.order', 1);
    for (const [name, sign] of [['Ticks', 'tick'], ['Percent', '%'], ['Money', 'USD']]) {
      await position();
      await sub('Show profit in');
      await menuItem(page, 'paper.unit', name).click();
      await page.waitForFunction((x) => document.querySelector('.paper-line.position .paper-line-value').textContent.includes(x), sign);
    }
    for (const id of ['paper.spread', 'paper.spread', 'panel.paper', 'panel.paper', 'paper.locate']) {
      await position();
      await menuItem(page, id).click();
    }
    // Labels at the left, in the middle and at the right of their lines; they are found and dragged where they stand.
    const place = () => page.evaluate(() => {
      const l = document.querySelector('.paper-line.position').getBoundingClientRect();
      const c = window.__chartwick.chart();
      const [r] = c.panes.rects();
      const from = c.root.getBoundingClientRect().left + r.left;
      return { left: l.left - from, right: from + r.width - l.right, middle: (l.left + l.right) / 2 - from - r.width / 2 };
    });
    // At the right they leave room for the “+” of the price axis.
    for (const [name, near, far] of [['Left', 'left', 12], ['Middle', 'middle', 0], ['Right', 'right', 28]]) {
      await position();
      await sub('Labels on the lines');
      await menuItem(page, 'paper.align', name).click();
      await page.waitForFunction((x) => document.querySelector('.paper-lines').dataset.align === (x === 'middle' ? 'center' : x), near);
      const at = await place();
      t.ok(Math.abs(at[near] - far) < 2, `${name}: ${JSON.stringify(at)}`);
      const p = await lineAt(page, 'position');
      await page.mouse.move(p.x, p.y);
      await page.waitForSelector('.paper-line.position.hover');
      if (near !== 'right') await t.shot(page, `labels-${near}`);
    }
    await count('.paper-line.position [data-action=reverse]', 1);
    await chart('paper.reverseButton');
    await count('.paper-line.position [data-action=reverse]', 0);
    await chart('paper.reverseButton');
    await count('.paper-line.position [data-action=reverse]', 1);
    // The same from the settings window, each with Cancel.
    for (const [key, sel] of [['trading.positions', '.paper-line.position'], ['trading.orders', '.paper-line.order'], ['trading.reverse', '.paper-line.position [data-action=reverse]']]) {
      await openSettings(page, 'trading');
      await setField(page, key, false);
      await count(sel, 0);
      await closeDialog(page, 'Cancel');
      await count(sel, 1);
    }
    const marks = (some) => page.waitForFunction((x) => window.__chartwick.chart().plugin('paper-marks').list().length > 0 === x, some);
    const align = (x) => page.waitForFunction((v) => document.querySelector('.paper-lines').dataset.align === v, x);
    await openSettings(page, 'trading');
    await setField(page, 'trading.executions', false);
    await marks(false);
    await setField(page, 'trading.align', 'left');
    await align('left');
    await closeDialog(page, 'Cancel');
    await marks(true);
    await align('right');
    await position();
    await menuItem(page, 'alert.create').click();
    await page.waitForSelector('.dialog');
    await page.keyboard.press('Escape');
    const order = (await lines(page)).find((l) => l.kind === 'order');
    await menuAt(page, await lineAt(page, order.key));
    await menuItem(page, 'paper.cancelAll').click();
    await confirm(page);
    await until(page, (x) => x.orders.length === 0, 'cancel all');

    await page.evaluate(() => window.__chartwick.commands.run('panel.paper'));
    const account_ = async (id, title) => {
      await page.click('.paper-panel [data-open=account]');
      if (title) await sub(title);
      await menuItem(page, id).click();
    };
    for (const id of ['paper.toast', 'paper.sound']) {
      const was = await pref(id);
      await account_(id, 'Messages');
      await settled(page, async ([k, x]) => (await (await fetch('/api/state')).json()).prefs?.[k] !== x, [id, was ?? null]);
      await account_(id, 'Messages');
    }
    await account_('paper.account.edit');
    await page.fill('.paper-account-dialog [data-key=name] input', 'Renamed');
    await t.shot(page, 'account-edit');
    await page.locator('.dialog-foot .btn.primary').click();
    await page.waitForFunction(() => /Renamed/.test(document.querySelector('.paper-panel [data-open=account]').textContent));
    await page.locator('.paper-panel tbody tr[data-key]').first().click({ button: 'right' });
    await menuItem(page, 'paper.locate').click();
    await account_('paper.closeAll');
    await confirm(page);
    await until(page, (x) => Object.keys(x.positions).length === 0, 'close all');
    await page.evaluate(() => window.__chartwick.commands.run('panel.paper'));
    await page.click('.paper-quick.buy');
    await until(page, (x) => x.positions[SYM], 'a position for the phone');
  });

  await t.step('a drawing hands over its position', async () => {
    const p = await last(page);
    await run(page, 'paper.fromPosition', { side: 'long', entry: p * 0.99, stop: p * 0.98, target: p * 1.02, qty: 4 });
    await page.waitForSelector('.paper-ticket');
    t.equal(await page.inputValue('.paper-ticket [data-field=qty]'), '4', 'the quantity');
    t.ok((await page.isChecked('.paper-ticket [data-field=tpOn]')) && (await page.isChecked('.paper-ticket [data-field=slOn]')), 'the exits');
    await page.keyboard.press('Escape');

    // The same from the menu of one drawn on the chart
    const r = await plot(page);
    await draw(page, r, 'long', [0.3, 0.35, 0.55, 0.6]);
    const d = (await drawings(page)).find((x) => x.tool === 'long');
    await menuAt(page, Object.fromEntries((await drawingSpot(page, d.id)).map((v, i) => ['xy'[i], v])));
    await t.shot(page, 'drawing-menu');
    await menuItem(page, 'paper.fromPosition').click();
    await page.waitForSelector('.paper-ticket');
    const [entry, target, stop] = d.points.map((x) => x.p);
    const shown = await page.evaluate(() => ({ type: document.querySelector('.paper-types .active').dataset.type, side: document.querySelector('.paper-side.active').dataset.side, at: ['limit', 'stop', 'tp', 'sl'].map((k) => Number(document.querySelector(`.paper-ticket [data-field=${k}]`).value)) }));
    const price = shown.type === 'limit' ? shown.at[0] : shown.at[1];
    t.ok(shown.side === 'buy' && Math.abs(price - entry) < 0.011 && Math.abs(shown.at[2] - target) < 0.011 && Math.abs(shown.at[3] - stop) < 0.011, `${JSON.stringify(shown)} for ${entry} ${target} ${stop}`);
    await page.keyboard.press('Escape');
    await page.evaluate((id) => window.__chartwick.chart().plugin('drawings').remove([id]), d.id);
  });

  await t.step('a refused order says why and stays in the ticket', async () => {
    await run(page, 'paper.order', { side: 'buy', type: 'market' });
    await page.fill('.paper-ticket [data-field=qty]', '10000000');
    await page.click('.paper-submit');
    await page.waitForSelector('.paper-ticket .form-error:not([hidden])');
    t.ok(/margin/i.test(await page.textContent('.paper-ticket .form-error')), 'no reason');
    await page.keyboard.press('Escape');
    t.ok((await page.inputValue('.paper-quick-qty')) !== '10000000', 'a refused quantity becomes the usual one');
  });

  await t.step('light and Chinese, on a phone, by long press', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await go(phone);
    await phone.waitForSelector('.paper-line.position');
    await menuAt(phone, await lineAt(phone, 'position'), true);
    await t.shot(phone, 'phone-position');
    await menuItem(phone, 'paper.protect').tap();
    await phone.waitForSelector('.paper-ticket');
    await t.shot(phone, 'phone-protect');
    await phone.locator('.dialog .dialog-actions .icon-btn').last().tap();
    await menuAt(phone, await spot(phone, { back: 15, dy: 260 }), true);
    await menuItem(phone, 'paper.order').tap();
    await phone.waitForSelector('.paper-ticket');
    await t.shot(phone, 'phone-ticket');
    await phone.locator('.dialog .dialog-actions .icon-btn').last().tap();
    await phone.evaluate(() => window.__chartwick.commands.run('panel.paper'));
    await phone.waitForSelector('.paper-panel');
    await t.shot(phone, 'phone-panel');
    t.ok((await phone.evaluate(() => document.documentElement.scrollWidth)) <= 390, 'the page is too wide');
  });
}

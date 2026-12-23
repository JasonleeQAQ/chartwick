import { start } from '../chart.mjs';
import { PHONE, ready } from '../lib.mjs';
import { run } from '../trade.mjs';

export const serverArgs = ['-tick', '0'];

/** Messages stay here until they are closed. */
const keep = (page) =>
  page.evaluate(() => {
    const real = window.setTimeout.bind(window);
    window.setTimeout = (fn, ms, ...more) => real(fn, ms >= 2000 && ms <= 5000 ? 1e6 : ms, ...more);
  });
/** All messages go the same way; a layout that is saved gives one. */
const tell = async (page, n = 1) => {
  const had = await page.locator('.toast').count();
  for (let i = 0; i < n; i++) await run(page, 'layout.save');
  await page.waitForFunction((k) => document.querySelectorAll('.toast').length >= k, had + n);
};
const drawn = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 250)))));
/** Buttons and fields in `of` that a message lies on, or that are out of the window */
const hidden = (page, of) =>
  page.evaluate((sel) => {
    const out = [];
    for (const box of document.querySelectorAll(sel)) {
      for (const b of box.querySelectorAll('button, input, select, textarea')) {
        if (!b.offsetWidth || b.closest('.scroll, .dialog-body, .settings-pane, .depth-rows')) continue;
        const r = b.getBoundingClientRect();
        const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        if (!at || at.closest('.toast')) out.push(b.textContent || b.ariaLabel || b.className);
      }
    }
    return out;
  }, of);
const clear = async (page, of, what, t) => {
  await drawn(page);
  t.equal(await hidden(page, of), [], `${what}: under a message`);
  const [toasts, box] = await page.evaluate((sel) => ['.toast-stack', sel].map((q) => { const r = [...document.querySelectorAll(q)].at(-1).getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; }), of);
  t.ok(toasts.top >= 0 && toasts.bottom <= page.viewportSize().height && toasts.left >= 0 && toasts.right <= page.viewportSize().width, `${what}: messages out of the window ${JSON.stringify(toasts)}`);
  t.ok(toasts.right <= box.left || toasts.left >= box.right || toasts.bottom <= box.top || toasts.top >= box.bottom, `${what}: ${JSON.stringify([toasts, box])}`);
};
const at = (page) => page.evaluate(() => document.querySelector('.toast-stack').dataset.at);
const away = (page) => page.evaluate(() => { for (const b of document.querySelectorAll('.toast-head .icon-btn')) b.click(); });

/** A message never lies on the buttons of a dialog or a sheet. */
export default async function (t) {
  const page = await t.open();
  await start(page, 'US:TEST', '1D');
  await keep(page);

  await t.step('beside a dialog, and back in its corner after it', async () => {
    await tell(page);
    t.equal(await at(page), '', 'the usual corner');
    await run(page, 'chart.settings');
    await page.waitForSelector('.settings-dialog');
    await clear(page, '.dialog', 'settings', t);
    // Dragged to where the messages are.
    await tell(page, 2);
    const head = await page.locator('.dialog-head').boundingBox();
    await page.mouse.move(head.x + 80, head.y + 20);
    await page.mouse.down();
    await page.mouse.move(head.x + 520, head.y + 260, { steps: 4 });
    await page.mouse.up();
    await clear(page, '.dialog', 'dragged', t);
    t.ok((await at(page)) !== '', 'another corner');
    await t.shot(page, 'dragged');
    await page.keyboard.press('Escape');
    await drawn(page);
    t.equal(await at(page), '', 'back');
    await away(page);
  });

  await t.step('a small window, with a dialog that leaves no corner', async () => {
    await page.setViewportSize({ width: 720, height: 420 });
    await run(page, 'chart.settings');
    await page.waitForSelector('.settings-dialog');
    await tell(page, 3);
    await clear(page, '.dialog', 'small', t);
    await t.shot(page, 'small');
    const short = await page.locator('.dialog').evaluate((e) => e.offsetHeight);
    await away(page);
    await drawn(page);
    t.ok((await page.locator('.dialog').evaluate((e) => e.offsetHeight)) > short, 'the room is given back');
    await page.keyboard.press('Escape');
  });

  const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN' });
  await start(phone, 'BITSTAMP:BTCUSD', '1D');
  await keep(phone);

  await t.step('on a phone: the question before an order, over the sheet of the ladder', async () => {
    await run(phone, 'panel.depth');
    await phone.waitForSelector('.depth[data-state="book"] .depth-price.last');
    await tell(phone);
    await clear(phone, '.dock-right', 'the sheet', t);
    await t.shot(phone, 'phone-sheet');
    await phone.locator('.depth-market.buy').tap();
    await phone.waitForSelector('.dialog .btn.primary');
    await clear(phone, '.dialog', 'the question', t);
    await t.shot(phone, 'phone-question');
    await phone.locator('.dialog .btn.primary').tap();
    await phone.waitForSelector('.dialog', { state: 'detached' });
    await away(phone);
    await run(phone, 'panel.depth');
    await phone.waitForSelector('.dock-right', { state: 'hidden' });
  });

  await t.step('on a phone: a dialog as high as it gets makes room, a menu too', async () => {
    await run(phone, 'app.keys');
    await phone.waitForSelector('.dialog');
    await tell(phone, 4);
    await clear(phone, '.dialog', 'high', t);
    t.equal(await phone.locator('.toast:visible').count(), 2, 'messages where there is little room');
    await t.shot(phone, 'phone-high');
    await away(phone);
    await phone.locator('.dialog-head .icon-btn').last().tap();
    await tell(phone);
    await drawn(phone);
    const [rail, box] = await phone.evaluate(() => ['.rail', '.toast-stack'].map((q) => document.querySelector(q).getBoundingClientRect().toJSON()));
    t.ok(box.bottom <= rail.top, 'above the bar with the panels');
    await phone.locator('.rail .panel-btn:visible').last().tap();
    await drawn(phone);
    await t.shot(phone, 'phone-last');
  });

  await t.step('the buttons on the chart have the price of a quote that comes without a bar', async () => {
    const p = await t.open();
    let ws;
    await p.routeWebSocket(/\/ws/, (x) => { x.connectToServer(); ws = x; });
    await p.reload();
    await ready(p);
    await start(p, 'US:TEST', '1D');
    await run(p, 'panel.details');
    await p.waitForSelector('.panel[data-panel="details"]:not([hidden]) *');
    const close = await p.evaluate(() => window.__chartwick.chart().data.last.close);
    const want = Math.round((close + 1.23) * 100) / 100;
    ws.send(JSON.stringify({ type: 'quotes', quotes: [{ symbol: 'US:TEST', last: want, open: close, chg: 0.01 }] }));
    await p.waitForFunction((v) => [...document.querySelectorAll('.paper-quick b')].every((b) => Number(b.textContent.replace(/,/g, '')) === v), want);
    t.equal(await p.evaluate(() => window.__chartwick.chart().data.last.close), close, 'the bar');
  });
}

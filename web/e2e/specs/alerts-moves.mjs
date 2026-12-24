/** Alerts on a move in percent, up or down, of one symbol and of a watchlist; alerts that a split has converted; many symbols at once. */
import { run } from '../checks-panels.mjs';
import { DESKTOP, PHONE, ready, until } from '../lib.mjs';

// Tuesday, 10:00 in New York: a price that is set is a regular one.
const NOW = Date.UTC(2027, 0, 26, 15, 0) / 1000;
export const serverArgs = ['-tick', '0', '-now', String(NOW)];

const LIST = { id: 'wl-moves', name: 'Big shares', sections: [{ name: 'ONE', symbols: ['US:AAPL', 'US:META', 'US:SPY'].map((symbol) => ({ symbol })) }] };
const alertsNow = async () => (await (await fetch('/api/alerts')).json()).alerts;
const logNow = async () => (await (await fetch('/api/alerts/log')).json()).entries;

export default async function movesSpec(t) {
  const post = (path, body) => fetch(`${t.server.url}${path}`, { method: 'POST', body: JSON.stringify(body) }).then(async (r) => { if (!r.ok) throw new Error(`${path}: ${await r.text()}`); return r.json(); });
  const pages = new Set();
  let clock = NOW;
  const forward = async (seconds) => {
    ({ now: clock } = await post('/__fixture/clock', { advance: seconds }));
    for (const p of pages) if (!p.isClosed()) await p.clock.setFixedTime(new Date(clock * 1000));
  };
  const price = (symbol, p) => post('/__fixture/price', { symbol, price: p });
  const start = async (options) => {
    const page = await t.open(options);
    pages.add(page);
    await page.clock.setFixedTime(new Date(clock * 1000));
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:SPY'));
    await ready(page);
    return page;
  };
  const field = (p, name) => p.locator(`.alert-dialog [data-f="${name}"]`);
  const values = (p, names) => Promise.all(names.map((n) => field(p, n).inputValue()));
  const open = async (p, id, arg) => { await run(p, id, arg); await p.waitForSelector('.alert-dialog'); };
  const cancel = async (p) => { await p.keyboard.press('Escape'); await p.waitForSelector('.alert-dialog', { state: 'detached' }); };
  const save = async (p) => {
    const before = (await p.evaluate(alertsNow)).map((a) => a.id);
    await p.click('.alert-dialog button[type="submit"]');
    await p.waitForSelector('.alert-dialog', { state: 'detached' });
    return (await p.evaluate(alertsNow)).find((a) => !before.includes(a.id));
  };
  const show = async (p) => { await p.evaluate(() => window.__chartwick.panels.open('alerts')); await p.locator('.alert-card').first().waitFor(); };
  const words = (p, id) => p.locator(`[data-alert="${id}"] .alert-summary`).textContent();
  const wide = (p) => p.evaluate(() => { const e = document.querySelector('.alert-dialog .dialog-body'); return [document.documentElement.scrollWidth, e.scrollWidth - e.clientWidth]; });

  const page = await start({ viewport: DESKTOP });
  /** Popups lie over the list. */
  const tidy = (p) => p.evaluate(() => document.querySelectorAll('.toast .toast-head .icon-btn').forEach((b) => b.click()));
  const last = (symbol) => page.evaluate(async (s) => (await (await fetch(`/api/bars?symbol=${s}&tf=1D`)).json()).c.at(-1), symbol);
  await page.evaluate((list) => window.__chartwick.store.update((s) => { s.watchlists = [...s.watchlists, list]; }), LIST);
  await page.evaluate(() => fetch('/api/alerts/bulk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'delete', filter: {} }) }));
  let one;
  let many;

  await t.step('up or down %: made on one symbol, saved and opened again', async () => {
    await open(page, 'alert.create', { symbol: 'US:AAPL' });
    await field(page, 'c0.op').selectOption('moving_pct');
    t.equal(await field(page, 'c0.right.value').inputValue(), '1', 'a percentage, not the price that stood there');
    await field(page, 'c0.right.value').fill('5');
    await field(page, 'c0.bars').fill('1');
    await field(page, 'tf').selectOption('1D');
    await t.shot(page, 'one-editor');
    one = await save(page);
    t.equal([one.symbol, one.tf, one.conditions], ['US:AAPL', '1D', [{ left: { type: 'price' }, op: 'moving_pct', right: { type: 'value', value: 5 }, bars: 1 }]], 'what is saved');
    await show(page);
    t.ok((await words(page, one.id)).includes('Moving Up or Down 5.00% in 1 bar'), await words(page, one.id));
    await open(page, 'alert.edit', { ids: [one.id] });
    t.equal(await values(page, ['c0.op', 'c0.right.value', 'c0.bars', 'tf']), ['moving_pct', '5', '1', '1D'], 'opened again');
    await cancel(page);
  });

  await t.step('and on a watchlist', async () => {
    await open(page, 'alert.create', { watchlist: LIST.id });
    await field(page, 'c0.op').selectOption('moving_pct');
    t.equal(await values(page, ['c0.right.value', 'c0.bars']), ['3', '1'], 'the percentage of before stays');
    await field(page, 'c0.right.value').fill('4');
    await t.shot(page, 'list-editor');
    many = await save(page);
    t.equal([many.watchlist, many.tf, many.conditions[0].op, many.conditions[0].right.value], [LIST.id, '1D', 'moving_pct', 4], 'what is saved');
    t.ok((await words(page, many.id)).includes('Moving Up or Down 4.00% in 1 bar'), await words(page, many.id));
    await open(page, 'alert.edit', { ids: [many.id] });
    t.equal(await values(page, ['target', 'c0.op', 'c0.right.value']), [LIST.id, 'moving_pct', '4'], 'opened again');
    await cancel(page);
    await tidy(page);
    await t.shot(page, 'list');
    t.equal((await page.evaluate(logNow)).length, 0, 'nothing has moved so far yet');
  });

  await t.step('its words in Chinese, on a phone', async () => {
    const phone = await start({ viewport: PHONE, touch: true, lang: 'zh-CN' });
    await show(phone);
    t.ok((await words(phone, one.id)).includes('1 根 K 线内上移或下移 5.00%'), await words(phone, one.id));
    t.ok((await words(phone, many.id)).includes('1 根 K 线内上移或下移 4.00%'), await words(phone, many.id));
    await t.shot(phone, 'phone-list');
    await open(phone, 'alert.edit', { ids: [many.id] });
    t.equal(await wide(phone), [PHONE.width, 0], 'no scrolling sideways');
    await t.shot(phone, 'phone-editor');
    await phone.context().close();
  });

  await t.step('a fall is told as well as a rise', async () => {
    const told = async (id, symbol) => until(page, async ([a, s]) => (await (await fetch('/api/alerts/log')).json()).entries.find((e) => e.alertId === a && e.symbol === s), [id, symbol]);
    await price('US:META', (await last('US:META')) * 0.8);
    t.equal((await told(many.id, 'US:META')).message, 'META moving up or down 4% in 1 bar', 'the fall');
    await price('US:AAPL', (await last('US:AAPL')) * 1.2);
    t.equal((await told(one.id, 'US:AAPL')).message, 'AAPL moving up or down 5% in 1 bar', 'the rise');
    t.ok(await told(many.id, 'US:AAPL'), 'of the list too');
    await page.evaluate((ids) => Promise.all(ids.map((id) => fetch(`/api/alerts/${id}`, { method: 'DELETE' }))), [one.id, many.id]);
  });

  await t.step('a split: the alerts wait at the new prices, and say why', async () => {
    await price('US:SPY', 600);
    const make = async (more) => {
      await open(page, 'alert.create', { symbol: 'US:SPY', price: 660 });
      await more();
      return save(page);
    };
    const level = await make(async () => undefined);
    const range = await make(async () => {
      await field(page, 'c0.op').selectOption('exiting');
      await field(page, 'c0.right.value').fill('560');
      await field(page, 'c0.right2.value').fill('680');
    });
    await price('US:SPY', 604);
    const fired = (await page.evaluate(logNow)).length;
    await forward(50_405); // a moment after midnight in New York
    await post('/__fixture/news', { code: 'SPY', split: '4:1' });
    await price('US:SPY', 151.5);
    await forward(36_000); // 10:00, its first price of the day
    const after = await until(page, async (ids) => {
      const l = (await (await fetch('/api/alerts')).json()).alerts.filter((a) => ids.includes(a.id));
      return l.every((a) => a.hint?.code === 'split') && ids.map((id) => l.find((a) => a.id === id));
    }, [level.id, range.id]);
    t.equal(after.map((a) => [a.conditions[0].right.value, a.conditions[0].right2?.value ?? null, a.enabled]), [[165, null, true], [140, 170, true]], 'a quarter of what they were');
    t.equal((await page.evaluate(logNow)).length, fired, 'nothing has fired');
    await page.locator(`[data-hinted="${level.id}"]`).waitFor();
    t.equal(await page.locator(`[data-hinted="${range.id}"]`).textContent(), 'prices converted for the 4:1 split', 'the note');
    await open(page, 'alert.edit', { ids: [range.id] });
    t.equal(await values(page, ['c0.right.value', 'c0.right2.value']), ['140', '170'], 'the editor has the new ones');
    await t.shot(page, 'split-editor');
    await cancel(page);
    await tidy(page);
    await t.shot(page, 'split-list');

    const phone = await start({ viewport: PHONE, touch: true, lang: 'zh-CN' });
    await show(phone);
    t.equal(await phone.locator(`[data-hinted="${level.id}"]`).textContent(), '价位已按 4:1 拆股换算', 'the note in Chinese');
    await t.shot(phone, 'phone-split-list');
    await open(phone, 'alert.edit', { ids: [level.id] });
    t.equal(await field(phone, 'c0.right.value').inputValue(), '165', 'and the editor');
    t.equal(await wide(phone), [PHONE.width, 0], 'no scrolling sideways');
    await t.shot(phone, 'phone-split-editor');
    await phone.context().close();

    await price('US:SPY', 166);
    await until(page, async (id) => (await (await fetch('/api/alerts/log')).json()).entries.some((e) => e.alertId === id), level.id);
  });

  await t.step('three symbols of a list at once: one popup, three entries in the log', async () => {
    await forward(120); // the minute before is flat for all of them
    await open(page, 'alert.create', { watchlist: LIST.id });
    await field(page, 'c0.op').selectOption('moving_pct');
    await field(page, 'c0.right.value').fill('4');
    await field(page, 'c0.bars').fill('1');
    await field(page, 'tf').selectOption('1m');
    const a = await save(page);
    await tidy(page);
    const codes = ['US:AAPL', 'US:META', 'US:SPY'];
    const now = await Promise.all(codes.map(last));
    await Promise.all(codes.map((c, i) => price(c, now[i] * 1.1)));
    const popup = page.locator('.toast').filter({ hasText: '3 alerts' });
    await popup.waitFor();
    t.equal(await page.locator('.toast').filter({ hasText: 'moving up or down 4%' }).count(), 1, 'one popup for all');
    const lines = (await popup.locator('.toast-body').textContent()).split('\n').sort();
    t.equal(lines, codes.map((c) => `${c.slice(3)} moving up or down 4% in 1 bar`), 'a line for each');
    await t.shot(page, 'three-at-once');
    const entries = (await page.evaluate(logNow)).filter((e) => e.alertId === a.id);
    t.equal(entries.map((e) => e.symbol).sort(), codes, 'each in the log by itself');
    await popup.locator('.toast-body').click();
    await page.locator('[role="tab"][aria-selected="true"]').filter({ hasText: 'Log' }).waitFor();
    await tidy(page);
    await t.shot(page, 'three-log');
  });
}

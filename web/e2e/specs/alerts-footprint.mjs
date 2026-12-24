/** Alerts on the volume footprint of a coin: its delta, imbalances and prices; nothing of the kind for a share. */
import { start } from '../chart.mjs';
import { DESKTOP, PHONE, until } from '../lib.mjs';
import { at, plot, run, still } from './drawing.mjs';

export const serverArgs = ['-tick', '0'];

export default async function footprintAlerts(t) {
  t.expected.push(/status of 4\d\d/);
  const page = await t.open({ viewport: DESKTOP });
  const send = (method, path, body) =>
    page.evaluate(([m, p, b]) => fetch(p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }).then((r) => r.json()), [method, path, body]);
  const list = () => send('GET', '/api/alerts').then((r) => r.alerts);
  const show = async (symbol, tf) => {
    await start(page, symbol, tf);
    await still(page);
  };
  const field = (name) => page.locator(`.alert-dialog [data-f="${name}"]`);
  const options = (name) => field(name).locator('option').evaluateAll((l) => l.map((o) => o.value));
  const save = async () => {
    const before = new Set((await list()).map((a) => a.id));
    await page.click('.alert-dialog button[type="submit"]');
    await page.waitForSelector('.alert-dialog', { state: 'detached' });
    return (await list()).find((a) => !before.has(a.id));
  };
  await send('POST', '/api/alerts/bulk', { action: 'delete', filter: {} });

  await t.step('a share has none', async () => {
    await show('US:TEST', '5m');
    await run(page, 'alert.create');
    await page.waitForSelector('.alert-dialog');
    t.ok(!(await options('c0.left')).includes('footprint'), 'not offered');
    await page.keyboard.press('Escape');
    const refused = await send('POST', '/api/alerts', { symbol: 'US:TEST', tf: '5m', trigger: 'once', conditions: [{ left: { type: 'footprint', inputs: { figure: 'delta' } }, op: 'greater', right: { type: 'value', value: 1 } }] });
    t.ok(refused.error, JSON.stringify(refused));
  });
  await t.step('the chart knows what was bought', async () => {
    await show('BTCUSDT', '5m');
    await run(page, 'chart.type.footprint');
    await until(page, () => window.__chartwick.chart().data.allSourceBars().every((b) => b.buy >= 0 && b.buy <= b.volume));
    await still(page);
    await page.waitForTimeout(800);
    await t.shot(page, 'chart');
    t.ok(!/Estimate/.test(await page.locator('.chart-root').first().innerText()), 'no estimate');
  });

  await t.step('delta: from the menu of the chart', async () => {
    const r = await plot(page);
    await page.mouse.click(...at(r, 0.5, 0.15), { button: 'right' });
    const parent = page.locator('.menu .menu-item', { hasText: 'Add alert on the footprint' });
    await parent.hover();
    await page.locator('.menu .menu-item', { hasText: 'Volume delta' }).waitFor();
    await t.shot(page, 'menu');
    await page.locator('.menu .menu-item', { hasText: 'Volume delta' }).click();
    await page.waitForSelector('.alert-dialog');
    t.equal(await field('c0.left').inputValue(), 'footprint', 'the footprint is watched');
    t.ok(Number(await field('c0.right.value').inputValue()) > 0, 'begins with what is usual');
    await t.shot(page, 'delta');
    const a = await save();
    t.equal([a.type, a.tf, a.conditions[0].left.inputs.figure, a.conditions[0].op], ['indicator', '5m', 'delta', 'crossing_up'], JSON.stringify(a));
  });

  await t.step('an imbalance needs no value', async () => {
    await run(page, 'alert.create');
    await page.waitForSelector('.alert-dialog');
    await field('c0.left').selectOption('footprint');
    await field('c0.left.figure').selectOption('buyStack');
    t.equal(await field('c0.right.value').count(), 0, 'nothing to compare with');
    t.equal(await page.locator('.alert-dialog [data-hint="print"]').count(), 1, 'says how it is worked out');
    await t.shot(page, 'stack');
    const a = await save();
    t.equal([a.conditions[0].op, a.conditions[0].left.inputs.stack], ['fires', 3], JSON.stringify(a));
  });

  await t.step('the price at the POC of the last bar, and where that is', async () => {
    await run(page, 'alert.create');
    await page.waitForSelector('.alert-dialog');
    await field('c0.right').selectOption('footprint:price');
    t.equal([await field('c0.right.figure').inputValue(), await field('c0.right.back').inputValue()], ['poc', '1'], 'the POC of the bar before');
    await t.shot(page, 'poc');
    const a = await save();
    await until(page, (id) => fetch('/api/alerts').then((r) => r.json()).then((r) => r.alerts.find((x) => x.id === id).now?.[0].right > 0), a.id);
    await run(page, 'panel.alerts');
    await page.locator(`[data-row="${a.id}"]`).waitFor();
    await t.shot(page, 'list');
    t.equal((await list()).filter((x) => x.status !== 'active').length, 0, 'all are watched');
  });

  await t.step('on a phone, in Chinese', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN' });
    await start(phone, 'BTCUSDT', '5m');
    await run(phone, 'alert.create', { print: 'sellImbalance' });
    await phone.waitForSelector('.alert-dialog');
    t.ok(await phone.evaluate(() => document.querySelector('.alert-dialog').scrollWidth <= innerWidth), 'nothing is cut off');
    await t.shot(phone, 'phone');
  });
}

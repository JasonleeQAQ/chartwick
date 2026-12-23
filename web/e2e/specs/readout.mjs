import { readFileSync } from 'node:fs';
import { PHONE, ready } from '../lib.mjs';
import { spot } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const run = (page, id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);

async function start(page) {
  await page.evaluate(() => { window.__chartwick.workspace.setSymbol('US:TEST'); window.__chartwick.workspace.setInterval('1D'); });
  await page.waitForTimeout(400);
  await ready(page);
  await run(page, 'indicator.removeAll');
  await run(page, 'indicator.add', { id: 'lib:ema', name: 'EMA' });
  await run(page, 'compare.add', { symbol: 'US:AAPL', where: 'pane' });
  await page.waitForFunction(() => {
    const c = window.__chartwick.chart();
    const m = c.plugin('indicators');
    const s = c.plugin('compare').list()[0];
    return m.list().every((i) => m.result(i.key)) && s && c.plugin('compare').view(s.key).valueAt(c.data.length - 5) !== null;
  });
}

const csv = async (t, page, name) => {
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator('.csv-dialog .btn.primary').click()]);
  const path = `${t.out}/${name}.csv`;
  await file.saveAs(path);
  return { name: file.suggestedFilename(), rows: readFileSync(path, 'utf8').split('\r\n').map((l) => l.split(',')) };
};

export default async function (t) {
  const page = await t.open();
  await start(page);

  await t.step('data window follows the cursor', async () => {
    await run(page, 'panel.data');
    await page.waitForSelector('.readout-group[data-group="main"]');
    t.equal(await page.locator('.readout-group').count(), 3, 'groups: symbol, compared, indicator');
    const p = await spot(page, 'chart.empty');
    await page.mouse.move(p.x, p.y);
    const want = await page.evaluate(() => { const c = window.__chartwick.chart(); return c.formatPrice(c.data.bars[c.crosshair.index].close); });
    await page.waitForFunction((w) => document.querySelector('.readout-group[data-group="main"]').textContent.includes(w), want);
    await t.shot(page, 'data-window');
    await page.locator('.readout-group').nth(1).click({ button: 'right' });
    await page.waitForSelector('.menu-pop [data-item="compare.remove"]');
    await page.keyboard.press('Escape');
  });

  await t.step('tooltip beside the cursor', async () => {
    await run(page, 'chart.tooltip');
    const p = await spot(page, 'chart.empty');
    await page.mouse.move(p.x + 9, p.y);
    await page.mouse.move(p.x, p.y);
    await page.waitForSelector('.readout-card:not([hidden])');
    await t.shot(page, 'tooltip');
    await run(page, 'chart.tooltip');
  });

  await t.step('csv: visible with ISO times, all with unix times', async () => {
    await run(page, 'chart.csv');
    await t.shot(page, 'csv-dialog');
    const a = await csv(t, page, 'visible');
    const info = await page.evaluate(() => { const c = window.__chartwick.chart(); const v = c.visibleBars(); return { n: v.to - v.from + 1, all: c.data.length, last: c.data.last.close }; });
    t.equal(a.name, 'TEST-1D.csv', 'file name');
    t.equal(a.rows.length - 1, info.n, 'rows for the bars on screen');
    t.equal(a.rows[0].slice(0, 7), ['time', 'open', 'high', 'low', 'close', 'volume', 'AAPL'], 'columns');
    t.ok(/^\d{4}-\d\d-\d\d$/.test(a.rows[1][0]), `date ${a.rows[1][0]}`);
    t.equal(Number(a.rows.at(-1)[4]), info.last, 'last close');
    t.ok(a.rows.at(-1).length === 8 && a.rows.at(-1)[7] !== '', 'value of the indicator');
    await run(page, 'chart.csv');
    await page.locator('.csv-dialog select').nth(0).selectOption({ label: 'All loaded' });
    await page.locator('.csv-dialog select').nth(1).selectOption({ label: 'Unix seconds' });
    const b = await csv(t, page, 'all');
    t.equal(b.rows.length - 1, info.all, 'rows for all bars');
    t.ok(/^\d{9,10}$/.test(b.rows[1][0]), `unix time ${b.rows[1][0]}`);
  });

  await t.step('table view, more rows by scrolling', async () => {
    await run(page, 'chart.table');
    await page.waitForSelector('.data-table tbody tr');
    t.equal(await page.locator('.data-table tbody tr').count(), 200, 'first rows');
    await t.shot(page, 'table');
    await page.evaluate(() => { const w = document.querySelector('.data-table'); w.scrollTop = w.scrollHeight; });
    await page.waitForFunction(() => document.querySelectorAll('.data-table tbody tr').length > 200);
    await page.keyboard.press('Escape');
  });

  await t.step('phone, light: table', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true, theme: 'light' });
    await start(phone);
    await run(phone, 'chart.table');
    await phone.waitForSelector('.data-table tbody tr');
    await t.shot(phone, 'phone-table');
  });
}

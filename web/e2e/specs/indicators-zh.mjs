import { run, start } from '../chart.mjs';
import { PHONE, until } from '../lib.mjs';

export const serverArgs = ['-tick', '0'];

const IDS = ['ema', 'bollinger', 'vwap', 'macd', 'rsi', 'supertrend', 'gmma', 'trading_sessions', 'chart_patterns_all', 'historical_volatility'];
// Written alike in Chinese
const ALIKE = /^(?:[KDJ]|[A-Z]{2,5}\d*(?:, SMA200)?|SMMA \(RMA\)|Sigma|Garman-Klass|Rogers-Satchell|Yang-Zhang|\d*[smhDWM]?)$/;
const asked = (page) => page.evaluate(() => performance.getEntriesByType('resource').some((r) => /library-zh/.test(r.name)));
const settled = (page) => until(page, () => { const l = window.__chartwick.chart().plugin('indicators').entries; return l.length === 1 && l.every((e) => e.view && !e.loading); }, null, { timeout: 30_000 });

/** Puts the indicator alone on the chart and opens its settings. */
async function open(page, id) {
  await run(page, 'indicator.removeAll');
  await run(page, 'indicator.add', { id, name: id });
  await settled(page);
  await page.evaluate(() => window.__chartwick.commands.run('indicator.settings', { ids: [window.__chartwick.chart().plugin('indicators').list()[0].key] }));
  await page.waitForSelector('.settings-dialog .form-row');
}
const close = async (page) => { await page.keyboard.press('Escape'); await page.waitForSelector('.settings-dialog', { state: 'detached' }); };
/** Every word of the page of inputs: names, headings, choices */
const words = (page) =>
  page.evaluate(() => {
    const own = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join('');
    return [...document.querySelectorAll('.settings-pane *')].map(own).filter(Boolean);
  });

export default async function (t) {
  // First and alone: all pages of a spec show the same layout.
  await t.step('English does without the table', async () => {
    const page = await t.open();
    await start(page, 'US:AAPL', '1D');
    await open(page, 'lib:ema');
    t.ok((await words(page)).includes('Length'), 'Length');
    t.equal(await asked(page), false, 'nothing fetched in English');
    await close(page);
    await page.close();
  });

  for (const [name, options] of [['desktop', {}], ['phone', { viewport: PHONE, touch: true, theme: 'light' }]]) {
    await t.step(`ten settings windows in Chinese: ${name}`, async () => {
      const page = await t.open({ ...options, lang: 'zh-CN' });
      await start(page, 'US:AAPL', '1h');
      t.equal(await asked(page), false, 'the names wait until settings are opened');
      for (const id of IDS) {
        await open(page, `lib:${id}`);
        const list = await words(page);
        const english = list.filter((w) => !/[\u4e00-\u9fff]/.test(w) && !ALIKE.test(w) && /[A-Za-z]{2}/.test(w));
        t.equal(english, [], `${id}: not in Chinese`);
        t.ok(list.length > 3, `${id}: ${list.length} words`);
        const wide = await page.evaluate(() => { const p = document.querySelector('.settings-pane'); return p.scrollWidth - p.clientWidth; });
        t.ok(wide <= 0, `${id}: ${wide} px too wide`);
        const tall = await page.evaluate(() => [...document.querySelectorAll('.settings-pane .form-label')].filter((l) => l.getBoundingClientRect().height > (l.textContent.length <= 4 ? 25 : 45)).map((l) => l.textContent));
        t.equal(tall, [], `${id}: names squeezed into a column`);
        await t.shot(page, `${name}-${id}`);
        await close(page);
      }
      t.equal(await asked(page), true, 'then they are fetched');
      await page.close();
    });
  }

  await t.step('names of the plots: data window, axis, page Style, alerts', async () => {
    const page = await t.open({ lang: 'zh-CN' });
    await start(page, 'US:AAPL', '1D');
    await run(page, 'indicator.removeAll');
    await run(page, 'indicator.add', { id: 'lib:bollinger', name: 'BB' });
    await settled(page);
    await run(page, 'chart.label.indicatorNames');
    await run(page, 'panel.data');
    const rows = () => page.evaluate(() => [...document.querySelectorAll('.readout-group:not([data-group=main]) .readout-row span')].map((x) => x.textContent));
    await until(page, () => [...document.querySelectorAll('.readout-row span')].some((x) => x.textContent === '中轨'));
    t.equal(await rows(), ['中轨', '上轨', '下轨'], 'data window');
    const axis = await page.evaluate(() => window.__chartwick.chart().plugin('indicators').entries[0].view.plots.map((d) => d.series.options().title));
    t.equal(axis, ['中轨', '上轨', '下轨'], 'axis');
    await t.shot(page, 'plots-data-window');
    const key = await page.evaluate(() => window.__chartwick.chart().plugin('indicators').list()[0].key);
    await run(page, 'indicator.settings', { ids: [key] });
    await page.click('.settings-dialog [role=tab][data-tab=style]');
    await page.waitForFunction(() => document.querySelector('.settings-pane')?.textContent.includes('中轨'));
    const english = (await words(page)).filter((w) => /[A-Za-z]{3}/.test(w));
    t.equal(english, [], 'page Style');
    await t.shot(page, 'plots-style');
    await close(page);
    await run(page, 'alert.create', { indicator: { key, plot: 1 } });
    const plot = page.locator('.dialog [data-f="c0.left.plot"]');
    await plot.waitFor();
    t.equal(await plot.locator('option').allTextContents(), ['中轨', '上轨', '下轨'], 'alert');
    await t.shot(page, 'plots-alert');
    await page.click('.dialog .btn.primary');
    await page.waitForSelector('.dialog', { state: 'detached' });
    const kept = await page.evaluate(async () => (await (await fetch('/api/alerts')).json()).alerts.at(-1).conditions[0].left);
    t.equal([kept.plot, kept.plotTitle], [1, 'Upper'], 'the alert has the name of the script');
    await page.close();
  });
}

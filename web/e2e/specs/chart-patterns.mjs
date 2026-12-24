import { closeDialog, run, setField, start, zoomTo } from '../chart.mjs';
import { DESKTOP, PHONE, until } from '../lib.mjs';
import { longPress } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const NAMES = ['Double Top', 'Double Bottom', 'Triple Top', 'Triple Bottom', 'Head and Shoulders', 'Inverse Head and Shoulders', 'Bullish Flag', 'Bearish Flag', 'Bullish Pennant', 'Bearish Pennant', 'Rectangle',
  'Ascending Triangle', 'Descending Triangle', 'Symmetrical Triangle', 'Rising Wedge', 'Falling Wedge', 'Cup and Handle', 'Inverted Cup and Handle'];

/** The labels and lines of the only indicator, null until it has a result with these inputs. */
const drawing = (inputs) => {
  const m = window.__chartwick.chart().plugin('indicators');
  const [i] = m.list();
  const r = i && m.result(i.key);
  if (!r) return null;
  for (const [k, v] of Object.entries(inputs ?? {})) if (i.inputs[k] !== v) return null;
  return { labels: (r.labels ?? []).map((l) => ({ t: l.t, y: l.y ?? l.price, text: l.text })), lines: (r.lines ?? []).length, last: window.__chartwick.chart().data.last.time };
};

/** Chart patterns and Elliott waves: found in the list, on the chart, set, watched by an alert. */
export default async function (t) {
  const page = await t.open({ viewport: DESKTOP });
  await start(page, 'US:AAPL', '1D');
  const search = async (words, id) => {
    await run(page, 'indicator.add');
    await page.fill('.search-input', words);
    await page.waitForSelector(`.ind-row[data-id="lib:${id}"]`);
  };
  const names = (d) => d.labels.map((l) => l.text.split('\n')[0]);
  const row = (text) => page.locator('.legend-row[data-row]').filter({ hasText: text });
  const item = (id) => page.locator(`.menu [data-item="${id}"]`);

  await t.step('every pattern is in the list, by its Chinese name too', async () => {
    for (const [words, id] of [['双底', 'chart_double_bottom'], ['head and shoulders', 'chart_inverse_head_shoulders'], ['杯柄', 'chart_cup_handle'], ['wedge', 'chart_falling_wedge'], ['艾略特', 'elliott_wave'], ['chart patterns', 'chart_patterns_all']]) {
      await search(words, id);
      if (id !== 'chart_patterns_all') await page.keyboard.press('Escape');
    }
    await t.shot(page, 'list');
    await page.click('.ind-row[data-id="lib:chart_patterns_all"]');
    await page.keyboard.press('Escape');
    await until(page, drawing);
  });

  await t.step('all patterns: names, targets, and what a longer pivot changes', async () => {
    await zoomTo(page, 420);
    const d = await until(page, drawing);
    t.ok(d.labels.length > 2 && d.lines >= 2 * d.labels.length, `${d.labels.length} patterns, ${d.lines} lines`);
    t.equal(names(d).filter((n) => !NAMES.includes(n)), [], 'names');
    t.equal(d.labels.map((l) => l.text.split('\n')[1] ?? '').filter((x) => !/^(Target (reached )?[\d.]+|Failed|)$/.test(x)), [], 'what became of them');
    await t.shot(page, 'patterns');
    await row('Chart Patterns').click({ button: 'right' });
    await item('indicator.settings').click();
    await page.waitForSelector('.dialog');
    await t.shot(page, 'settings');
    await setField(page, 'i0', 3);
    await setField(page, 'i15', false);
    await closeDialog(page);
    await page.waitForFunction((was) => { const m = window.__chartwick.chart().plugin('indicators'); const r = m.result(m.list()[0].key); return r && JSON.stringify((r.labels ?? []).map((l) => [l.t, l.text])) !== was; }, JSON.stringify(d.labels.map((l) => [l.t, l.text])));
    const e = await until(page, drawing);
    t.equal(names(e).filter((n) => / Triangle$/.test(n)), [], 'triangles are off');
    t.ok(e.labels.some((l) => /\nTarget (reached )?[\d.]+$/.test(l.text)), `no target: ${JSON.stringify(e.labels)}`);
    await t.shot(page, 'patterns-short-pivots');
  });

  await t.step('an alert on a breakout', async () => {
    await page.evaluate(() => fetch('/api/alerts/bulk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"action":"delete","filter":{}}' }));
    await row('Chart Patterns').click({ button: 'right' });
    await item('alert.create').first().click();
    await page.waitForSelector('.alert-dialog');
    const plot = page.locator('.alert-dialog [data-f="c0.left.plot"]');
    await plot.waitFor();
    const offered = await plot.locator('option').evaluateAll((l) => l.filter((o) => /^condition:|^alert$/.test(o.value)).map((o) => o.textContent.trim()));
    for (const want of ['Pattern found', 'Breakout up', 'Breakout down', 'Target reached', 'Pattern failed']) t.ok(offered.some((o) => o.includes(want)), `${want} is not offered: ${offered}`);
    await plot.selectOption({ label: await plot.locator('option').evaluateAll((l) => l.find((o) => /^condition:/.test(o.value) && o.textContent.includes('Breakout up')).textContent) });
    await t.shot(page, 'alert');
    await page.click('.alert-dialog button[type="submit"]');
    await page.waitForSelector('.alert-dialog', { state: 'detached' });
    const list = await page.evaluate(() => fetch('/api/alerts').then((r) => r.json()));
    t.equal([list.alerts.length, list.alerts[0].conditions[0].op], [1, 'fires'], 'saved');
    await run(page, 'indicator.removeAll');
  });

  await t.step('Elliott waves, with the wave to come', async () => {
    await search('elliott', 'elliott_wave');
    await page.click('.ind-row[data-id="lib:elliott_wave"]');
    await page.keyboard.press('Escape');
    const d = await until(page, drawing);
    t.ok(d.labels.length >= 3, `${d.labels.length} labels`);
    t.equal(d.labels.map((l) => l.text).filter((x) => !/^([1-5]|[ABC]|1 A|2 B|(5|3 C) {2}[\d.]+ {2}[\d.]+)$/.test(x)), [], 'texts');
    await t.shot(page, 'elliott');
    // Without the demand for sub-waves there is a count on nearly every chart, and its next wave ahead of the last bar.
    await row('Elliott Wave').dblclick();
    await page.waitForSelector('.dialog');
    await setField(page, 'i2', false);
    await closeDialog(page);
    await page.waitForFunction((n) => { const m = window.__chartwick.chart().plugin('indicators'); return (m.result(m.list()[0].key)?.labels ?? []).length !== n; }, d.labels.length);
    await t.shot(page, 'elliott-loose');
  });

  await t.step('light theme', async () => {
    const light = await t.open({ viewport: DESKTOP, theme: 'light' });
    await start(light, 'US:AAPL', '1D');
    await run(light, 'indicator.removeAll');
    for (const [id, name] of [['lib:chart_patterns_all', 'All Chart Patterns'], ['lib:elliott_wave', 'Auto Elliott Wave']]) await run(light, 'indicator.add', { id, name });
    await until(light, () => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().length === 2 && m.list().every((i) => m.result(i.key)); });
    await zoomTo(light, 420);
    await t.shot(light, 'light');
  });

  await t.step('on a phone, in Chinese', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN' });
    await start(phone, 'US:AAPL', '1D');
    await phone.evaluate(() => window.__chartwick.commands.run('indicator.removeAll'));
    await phone.evaluate(() => window.__chartwick.commands.run('indicator.add', { id: 'lib:chart_patterns_all', name: '全部图表形态' }));
    await until(phone, drawing);
    await zoomTo(phone, 260);
    const row = phone.locator('.legend-row[data-row^="ind-"]');
    // Folded on a small screen.
    if (!(await row.isVisible())) await phone.locator('.legend-summary').tap();
    const at = await row.locator('.legend-title').boundingBox();
    await longPress(phone, { x: at.x + at.width / 2, y: at.y + at.height / 2 });
    await phone.waitForSelector('.menu-sheet [data-item="indicator.settings"]');
    await t.shot(phone, 'phone-menu');
    await phone.locator('.menu-sheet [data-item="indicator.settings"]').click();
    await phone.waitForSelector('.dialog');
    await t.shot(phone, 'phone-settings');
    await phone.keyboard.press('Escape');
    await t.shot(phone, 'phone');
  });
}

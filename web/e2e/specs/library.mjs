import { run } from '../checks-panels.mjs';
import { ready } from '../lib.mjs';

export const serverArgs = ['-tick', '0'];

/** Where the last label, mark, box or line is, in seconds; null when some of them are in view or there are none. */
const lastOutOfView = () => {
  const m = window.__chartwick.chart().plugin('indicators');
  const r = m.result(m.list()[0].key);
  const at = [...(r.labels ?? []).map((x) => x.t), ...(r.shapes ?? []).flatMap((s) => s.points.map((p) => p.t)), ...(r.boxes ?? []).map((x) => x.t2), ...(r.lines ?? []).map((x) => x.t2)];
  const { from, to } = window.__chartwick.chart().visibleTimeRange();
  return at.length === 0 || at.some((x) => x >= from && x <= to) ? null : Math.max(...at);
};

/** Puts every script of the catalogue on a chart: none may fail, and sheets of pictures show how they look. */
export default async function (t) {
  const page = await t.open({ viewport: { width: 700, height: 460 } });
  await page.evaluate(() => window.__chartwick.panels.close('right'));
  // Data of the exchange exists for crypto pairs only; gaps and dividends for stocks only.
  await page.evaluate((s) => window.__chartwick.workspace.setSymbol(s), process.env.CHARTWICK_SYMBOL ?? 'BINANCE:BTCUSDT');
  await page.evaluate((tf) => window.__chartwick.workspace.setInterval(tf), process.env.CHARTWICK_TF ?? '1h');
  await page.waitForTimeout(500);
  await ready(page);
  await page.evaluate(() => window.__chartwick.commands.run('chart.volume'));
  const all = await page.evaluate(async () => (await (await fetch('/api/indicators')).json()).indicators.map((i) => ({ id: i.id, name: i.name })));
  const wanted = all.filter((i) => !process.env.CHARTWICK_IDS || process.env.CHARTWICK_IDS.split(',').includes(i.id.replace('lib:', '')));
  const failed = [];
  let sheet = [];
  let n = 0;
  const flush = async () => {
    if (sheet.length === 0) return;
    const view = await page.context().newPage();
    await view.setViewportSize({ width: 1600, height: 1320 });
    await view.setContent(`<body style="margin:0;background:#444;display:grid;grid-template-columns:repeat(4,1fr);gap:4px;font:12px sans-serif;color:#fff">${sheet.map((s) => `<div>${s.id}<br><img style="width:100%" src="data:image/png;base64,${s.png}"></div>`).join('')}</body>`);
    await view.screenshot({ path: `${t.out}/sheet-${String(++n).padStart(2, '0')}.png` });
    await view.close();
    sheet = [];
  };
  for (const { id, name } of wanted) {
    await run(page, 'indicator.removeAll');
    await run(page, 'chart.latest');
    await run(page, 'indicator.add', { id, name });
    const state = await page
      .waitForFunction(() => {
        const m = window.__chartwick.chart().plugin('indicators');
        const [i] = m.list();
        if (!i) return null;
        const error = m.problem(i.key);
        const r = m.result(i.key);
        if (error) return { error };
        return r ? { drawn: [r.plots, r.shapes, r.labels, r.lines, r.boxes, r.tables, r.polylines, r.candles, r.bgcolors, r.barcolors, r.hlines].reduce((x, l) => x + (l?.length ?? 0), 0) } : null;
      }, undefined, { timeout: 25_000 })
      .then((h) => h.jsonValue(), (err) => ({ error: String(err).split('\n')[0] }));
    if (state.error) failed.push(`${id}: ${state.error}`);
    else if (state.drawn === 0) failed.push(`${id}: draws nothing`);
    const at = state.error ? null : await page.evaluate(lastOutOfView);
    if (at !== null) await page.evaluate((x) => window.__chartwick.chart().goTo(x), at);
    await page.waitForTimeout(150);
    sheet.push({ id: id.replace('lib:', '') + (at === null ? '' : ' (earlier)'), png: (await page.locator('.center').screenshot()).toString('base64') });
    if (sheet.length === 20) await flush();
  }
  await flush();
  console.log(`  ${wanted.length} scripts, ${n} sheets`);
  if (failed.length > 0) throw new Error(`${failed.length} scripts failed:\n    ${failed.join('\n    ')}`);
}

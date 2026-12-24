/** Alerts on a line that is moved while the editor is open, on another device; and on lines of a logarithmic scale. */
import { DESKTOP } from '../lib.mjs';
import { run, still } from './drawing.mjs';

export const serverArgs = ['-tick', '0'];

export default async function alertsOnLines(t) {
  const page = await t.open({ viewport: DESKTOP });
  const list = () => page.evaluate(() => fetch('/api/alerts').then((r) => r.json()).then((r) => r.alerts));
  const day = async (p) => {
    await run(p, 'chart.interval', { tf: '1D' });
    await p.waitForFunction(() => window.__chartwick.chart().tf === '1D' && window.__chartwick.chart().data.length > 100);
    await still(p);
  };
  /** Points as days back from the last bar and parts of the last close. */
  const draw = (id, tool, points, style = {}) =>
    page.evaluate(([d, name, at, look]) => {
      const c = window.__chartwick.chart();
      const last = c.data.last;
      c.plugin('drawings').add([{ id: d, tool: name, pane: 'main', points: at.map(([back, part]) => ({ t: last.time - back * 86400, p: last.close * part })), style: look, z: 0, createdAt: Date.now() }]);
    }, [id, tool, points, style]);
  const edit = async (id) => {
    await run(page, 'alert.create', { drawingId: id });
    await page.waitForSelector('.alert-dialog');
  };
  const save = async () => {
    const before = new Set((await list()).map((a) => a.id));
    await page.click('.alert-dialog button[type="submit"]');
    await page.waitForSelector('.alert-dialog', { state: 'detached' });
    return (await list()).find((a) => !before.has(a.id));
  };
  await page.evaluate(() => fetch('/api/alerts/bulk', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'delete', filter: {} }) }));
  await day(page);
  const close = await page.evaluate(() => window.__chartwick.chart().data.last.close);

  await t.step('a line that another page moves while the editor is open', async () => {
    await draw('e2e-moved', 'hline', [[0, 1.03]]);
    const other = await t.open({ viewport: DESKTOP });
    await day(other);
    await other.waitForFunction(() => window.__chartwick.chart().plugin('drawings').get('e2e-moved'));
    await edit('e2e-moved');
    t.equal(await page.locator('[data-hint="moved"]').count(), 0, 'nothing to say yet');
    const move = (part) =>
      other.evaluate((p) => {
        const c = window.__chartwick.chart();
        c.plugin('drawings').update(['e2e-moved'], 'x', (d) => ({ ...d, points: [{ ...d.points[0], p }] }));
      }, close * part);
    await move(1.05);
    await page.locator('[data-hint="moved"]').waitFor();
    await t.shot(page, 'moved');
    const a = await save();
    t.ok(Math.abs(a.conditions[0].right.drawing.points[0].p - close * 1.05) < 1e-6, 'the alert is on the line as it is now');

    await edit('e2e-moved');
    await other.evaluate(() => window.__chartwick.chart().plugin('drawings').remove(['e2e-moved']));
    await page.locator('[data-hint="gone"]').waitFor();
    await t.shot(page, 'gone');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.alert-dialog', { state: 'detached' });
    await other.close();
  });

  await t.step('on a logarithmic scale the alert is where the line is seen', async () => {
    await page.evaluate(() => window.__chartwick.chart().scales.set('main', { mode: 'log' }));
    await draw('e2e-log', 'trendline', [[200, 0.4], [80, 0.8]], { extendR: true });
    // Where the line meets the last bar: straight between its points in the logarithm of the price.
    const seen = await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const [a, b] = c.plugin('drawings').get('e2e-log').points;
      const at = (time) => {
        const l = c.data.bars;
        const i = l.findLastIndex((x) => x.time <= time);
        return i + (l[i + 1] ? (time - l[i].time) / (l[i + 1].time - l[i].time) : 0);
      };
      const k = (at(c.data.last.time) - at(a.t)) / (at(b.t) - at(a.t));
      return { log: a.p * (b.p / a.p) ** k, linear: a.p + (b.p - a.p) * k };
    });
    const where = async (id) => {
      for (let i = 0; i < 100; i++) {
        const at = (await list()).find((a) => a.id === id)?.now?.[0].right;
        if (at) return at;
        await page.waitForTimeout(100);
      }
      throw new Error('it is nowhere');
    };
    await edit('e2e-log');
    const box = page.locator('.alert-dialog [data-f="logScale"]');
    t.ok(await box.isChecked(), 'says that it follows this scale');
    await t.shot(page, 'log');
    const a = await save();
    const got = await where(a.id);
    t.ok(Math.abs(got / seen.log - 1) < 1e-6, `the line is at ${seen.log}, the alert at ${got}`);
    t.ok(Math.abs(seen.log / seen.linear - 1) > 0.02, 'which is another price than on a linear scale');

    await edit('e2e-log');
    await box.uncheck();
    const b = await save();
    const plain = await where(b.id);
    t.ok(Math.abs(plain / seen.linear - 1) < 1e-6, `without it at ${plain}, want ${seen.linear}`);
    await page.evaluate(() => window.__chartwick.chart().scales.set('main', { mode: 'normal' }));
    await run(page, 'drawing.remove', { ids: ['e2e-log'] });
  });

  await t.step('the label is filled for some seconds after its alert has fired, then it is gone', async () => {
    const symbol = await page.evaluate(() => window.__chartwick.chart().symbol);
    const tick = (price) => fetch(`${t.server.url}/__fixture/price`, { method: 'POST', body: JSON.stringify({ symbol, price }) });
    await page.evaluate(([s, value]) => fetch('/api/alerts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol: s, name: 'Top', conditions: [{ left: { type: 'price' }, op: 'crossing', right: { type: 'value', value } }], trigger: 'once', enabled: true, notify: { popup: false } }) }), [symbol, close * 1.01]);
    const drawn = () => page.evaluate(() => window.__chartwick.chart().plugin('alert-lines').layer('main')?.layout.lines.map((l) => [l.level.title, l.level.alert.enabled]) ?? []);
    await page.waitForFunction(() => window.__chartwick.chart().plugin('alert-lines').layer('main')?.layout.lines.length === 1);
    await tick(close * 1.005);
    await page.waitForTimeout(600);
    await tick(close * 1.012);
    await page.waitForFunction(() => window.__chartwick.chart().plugin('alert-lines').layer('main')?.layout.lines[0]?.level.alert.enabled === false);
    t.equal(await drawn(), [['↕ Top', false]], 'over, and still there');
    await t.shot(page, 'fired');
    await page.waitForFunction(() => !window.__chartwick.chart().plugin('alert-lines').layer('main'), undefined, { timeout: 15_000 });
    await t.shot(page, 'fired-over');
  });
}

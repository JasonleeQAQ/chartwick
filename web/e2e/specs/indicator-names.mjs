import { join } from 'node:path';
import { run } from '../chart.mjs';
import { ready, ROOT, until } from '../lib.mjs';

/** Its file indicators/names.txt gives two indicators another name. */
export const serverArgs = ['-tick', '0', '-extras', join(ROOT, 'server/internal/extras/testdata/sample')];

const put = (page, kind, id, data) =>
  page.evaluate(async ([k, i, d]) => {
    const now = await fetch(`/api/docs/${k}`).then((r) => r.json());
    const rev = now.docs.find((x) => x.id === i)?.rev ?? 0;
    const r = await fetch(`/api/docs/${k}/${encodeURIComponent(i)}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rev, data: d }) });
    if (!r.ok) throw new Error(await r.text());
  }, [kind, id, data]);
const get = (page, kind, id) => page.evaluate(async ([k, i]) => (await (await fetch(`/api/docs/${k}/${encodeURIComponent(i)}`)).json()), [kind, id]);
const state = (page) =>
  page.evaluate(() => {
    const m = window.__chartwick.chart().plugin('indicators');
    return m.list().map((i) => ({ id: i.id, title: m.title(i.key), plots: m.result(i.key)?.plots.length ?? null, problem: m.problem(i.key) ?? null }));
  });
const settled = (page) => until(page, () => { const m = window.__chartwick?.chart()?.plugin('indicators'); return m && m.list().length > 0 && m.list().every((i) => m.result(i.key) || m.problem(i.key)); });

/** Other names an indicator may have in saved data, and indicators that are not here: a layout keeps both as they are. */
export default async function (t) {
  const { url } = t.server;
  const page = await t.open();
  t.expected.push(/status of (400|404)/); // for the indicator nobody has
  const indicators = [
    { key: 'a', id: 'mine:middle', visible: true },
    { key: 'b', id: 'mine:levels', visible: true, styles: { items: { 'plot:0': { color: '#e91e63' } } } },
    { key: 'c', id: 'mine:nothing', inputs: { length: 21, kept: 'as it is' }, visible: true, styles: { precision: 3 } },
    { key: 'd', id: 'extra:not_here', inputs: { x: 1.5 }, visible: false },
  ];
  await put(page, 'layout', 'other', { name: 'Other', grid: '1', charts: [{ id: 'c1', symbol: 'US:TEST', tf: '1h', type: 'candles', indicators }] });

  await t.step('other names are drawn, those of nothing are said to be missing', async () => {
    await page.goto('about:blank');
    await page.goto(`${url}/#layout=other`);
    await ready(page);
    await settled(page);
    const got = await state(page);
    t.equal(got.map((x) => x.id), indicators.map((x) => x.id), 'all four are there');
    t.ok(got[0].problem === null && got[1].problem === null && got[1].plots > 0, `the first two are worked out: ${JSON.stringify(got)}`);
    t.ok(got[2].problem, `the third says what is wrong: ${JSON.stringify(got[2])}`);
    t.ok(!/:|_/.test(got[0].title + got[1].title), `titles: ${got.map((x) => x.title)}`);
    await t.shot(page, 'other-names');
  });

  await t.step('saving the layout keeps the ids and what is set of them', async () => {
    const before = await get(page, 'layout', 'other');
    await run(page, 'chart.grid.vertical');
    let now = before;
    for (let i = 0; i < 40 && now.rev === before.rev; i++) {
      await page.waitForTimeout(250);
      now = await get(page, 'layout', 'other');
    }
    t.ok(now.rev > before.rev, 'saved again');
    const kept = now.data.charts[0].indicators;
    t.equal(kept.map((x) => [x.key, x.id]), indicators.map((x) => [x.key, x.id]), 'ids');
    t.equal(kept[2].inputs, indicators[2].inputs, 'inputs of the missing one');
    t.equal(kept[2].styles, indicators[2].styles, 'styles of the missing one');
    t.equal(kept[3].inputs, indicators[3].inputs, 'inputs of the hidden one');
    t.equal(kept[1].styles, indicators[1].styles, 'styles of one with another name');
  });

  await t.step('favourites under other names', async () => {
    await page.evaluate((ids) => window.__chartwick.store.update((s) => { s.prefs.indicatorFavorites = ids; }), ['mine:middle', 'mine:nothing']);
    await page.waitForTimeout(1500);
    const prefs = await page.evaluate(async () => (await (await fetch('/api/state')).json()).prefs);
    t.equal(prefs.indicatorFavorites, ['mine:middle', 'mine:nothing'], 'kept as they are');
  });
}

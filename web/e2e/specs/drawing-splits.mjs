/** A stock has split 4 for 1 (US:AAPL in the fixture, at the end of August of last year): what was drawn before is asked about, turned, taken back and never turned twice. */
import { PHONE, ready, until } from '../lib.mjs';
import { run, start } from '../chart.mjs';
import { item, spot } from './drawing-menu.mjs';
import { drawings, still } from './drawing.mjs';

const TOAST = '.toast:has-text("4:1")';
const title = (page) => page.locator(TOAST).locator('strong').innerText();
const names = ['level', 'far', 'trend', 'option', 'colour', 'moved', 'new'];
const near = (a, b) => Math.abs(a / b - 1) < 1e-9;

/** Prices of the chart's drawings by name, and their marks */
const now = async (page) => Object.fromEntries((await drawings(page)).map((d) => [d.name, { p: d.points.map((x) => x.p), splits: d.splits, data: d.data, mod: d.mod }]));
const shown = () => window.__chartwick.chart().plugin('drawings').list().length > 0;
/** After all has been looked at once more */
const quiet = async (t, page, why) => {
  await until(page, shown);
  // The page looks 0.8 s after a change; that nothing comes can only be waited for.
  await page.waitForTimeout(1500);
  t.equal(await page.locator(TOAST).count(), 0, why);
};

export default async function (t) {
  const page = await t.open();
  await start(page, 'US:AAPL', '1D');
  const split = await page.evaluate(async () => (await (await fetch('/api/events?symbol=US:AAPL')).json()).events.find((e) => e.kind === 'split'));
  t.equal(split.ratio, '4:1', 'the split of the fixture');

  /** Every round has drawings of its own: a page that is open keeps the newer version of those it knows. */
  let round = 0;
  const of = (name) => `dsplit${round}${name}`;
  /** As they were stored before the split, by whatever version */
  const seed = async () => {
    round++;
    const doc = await page.evaluate(async ([day, ids, prefix]) => {
      const c = window.__chartwick.chart();
      const m = c.plugin('drawings');
      const at = Date.parse(`${day}T04:00Z`) / 1000;
      const { bars } = c.data;
      const i = bars.findIndex((b) => b.time >= at);
      const [a, b] = [bars[Math.max(0, i - 40)], bars[Math.max(1, i - 8)]];
      const before = (at - 5 * 86_400) * 1000;
      const d = (name, tool, points, more = {}) => ({ id: `${prefix}${name}`, name, tool, pane: 'main', points, style: {}, z: ids.indexOf(name), sync: 'layout', createdAt: before, mod: before, ...more });
      const last = c.data.last;
      const items = [
        d('level', 'hline', [{ t: b.time, p: b.close * 4 }]),
        d('far', 'hline', [{ t: b.time, p: b.close * 9 }], { locked: true }),
        d('trend', 'trendline', [{ t: a.time, p: a.low * 4 }, { t: b.time, p: b.low * 4 }]),
        d('option', 'option', [{ t: b.time, p: b.close * 4 }, { t: last.time + 60 * 86_400, p: b.close * 4.4 }], { data: { legs: [{ kind: 'call', side: 1, count: 1, premium: 12 }], vol: 30 } }),
        d('colour', 'hline', [{ t: b.time, p: b.high * 4 }], { mod: Date.now() - 1000, style: { color: '#ff0000' } }),
        d('moved', 'hline', [{ t: b.time, p: b.high }], { mod: Date.now() - 1000 }),
        d('new', 'hline', [{ t: last.time, p: last.close * 1.02 }], { createdAt: Date.now() - 2000, mod: Date.now() - 1000 }),
      ];
      const id = m.docOf({});
      const { docs } = await (await fetch('/api/docs/drawings')).json();
      const have = docs.some((x) => x.id === id) ? await (await fetch(`/api/docs/drawings/${id}`)).json() : { rev: 0 };
      const put = await fetch(`/api/docs/drawings/${id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rev: have.rev, data: { v: 1, items, groups: [], gone: {} } }) });
      return { ok: put.ok, id, items };
    }, [split.date, names, of('')]);
    t.ok(doc.ok, 'stored');
    return { id: doc.id, was: Object.fromEntries(doc.items.map((d) => [d.name, d.points.map((x) => x.p)])) };
  };
  const again = async (p = page) => {
    await p.reload();
    await ready(p);
    await until(p, () => window.__chartwick.chart().plugin('drawings')?.list().length === 7);
    t.equal((await drawings(p)).filter((d) => !d.id.startsWith(of(''))).length, 0, 'those of this round');
  };
  const stored = (id) => page.evaluate((i) => fetch(`/api/docs/drawings/${i}`).then((r) => r.json()).then((d) => Object.fromEntries(d.data.items.map((x) => [x.name, x.points.map((y) => y.p)]))), id);
  /** A page keeps what it has not saved yet; the next round must not find it. */
  const saved = (marks) => until(page, async ([i, n]) => (await (await fetch(`/api/docs/drawings/${i}`)).json()).data.items.filter((d) => d.splits && !d.splits[0].left).length === n, [id, marks]);
  const turned = ['level', 'far', 'trend', 'option', 'colour'];
  const isTurned = (got, was, why) => {
    for (const n of names) t.ok(got[n].p.every((p, i) => near(p, turned.includes(n) ? was[n][i] / 4 : was[n][i])), `${why}: ${n} ${got[n].p} was ${was[n]}`);
  };
  const isOld = (got, was, why) => names.forEach((n) => t.equal(got[n].p, was[n], `${why}: ${n}`));

  let { id, was } = await seed();
  await t.step('the chart asks once, and does nothing by itself', async () => {
    const alert = await page.evaluate(async ([doc, p, line]) => (await (await fetch('/api/alerts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ symbol: 'US:AAPL', trigger: 'once', conditions: [{ left: { type: 'price' }, op: 'crossing', right: { type: 'drawing', drawing: { docId: doc, id: line, mod: 1, tool: 'hline', shape: 'level', points: [{ t: 1, p }] } } }] }) })).json()), [id, was.far[0], of('far')]);
    t.ok(alert.id, JSON.stringify(alert));
    await again();
    await page.waitForSelector(TOAST);
    t.equal(await title(page), 'AAPL split 4:1');
    t.ok(/^5 drawings are still at the prices from before .*Convert them\? Alerts on them go along\. If you leave them, .* can fire at once\.$/.test(await page.locator(`${TOAST} .toast-body`).innerText()), await page.locator(`${TOAST} .toast-body`).innerText());
    isOld(await now(page), was, 'nothing was changed');
    await t.shot(page, 'asks');
  });

  await t.step('converted, with a notice that has Undo', async () => {
    await page.locator(TOAST).getByRole('button', { name: 'Convert' }).click();
    await until(page, () => window.__chartwick.chart().plugin('drawings').list().filter((d) => d.splits).length === 5);
    const got = await now(page);
    isTurned(got, was, 'converted');
    t.equal(got.option.data.legs, [{ kind: 'call', side: 1, count: 4, premium: 3 }], 'four contracts at a quarter');
    await page.waitForSelector('.toast:has-text("5 drawings converted for the 4:1 split")');
    await t.shot(page, 'converted');
    await until(page, async ([p, line]) => Math.abs((await (await fetch('/api/alerts')).json()).alerts.find((a) => a.conditions[0].right?.drawing?.id === line).conditions[0].right.drawing.points[0].p / p - 1) < 1e-9, [was.far[0] / 4, of('far')]);
    const alert = await page.evaluate(async (line) => (await (await fetch('/api/alerts')).json()).alerts.find((a) => a.conditions[0].right?.drawing?.id === line).conditions[0].right.drawing.points[0].p, of('far'));
    t.ok(near(alert, was.far[0] / 4), `the alert on the line follows: ${alert}`);
    await page.locator('.toast:has-text("converted")').getByRole('button', { name: 'Undo' }).click();
    await until(page, () => !window.__chartwick.chart().plugin('drawings').list().some((d) => d.splits));
    isOld(await now(page), was, 'undone');
    await quiet(t, page, 'who takes it back is not asked at once again');
    await run(page, 'edit.redo');
    isTurned(await now(page), was, 'done again');
  });

  await t.step('not twice: after a reload, on a second page, or from the menus', async () => {
    await until(page, async (i) => (await (await fetch(`/api/docs/drawings/${i}`)).json()).data.items.filter((d) => d.splits).length === 5, id);
    await again();
    await quiet(t, page, 'nothing to ask');
    isTurned(await now(page), was, 'after a reload');
    await run(page, 'drawing.goTo', { ids: [of('level')] });
    await until(page, (line) => { const c = window.__chartwick.chart(); const m = c.plugin('drawings'); const y = m.context('main')?.y(m.get(line).points[0].p); return y > 60 && y < c.panes.rect('main').height - 60; }, of('level'));
    await still(page);
    await page.keyboard.press('Escape');
    await page.mouse.click(...(await spot(page, of('level'))), { button: 'right' });
    await page.waitForSelector('.menu');
    t.equal(await page.locator('.menu-label', { hasText: 'Convert for the' }).count(), 0, 'no entry to convert');
    await item(page, 0, 'Back to the prices before the 4:1 split').click();
    await until(page, (line) => window.__chartwick.chart().plugin('drawings').get(line).splits[0].left === true, of('level'));
    t.equal((await now(page)).level.p, was.level, 'back to what it was');
    await quiet(t, page, 'and not asked about');
    // An alert waits at this one: it would go back too.
    void run(page, 'drawing.splitBack', { ids: [of('far')] });
    const dialog = page.locator('.dialog', { hasText: 'can fire at once' });
    await dialog.waitFor();
    await t.shot(page, 'back-asks');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await dialog.waitFor({ state: 'detached' });
    t.ok(near((await now(page)).far.p[0], was.far[0] / 4), 'cancelled: it stays');
    void run(page, 'drawing.splitBack', { ids: [of('far')] });
    await dialog.getByRole('button', { name: 'Go back' }).click();
    await until(page, (line) => window.__chartwick.chart().plugin('drawings').get(line).splits[0].left === true, of('far'));
    t.equal((await now(page)).far.p, was.far, 'and back');
    await saved(3);
  });

  await t.step('two pages with the same question: one answer', async () => {
    ({ id, was } = await seed());
    const other = await page.context().newPage();
    await other.goto(page.url());
    await ready(other);
    await start(other, 'US:AAPL', '1D');
    await again();
    await again(other);
    await other.waitForSelector(TOAST);
    await page.waitForSelector(TOAST);
    await page.locator(TOAST).getByRole('button', { name: 'Convert' }).click();
    await until(other, () => window.__chartwick.chart().plugin('drawings').list().filter((d) => d.splits).length === 5);
    await until(other, (s) => !Array.from(document.querySelectorAll('.toast strong')).some((e) => e.textContent.includes(s)), 'split 4:1');
    isTurned(await now(other), was, 'on the other page');
    await until(page, async (i) => (await (await fetch(`/api/docs/drawings/${i}`)).json()).data.items.filter((d) => d.splits).length === 5, id);
    const kept = await stored(id);
    t.ok(near(kept.level[0], was.level[0] / 4), `stored once: ${kept.level} was ${was.level}`);
    await other.close();
  });

  await t.step('left as they are; the menus of the chart and of a drawing still can', async () => {
    ({ id, was } = await seed());
    await again();
    await page.waitForSelector(TOAST);
    await page.locator(TOAST).getByRole('button', { name: 'Leave them' }).click();
    await until(page, () => window.__chartwick.chart().plugin('drawings').list().filter((d) => d.splits?.[0].left).length === 5);
    isOld(await now(page), was, 'left');
    await until(page, async (i) => (await (await fetch(`/api/docs/drawings/${i}`)).json()).data.items.filter((d) => d.splits).length === 5, id);
    await again();
    await quiet(t, page, 'the answer counts for good');
    // Out of sight at four times the price: the object tree reaches it.
    await run(page, 'panel.objects');
    await page.locator('.tree-row', { hasText: 'level' }).first().click({ button: 'right' });
    await page.waitForSelector('.menu');
    await t.shot(page, 'menu-drawing');
    await item(page, 0, 'Convert for the 4:1 split').click();
    await until(page, (line) => window.__chartwick.chart().plugin('drawings').get(line).splits[0].left === undefined, of('level'));
    t.ok(near((await now(page)).level.p[0], was.level[0] / 4), 'this one alone');
    t.equal((await now(page)).far.p, was.far, 'and no other');
    await run(page, 'panel.objects');
    await saved(1);
  });

  await t.step('closed without an answer: the chart menu has it, and the next page asks again', async () => {
    ({ id, was } = await seed());
    await again();
    await page.waitForSelector(TOAST);
    await page.locator(TOAST).locator('.toast-head .icon-btn').click();
    await run(page, 'drawing.hide', { ids: [of('moved'), of('new')] });
    await quiet(t, page, 'not again on this page');
    const box = await page.evaluate(() => { const c = window.__chartwick.chart(); const r = c.panes.rect('main'); const o = c.root.getBoundingClientRect(); return [o.left + r.left + r.width * 0.3, o.top + r.top + r.height * 0.12]; });
    await page.mouse.click(...box, { button: 'right' });
    await page.waitForSelector('.menu');
    await t.shot(page, 'menu-chart');
    await item(page, 0, 'Convert 5 drawings for the 4:1 split').click();
    await until(page, () => window.__chartwick.chart().plugin('drawings').list().filter((d) => d.splits).length === 5);
    isTurned(await now(page), was, 'from the menu');
    await saved(5);
    await run(page, 'edit.undo');
    await saved(0);
    await again();
    await page.waitForSelector(TOAST);
  });

  await t.step('on a phone, in Chinese, in light', async () => {
    ({ id, was } = await seed());
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await start(phone, 'US:AAPL', '1D');
    await phone.waitForSelector(TOAST);
    t.equal(await title(phone), 'AAPL 已拆股 4:1');
    await t.shot(phone, 'phone-zh');
    const wide = await phone.evaluate(() => document.documentElement.scrollWidth);
    t.ok(wide <= 390, `page ${wide} wide`);
    await phone.locator(TOAST).getByRole('button', { name: '换算' }).tap();
    await until(phone, () => window.__chartwick.chart().plugin('drawings').list().filter((d) => d.splits).length === 5);
    isTurned(await now(phone), was, 'on the phone');
    await t.shot(phone, 'phone-zh-done');
  });
}

import { PHONE, until } from '../lib.mjs';
import { closeDialog, setField } from '../chart.mjs';
import { clickItem, longPress, readMenu } from '../menus.mjs';
import { closeAll, everyEntry, fingerprint, fresh, item, spot } from './drawing-menu.mjs';
import { at, click, draw, drawings, pick, plot, run, still } from './drawing.mjs';

/** The option on the chart and the expected move, used with mouse, keys and finger. */
export const serverArgs = ['-tick', '0'];

const DAY = 86_400;
const YEAR = 365 * DAY;
const number = (s) => Number(s.replace(/[,+]/g, '').replace('−', '-'));

/** A price by adding up what it pays over the normal distribution: no formula of the page is used. */
function priced(call, spot, strike, years, vol, rate) {
  const n = 20_000;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const z = -8 + (16 * (i + 0.5)) / n;
    const end = spot * Math.exp((rate - (vol * vol) / 2) * years + vol * Math.sqrt(years) * z);
    sum += Math.max(0, call ? end - strike : strike - end) * Math.exp(-z * z / 2);
  }
  return ((sum * 16) / n / Math.sqrt(2 * Math.PI)) * Math.exp(-rate * years);
}

/** Texts, lines and grips of a drawing as they are on the chart, and what is said at the pointer */
const shown = (page, id) =>
  page.evaluate((i) => {
    const c = window.__chartwick.chart();
    const m = c.plugin('drawings');
    const d = i ? m.get(i) : m.list().at(-1);
    const ctx = m.context('main');
    const root = c.root.getBoundingClientRect();
    const r = c.panes.rect('main');
    const put = ({ x, y }) => [root.left + r.left + x, root.top + r.top + y];
    const shapes = m.layer('main').shapes(d);
    const over = m.overlay('main', ctx);
    return {
      d: structuredClone(d),
      info: shapes.find((s) => s.k === 'text' && s.part === 'stats')?.text ?? '',
      tags: shapes.filter((s) => s.k === 'text' && s.part !== 'stats').map((s) => ({ part: s.part, text: s.text })),
      grips: Object.fromEntries(m.layer('main').grips(d).map((h) => [h.id, put(h)])),
      said: over.shapes.filter((s) => s.k === 'text').map((s) => s.text).join('\n'),
      box: shapes.filter((s) => s.k === 'area').map((s) => [...put(s.a), ...put(s.b)])[0],
      tick: c.tick(),
    };
  }, id);

const pull = async (page, from, to, keys = []) => {
  await page.mouse.move(...from, { steps: 2 });
  for (const k of keys) await page.keyboard.down(k);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 8 });
  await page.mouse.up();
  for (const k of keys) await page.keyboard.up(k);
};
const settings = async (page) => {
  await run(page, 'drawing.settings', { ids: [(await drawings(page))[0].id] });
  await page.waitForSelector('.drawing-settings');
};
const dayOf = (sec) => new Date(sec * 1000).toISOString().slice(0, 10);

export default async function (t) {
  const page = await t.open();
  const r = await plot(page);
  const one = () => shown(page);

  await t.step('one click: a call with the volatility of the bars, priced as an independent sum has it', async () => {
    t.equal(await page.evaluate(() => performance.getEntriesByType('resource').filter((e) => /option-parts/.test(e.name)).length), 0, 'its code is not there before');
    await pick(page, 'option');
    await page.mouse.move(...at(r, 0.5, 0.45), { steps: 4 });
    await t.shot(page, 'option-preview');
    await click(page, r, 0.6, 0.45);
    const s = await one();
    t.equal([s.d.tool, s.d.points.length, s.d.data.legs], ['option', 2, [{ kind: 'call', side: 1, count: 1 }]], 'one long call');
    console.log(s.info.split('\n').map((l) => `    ${l}`).join('\n'));
    const [entry, leg] = s.d.points;
    t.ok(![0, 6].includes(new Date(leg.t * 1000).getUTCDay()), `expires on a weekday, ${dayOf(leg.t)}`);
    t.ok(s.info.includes(dayOf(leg.t)), 'the day is written');
    t.ok(/not a quote/.test(s.info) && /realised over 20 bars/.test(s.info), 'says that it is a model, and where the volatility is from');
    const vol = await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const m = c.plugin('drawings');
      const i = m.context('main').index(m.list()[0].points[0].t);
      const l = c.data.bars.slice(i - 20, i + 1).map((b) => Math.log(b.close));
      const moves = l.slice(1).map((v, k) => v - l[k]);
      const mean = moves.reduce((a, b) => a + b, 0) / moves.length;
      return Math.sqrt((moves.reduce((a, b) => a + (b - mean) ** 2, 0) / (moves.length - 1)) * 252);
    });
    const written = Number(/Volatility ([\d.]+)%/.exec(s.info)[1]) / 100;
    t.ok(Math.abs(written - vol) / vol < 0.03, `volatility ${written}, counted here ${vol}`);
    // The volatility is typed, so that both reckon with the same figure.
    await settings(page);
    await t.shot(page, 'option-settings');
    await setField(page, 'own.volFrom', 'typed');
    await setField(page, 'own.vol', 30);
    await closeDialog(page);
    const now = await one();
    t.equal(now.d.data.vol, 30, 'typed');
    t.ok(/30\.0% a year, typed in/.test(now.info), 'and named so');
    const want = priced(true, entry.p, leg.p, (leg.t - entry.t) / YEAR, 0.3, now.d.data.bills.value / 100);
    const got = number(/, ([\d.,]+)\n/.exec(now.info)[1]);
    t.ok(Math.abs(got - want) < 0.011, `premium ${got}, summed up ${want}`);
    await page.keyboard.press('Escape');
    await t.shot(page, 'option-dark');
  });

  await t.step('the value under the pointer', async () => {
    const s = await one();
    const [x0, y0, x1, y1] = s.box;
    const place = [x0 + (x1 - x0) * 0.4, y0 + (y1 - y0) * 0.3];
    await page.mouse.move(...place, { steps: 3 });
    await page.waitForFunction(() => {
      const m = window.__chartwick.chart().plugin('drawings');
      return m.overlay('main', m.context('main')).shapes.some((x) => x.k === 'text');
    });
    const { said } = await one();
    const [, day] = / · (\d{4}-\d\d-\d\d)/.exec(said);
    const price = number(/\n([\d.,]+) ·/.exec(said)[1]);
    const [entry, leg] = s.d.points;
    const paid = priced(true, entry.p, leg.p, (leg.t - entry.t) / YEAR, 0.3, s.d.data.bills.value / 100);
    // The day is written, not the hour: the value has to lie between those at both its ends.
    const ends = [-1, 1.5].map((n) => (priced(true, price, leg.p, Math.max(1, leg.t - Date.parse(`${day}T00:00Z`) / 1000 - n * DAY) / YEAR, 0.3, s.d.data.bills.value / 100) - paid) * 100);
    const got = number(/^([+−\d.,]+)/.exec(said)[1]);
    t.ok(got <= ends[0] + 1 && got >= ends[1] - 1, `${got} between ${ends}`);
    await t.shot(page, 'option-readout');
    await page.mouse.move(x0 - 60, y0 - 10);
    await until(page, () => {
      const m = window.__chartwick.chart().plugin('drawings');
      return !m.overlay('main', m.context('main')).shapes.some((x) => x.k === 'text');
    });
  });

  await t.step('strike, expiry and entry are dragged; undo; lock', async () => {
    const id = (await drawings(page))[0].id;
    const select = () => page.evaluate((i) => window.__chartwick.chart().plugin('drawings').select([i]), id);
    await select();
    const a = await one();
    await t.shot(page, 'option-selected');
    const { 'strike:0': strike, 'expiry:0': expiry, entry } = a.grips;
    t.ok(strike && expiry && entry, 'three grips');
    await pull(page, strike, [strike[0], strike[1] - 60]);
    const b = await one();
    t.ok(b.d.points[1].p > a.d.points[1].p && b.d.points[1].t === a.d.points[1].t, 'a higher strike');
    t.equal(b.d.points[0], a.d.points[0], 'the entry stays');
    t.ok(Math.abs(b.d.points[1].p * 2 - Math.round(b.d.points[1].p * 2)) < 1e-6, `a usual strike, ${b.d.points[1].p}`);
    await pull(page, b.grips['expiry:0'], [b.grips['expiry:0'][0] - 60, b.grips['expiry:0'][1] + 30]);
    const c = await one();
    t.ok(c.d.points[1].t < b.d.points[1].t && c.d.points[1].p === b.d.points[1].p, 'an earlier expiry');
    t.ok(![0, 6].includes(new Date(c.d.points[1].t * 1000).getUTCDay()), 'on a weekday');
    await pull(page, c.grips.entry, [c.grips.entry[0] - 80, c.grips.entry[1] + 40]);
    const d = await one();
    t.ok(d.d.points[0].t < c.d.points[0].t && d.d.points[0].p < c.d.points[0].p, 'an earlier, lower entry');
    t.equal(d.d.points[1], c.d.points[1], 'strike and expiry stay');
    for (const was of [c, b, a]) {
      await page.keyboard.press('Control+z');
      t.equal((await drawings(page))[0].points, was.d.points, 'undone');
    }
    await run(page, 'drawing.lock', { ids: [id] });
    await pull(page, strike, [strike[0], strike[1] - 60]);
    t.equal((await drawings(page))[0].points, a.d.points, 'a locked one stays');
    await run(page, 'drawing.lock', { ids: [id] });
    // Drag of the whole and the arrow keys
    await run(page, 'chart.reset');
    await still(page);
    await select();
    await page.mouse.move(...at(r, 0.3, 0.1));
    await page.keyboard.press('ArrowRight');
    const e = (await drawings(page))[0];
    t.ok(e.points[0].t > a.d.points[0].t && ![0, 6].includes(new Date(e.points[1].t * 1000).getUTCDay()), 'moved by a key, and it still expires on a weekday');
    await page.keyboard.press('Control+z');
  });

  await t.step('settings: strike, expiry, own premium; one undo', async () => {
    const before = (await drawings(page))[0];
    await settings(page);
    const leg = 'own.legs.l0';
    const strike = before.points[1].p + 5;
    await setField(page, `${leg}.side`, -1);
    await setField(page, `${leg}.kind`, 'put');
    await setField(page, `${leg}.strike`, strike);
    await setField(page, `${leg}.count`, 2);
    await setField(page, `${leg}.typed`, true);
    await setField(page, `${leg}.typed`, 12.5, 1); // in the row of its tick
    // A Saturday: the Friday before is meant.
    const date = new Date(before.points[1].t * 1000);
    date.setUTCDate(date.getUTCDate() + ((6 - date.getUTCDay() + 7) % 7) + 7);
    await page.locator(`.drawing-settings [data-key="${leg}.expiry"] input`).first().fill(date.toISOString().slice(0, 10));
    await page.keyboard.press('Tab');
    await t.shot(page, 'option-settings-leg');
    await page.locator('.drawing-settings [data-tab="style"]').click();
    await t.shot(page, 'option-settings-style');
    await closeDialog(page);
    const s = await one();
    t.equal(s.d.data.legs, [{ kind: 'put', side: -1, count: 2, premium: 12.5 }], 'the leg');
    t.equal([s.d.points[1].p, new Date(s.d.points[1].t * 1000).getUTCDay()], [strike, 5], 'strike and Friday');
    t.ok(s.info.includes('Received 2,500.00\n'), s.info);
    await page.keyboard.press('Control+z');
    const now = (await drawings(page))[0];
    t.equal([now.points, now.data], [before.points, before.data], 'all of it undone at once');
  });

  await t.step('template, copy and paste, object tree', async () => {
    const id = (await drawings(page))[0].id;
    await page.evaluate((i) => window.__chartwick.chart().plugin('drawings').setStyle([i], { opacity: 35 }), id);
    await run(page, 'drawing.template.saveDefault', { ids: [id] });
    await draw(page, r, 'option', [0.4, 0.3, 0.5, 0.6]);
    const next = (await drawings(page)).at(-1);
    t.equal([next.style.opacity ?? 35, next.data.vol], [35, undefined], 'the look goes to the next one, the typed volatility does not');
    await run(page, 'drawing.template.clearDefault', { ids: [id] });
    await run(page, 'drawing.remove', { ids: [next.id] });
    await page.evaluate((i) => window.__chartwick.chart().plugin('drawings').select([i]), id);
    await page.keyboard.press('Control+c');
    await page.keyboard.press('Control+v');
    await page.waitForFunction(() => window.__chartwick.chart().plugin('drawings').list().length === 2);
    const [a, b] = await drawings(page);
    t.equal([b.data, b.points.length], [a.data, a.points.length], 'the copy has the legs');
    await run(page, 'panel.objects');
    await page.waitForSelector('.tree-row');
    t.equal(await page.locator('.tree-row', { hasText: 'Long call' }).count(), 2, 'both are in the tree');
    await run(page, 'panel.objects');
    await fresh(page);
  });

  await t.step('an alert at the break-even', async () => {
    await draw(page, r, 'option', [0.6, 0.3, 0.7, 0.5]);
    await page.keyboard.press('Escape');
    const s = await one();
    const even = number(/Break-even ([\d.,]+)/.exec(s.tags.find((x) => x.part === 'even').text)[1]);
    const p = await spot(page, s.d.id);
    await page.mouse.click(...p, { button: 'right' });
    await item(page, 0, 'Add alert at').click();
    await page.waitForFunction(() => document.querySelectorAll('.menu').length === 2);
    await t.shot(page, 'option-alert-menu');
    await page.locator('.menu').nth(1).locator('.menu-item', { hasText: 'Break-even' }).click();
    await page.waitForSelector('.alert-dialog');
    const values = await page.locator('.alert-dialog input').evaluateAll((l) => l.map((x) => Number(x.value)));
    t.ok(values.some((v) => Math.abs(v - even) <= s.tick), `an alert at ${even}, not ${values}`);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.alert-dialog', { state: 'detached' });
  });

  await t.step('four tools in the bar: calls and puts, bought and sold', async () => {
    await fresh(page);
    await page.locator('.draw-slot', { has: page.locator('[data-draw="forecast"]') }).locator('.draw-more').click();
    await page.waitForSelector('.draw-flyout .menu-item');
    const names = await page.locator('.draw-flyout .menu-item').allInnerTexts();
    const from = names.findIndex((n) => n.includes('Short position'));
    t.equal(names.slice(from + 1, from + 6).map((n) => n.trim()), ['Long call', 'Long put', 'Short call', 'Short put', 'Expected move'], 'right after the two positions');
    await t.shot(page, 'option-tools');
    await page.keyboard.press('Escape');
    for (const [name, kind, side] of [['Long call', 'call', 1], ['Long put', 'put', 1], ['Short call', 'call', -1], ['Short put', 'put', -1]]) {
      await fresh(page);
      await page.locator('.draw-slot', { has: page.locator('[data-draw="forecast"]') }).locator('.draw-more').click();
      await page.locator('.draw-flyout .menu-item', { hasText: name }).click();
      await until(page, (n) => window.__chartwick.commands.list().some((c) => c.id.startsWith('drawing.tool.option') && c.checked() && document.querySelector('[data-draw="forecast"]').getAttribute('aria-label') === n), name);
      await click(page, r, 0.55, 0.45);
      const s = await one();
      t.equal([s.d.tool, s.d.data.legs], ['option', [{ kind, side, count: 1 }]], `${name}: a drawing of the one tool, so that 0.8 reads it`);
      t.ok(new RegExp(`^${name} [\\d.,]+, `).test(s.info) && (side === 1 ? /Paid/ : /Received/).test(s.info), s.info);
      await page.keyboard.press('Escape');
      await t.shot(page, `option-${kind}-${side}`);
    }
  });

  await t.step('the interest is that of the bills, or one that is typed', async () => {
    await fresh(page);
    const bills = await page.evaluate(async () => {
      const y = await (await fetch('/api/yields')).json();
      return { value: y.curves[0]?.values[y.terms.indexOf('3M')], day: y.curves[0]?.date };
    });
    await draw(page, r, 'option', [0.6, 0.3, 0.7, 0.5]);
    const s = await one();
    t.equal(s.d.data.bills, bills, 'as the program has it');
    t.ok(s.info.includes(`Interest ${bills.value}% a year, US Treasury bills of ${bills.day}`), s.info);
    await settings(page);
    await setField(page, 'own.rateFrom', 'typed');
    await setField(page, 'own.rate', 2);
    await closeDialog(page);
    const now = await one();
    t.ok(now.d.data.bills === undefined && now.d.style.rate === 2 && now.info.includes('Interest 2% a year, typed in'), now.info);
    await run(page, 'drawing.template.reset', { ids: [now.d.id] });
  });

  await t.step('open as payoff, change it there, and back on the chart', async () => {
    await fresh(page);
    await draw(page, await plot(page), 'option-short-put', [0.92, 0.3, 0.95, 0.5]);
    // A quarter ahead; what is over is not offered.
    await page.evaluate(() => {
      const m = window.__chartwick.chart().plugin('drawings');
      const d = m.list()[0];
      const ahead = Math.floor(Date.now() / 86_400_000) + 90;
      // A Tuesday: only the four holidays with a fixed date can fall on it, and nothing expires on a holiday.
      let day = ahead + ((9 - new Date(ahead * 86_400_000).getUTCDay()) % 7);
      if (['01-01', '06-19', '07-04', '12-25'].includes(new Date(day * 86_400_000).toISOString().slice(5, 10))) day += 7;
      m.update([d.id], 'dr.do.points', (x) => ({ ...x, points: [x.points[0], { ...x.points[1], t: day * 86_400 + 20 * 3600 }] }));
    });
    const s = await one();
    await page.keyboard.press('Escape');
    await page.mouse.click(...(await spot(page, s.d.id)), { button: 'right' });
    await item(page, 0, 'Open as payoff').click();
    await page.waitForSelector('.opt-leg [data-field="strike"]');
    const leg = async () => ({ side: await page.locator('.opt-leg .opt-side').innerText(), kind: await page.locator('.opt-leg select').inputValue(), strike: Number(await page.locator('.opt-leg [data-field="strike"]').inputValue()), expiry: await page.locator('.opt-leg [data-field="expiry"]').inputValue() });
    t.equal(await leg(), { side: 'Sell', kind: 'put', strike: s.d.points[1].p, expiry: dayOf(s.d.points[1].t) }, 'the same leg');
    await t.shot(page, 'payoff');
    await page.locator('.opt-leg [data-field="count"]').fill('3');
    await page.keyboard.press('Tab');
    await page.locator('[data-act="chart"]').click();
    await until(page, () => window.__chartwick.chart().plugin('drawings').list()[0]?.data.legs[0].count === 3);
    const back = await one();
    t.equal([(await drawings(page)).length, back.d.id, back.d.points], [1, s.d.id, s.d.points], 'the drawing itself was changed, no second one made');
    t.equal(back.d.data, { ...s.d.data, legs: [{ kind: 'put', side: -1, count: 3 }] }, 'and only its count');
    t.equal(await page.locator('.opt-part').isVisible(), false, 'the chart is in sight');
    await t.shot(page, 'payoff-back');
    await run(page, 'edit.undo');
    t.equal((await one()).d.data, s.d.data, 'undone');
    // Without a drawing it came from: a new one, at the newest bar
    await run(page, 'drawing.removeAll');
    await run(page, 'options.payoff');
    await page.locator('[data-plan="bullCall"]').click();
    await until(page, () => document.querySelectorAll('.opt-leg[data-leg]').length === 2);
    await page.mouse.click(...(await page.locator('[data-chart="payoff"] canvas').first().boundingBox().then((b) => [b.x + b.width / 2, b.y + b.height / 2])), { button: 'right' });
    await item(page, 0, 'Show on the chart').click();
    await until(page, () => window.__chartwick.chart().plugin('drawings').list().length === 1);
    const spread = await one();
    t.equal([spread.d.tool, spread.d.data.legs.map((l) => [l.kind, l.side])], ['option', [['call', 1], ['call', -1]]], 'the spread');
    t.equal(await page.evaluate(() => { const c = window.__chartwick.chart(); return c.plugin('drawings').list()[0].points[0].t === c.data.last.time; }), true, 'from the newest bar on');
    await run(page, 'options.payoff');
    await page.locator('[data-act="clear"]').click();
    await run(page, 'markets.close');
  });

  await t.step('legs that stood on the page come back when a drawing took their place', async () => {
    await fresh(page);
    await run(page, 'options.payoff', { symbol: await page.evaluate(() => window.__chartwick.chart().symbol) });
    await page.locator('[data-plan="condor"]:not([disabled])').click();
    await until(page, () => document.querySelectorAll('.opt-leg[data-leg]').length === 4);
    await page.locator('.opt-leg[data-leg="2"] [data-field="count"]').fill('7');
    await page.keyboard.press('Tab');
    const legs = () => page.evaluate(() => [...document.querySelectorAll('.opt-leg[data-leg]')].map((l) => [l.querySelector('.opt-side').textContent, ...[...l.querySelectorAll('select, [data-field="count"], [data-field="strike"], [data-field="expiry"]')].map((e) => e.value)]));
    const mine = await legs();
    t.ok(mine.length === 4 && mine[2].includes('7'), JSON.stringify(mine));
    await run(page, 'markets.close');
    await draw(page, await plot(page), 'option', [0.92, 0.3, 0.95, 0.5]);
    await page.evaluate(() => {
      const m = window.__chartwick.chart().plugin('drawings');
      const ahead = (Math.floor(Date.now() / 86_400_000) + 90) * 86_400 + 20 * 3600;
      m.update([m.list()[0].id], 'dr.do.points', (x) => ({ ...x, points: [x.points[0], { ...x.points[1], t: ahead }] }));
    });
    const { d } = await one();
    await run(page, 'drawing.payoff', { ids: [d.id] });
    await until(page, () => document.querySelectorAll('.opt-leg[data-leg]').length === 1);
    const undo = page.locator('.toast:has-text("were replaced") button:has-text("Undo")');
    await undo.waitFor();
    await t.shot(page, 'payoff-replaced');
    await undo.click();
    await until(page, () => document.querySelectorAll('.opt-leg[data-leg]').length === 4);
    t.equal(await legs(), mine, 'the legs with what was typed');
    // The same legs once more take nothing away, and say nothing.
    await run(page, 'drawing.payoff', { ids: [d.id] });
    await undo.waitFor();
    await run(page, 'markets.close');
    await undo.waitFor({ state: 'detached', timeout: 15_000 });
    await run(page, 'drawing.payoff', { ids: [d.id] });
    await until(page, () => document.querySelectorAll('.opt-leg[data-leg]').length === 1);
    await still(page);
    t.equal(await undo.count(), 0, 'notices');
    await page.locator('[data-act="clear"]').click();
    await run(page, 'markets.close');
  });

  await t.step('on a logarithmic scale', async () => {
    await fresh(page);
    await draw(page, r, 'option', [0.6, 0.3, 0.7, 0.5]);
    const linear = await one();
    await run(page, 'chart.scale.log');
    await still(page);
    const log = await one();
    t.equal(log.info, linear.info, 'the same figures');
    t.ok(log.box[3] !== linear.box[3], 'in another place');
    await page.keyboard.press('Escape');
    await t.shot(page, 'option-log');
    await run(page, 'chart.scale.log');
    await still(page);
  });

  const done = new Set();
  const place = [0.55, 0.3, 0.7, 0.5];
  for (const tool of ['option', 'expectedmove']) {
    await t.step(`right click, every entry: ${tool}`, async () => {
      let id = '';
      const names = await everyEntry(t, page, {
        name: tool,
        done,
        shot: true,
        setUp: async () => {
          await fresh(page);
          await draw(page, r, tool, place);
          await page.keyboard.press('Escape');
          id = (await drawings(page))[0].id;
        },
        open: async () => {
          await still(page);
          const p = await spot(page, id);
          t.ok(p, `${tool} can be hit`);
          await page.mouse.click(...p, { button: 'right' });
          await page.waitForSelector('.context-menu .menu-item');
        },
      });
      console.log(`    ${names.join(' | ')}`);
    });
  }

  await t.step('right click on one leg of a spread with typed figures: every entry', async () => {
    let id = '';
    const names = await everyEntry(t, page, {
      name: 'leg',
      done: new Set([...done].filter((x) => !/Sell instead|Buy instead|Make it|Remove a leg|Back to|Swap/.test(x))),
      shot: true,
      setUp: async () => {
        await fresh(page);
        await draw(page, r, 'option', place);
        await page.keyboard.press('Escape');
        id = (await drawings(page))[0].id;
        await run(page, 'drawing.action', { ids: [id], action: 'plan.bullCall' });
        await page.evaluate((i) => {
          const m = window.__chartwick.chart().plugin('drawings');
          m.update([i], 'dr.do.style', (d) => ({ ...d, data: { vol: 25, legs: d.data.legs.map((l) => ({ ...l, premium: 9 })) } }));
        }, id);
      },
      open: async () => {
        await still(page);
        const p = await page.evaluate((i) => {
          const c = window.__chartwick.chart();
          const m = c.plugin('drawings');
          const layer = m.layer('main');
          const s = layer.shapes(m.get(i)).find((x) => x.k === 'line' && x.part === 'leg:1');
          const root = c.root.getBoundingClientRect();
          const box = c.panes.rect('main');
          for (let x = s.a.x + 5; x < s.b.x; x += 4) if (layer.hit({ x, y: s.a.y }, false)?.part === 'leg:1') return [root.left + box.left + x, root.top + box.top + s.a.y];
          return null;
        }, id);
        t.ok(p, 'the line of the second leg can be hit');
        await page.mouse.click(...p, { button: 'right' });
        await page.waitForSelector('.context-menu .menu-item');
      },
    });
    for (const want of ['Buy instead of sell', 'Make it a put', 'Back to the realised volatility', 'Back to the premiums of the model']) t.ok(names.some((n) => n.endsWith(want)), `${want} in ${names}`);
  });

  await t.step('spreads', async () => {
    await fresh(page);
    await draw(page, r, 'option', place);
    const { id } = (await drawings(page))[0];
    for (const [plan, evens] of [['condor', 2], ['straddle', 2], ['calendar', 2], ['bullCall', 1], ['covered', 1]]) {
      await run(page, 'drawing.action', { ids: [id], action: `plan.${plan}` });
      await page.keyboard.press('Escape');
      const s = await one();
      const line = /Break-even at expiry (.*)/.exec(s.info)?.[1] ?? '';
      t.equal(line.split(' / ').length, evens, `${plan}: ${line}`);
      await t.shot(page, `option-${plan}`);
    }
    await run(page, 'edit.undo');
  });

  await t.step('the expected move: widths, past cones, its end dragged', async () => {
    await fresh(page);
    await pick(page, 'expectedmove');
    await click(page, r, 0.65, 0.45);
    await page.keyboard.press('Escape');
    const s = await one();
    console.log(s.info.split('\n').map((l) => `    ${l}`).join('\n'));
    console.log(`    ${s.tags.map((x) => x.text).join(' | ')}`);
    await t.shot(page, 'move-dark');
    const days = Number(/over ([\d.]+) trading/.exec(s.info)[1]);
    const facts = await page.evaluate((n) => {
      const c = window.__chartwick.chart();
      const m = c.plugin('drawings');
      const i = m.context('main').index(m.list()[0].points[0].t);
      const { bars } = c.data;
      const log = bars.map((b) => Math.log(b.close));
      const sd = (at) => {
        const moves = Array.from({ length: 20 }, (_, k) => log[at - k] - log[at - k - 1]);
        const mean = moves.reduce((a, b) => a + b, 0) / 20;
        return Math.sqrt(moves.reduce((a, b) => a + (b - mean) ** 2, 0) / 19);
      };
      const held = [0, 0, 0];
      let cones = 0;
      for (let at = 20; at + n < bars.length; at++) {
        cones++;
        [1, 2, 3].forEach((k, j) => (held[j] += Math.abs(log[at + n] - log[at]) <= k * sd(at) * Math.sqrt(n) ? 1 : 0));
      }
      return { close: bars[i].close, sd: sd(i), held: held.map((h) => Math.round((h / cones) * 100)), cones, bars: bars.length };
    }, Math.round(days));
    const edge = number(/^\+1σ\s+([\d.,]+)/.exec(s.tags.find((x) => x.text.startsWith('+1σ')).text)[1]);
    const want = facts.close * Math.exp(facts.sd * Math.sqrt(days));
    t.ok(Math.abs(edge / want - 1) < 0.004, `+1σ at ${edge}, counted here ${want}`);
    const said = [...s.info.matchAll(/σ (\d+)(?:\.\d+)?%/g)].map((x) => Number(x[1]));
    t.ok(said.length === 3 && said.every((v, i) => Math.abs(v - facts.held[i]) <= 1), `held ${said}, counted here ${facts.held}`);
    t.ok(s.info.includes(`${facts.cones} cones`) || s.info.includes(facts.cones.toLocaleString('en-US')), `${facts.cones} cones of ${facts.bars} bars`);
    await page.evaluate(() => { const m = window.__chartwick.chart().plugin('drawings'); m.select([m.list()[0].id]); });
    const { grips } = await one();
    await pull(page, grips.end, [grips.end[0] - 50, grips.end[1] + 30]);
    const now = await one();
    t.ok(now.d.points[1].t < s.d.points[1].t && now.d.points[0].t === s.d.points[0].t, 'shorter');
    await page.keyboard.press('Control+z');
    t.equal((await drawings(page))[0].points, s.d.points, 'undone');
    await settings(page);
    await t.shot(page, 'move-settings');
    await setField(page, 'own.days', 10);
    await closeDialog(page);
    t.ok(/over 10 trading days/.test((await one()).info), 'ten trading days');
    await page.mouse.move(...at(r, 0.65, 0.45));
    await page.keyboard.press('Escape');
  });

  await t.step('scrolling and zooming do not count anything again', async () => {
    await fresh(page);
    await draw(page, r, 'option', [0.6, 0.3, 0.7, 0.45]);
    await draw(page, r, 'expectedmove', [0.35, 0.3, 0.7, 0.6]);
    await page.keyboard.press('Escape');
    const q = await page.evaluate(async () => {
      const c = window.__chartwick.chart();
      const m = c.plugin('drawings');
      const layer = m.layer('main');
      const ts = c.lwc.timeScale();
      const times = [];
      for (let k = 0; k < 80; k++) {
        const v = ts.getVisibleLogicalRange();
        const zoom = k > 40 ? 0.4 : 0;
        ts.setVisibleLogicalRange({ from: v.from - 0.5 - zoom, to: v.to - 0.5 + zoom });
        await new Promise((ok) => requestAnimationFrame(ok));
        m.version++;
        const t0 = performance.now();
        for (const d of m.list()) layer.shapes(d);
        times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      return [0.5, 0.95].map((k) => Math.round(times[Math.floor(times.length * k)] * 100) / 100);
    });
    console.log(`    both drawings take ${q[0]} ms of a frame (95 %: ${q[1]})`);
    t.ok(q[0] < 4, `median ${q[0]} ms`);
  });

  await t.step('light, and in Chinese', async () => {
    await fresh(page);
    await draw(page, r, 'option', [0.62, 0.3, 0.7, 0.4]);
    await draw(page, r, 'expectedmove', [0.3, 0.3, 0.7, 0.6]);
    await page.waitForTimeout(1500);
    const zh = await t.open({ theme: 'light', lang: 'zh-CN' });
    await zh.waitForFunction(() => window.__chartwick.chart().plugin('drawings').list().length === 2);
    await still(zh);
    await t.shot(zh, 'light-zh');
    const text = (await shown(zh)).info + (await shown(zh, (await drawings(zh)).find((d) => d.tool === 'option').id)).info;
    t.ok(/不是报价/.test(text) && /个交易日/.test(text) && !/[a-z]{4,}/i.test(text), text);
    const zr = await plot(zh);
    await run(zh, 'drawing.settings', { ids: [(await drawings(zh)).find((d) => d.tool === 'option').id] });
    await zh.waitForSelector('.drawing-settings');
    await t.shot(zh, 'settings-zh');
    await zh.keyboard.press('Escape');
    await zh.mouse.click(...(await spot(zh, (await drawings(zh)).find((d) => d.tool === 'option').id)), { button: 'right' });
    await zh.waitForSelector('.context-menu .menu-item');
    await t.shot(zh, 'menu-zh');
    await zh.keyboard.press('Escape');
    t.ok(zr.w > 0, 'there is a pane');
    await run(zh, 'app.theme');
    await run(zh, 'drawing.removeAll');
    await zh.waitForTimeout(1500);
    await zh.context().close();
  });

  await t.step('on a phone: tap for the value, long press for every entry', async () => {
    await fresh(page);
    await page.waitForTimeout(1500);
    const phone = await t.open({ viewport: PHONE, touch: true });
    // Room for what is to come, as a person would scroll
    await phone.evaluate(() => {
      const c = window.__chartwick.chart();
      c.lwc.timeScale().setVisibleLogicalRange({ from: c.data.length - 32, to: c.data.length + 30 });
    });
    // Drawn by finger: the tool from its command, one tap
    for (const tool of ['option', 'expectedmove']) {
      await still(phone);
      const pr = await plot(phone);
      const make = async () => {
        await closeAll(phone);
        await run(phone, 'drawing.removeAll');
        await phone.evaluate(() => navigator.clipboard.writeText('-'));
        await pick(phone, tool);
        await phone.touchscreen.tap(...at(pr, 0.4, 0.5));
        await phone.waitForFunction(() => window.__chartwick.chart().plugin('drawings').list().length === 1);
        await phone.evaluate(() => window.__chartwick.chart().plugin('drawings').select([]));
        return (await drawings(phone))[0].id;
      };
      const id = await make();
      await still(phone);
      await t.shot(phone, `phone-${tool}`);
      const s = await shown(phone, id);
      const inside = tool === 'option' ? [s.box[0] + (s.box[2] - s.box[0]) * 0.5, s.box[1] + (s.box[3] - s.box[1]) * 0.4] : at(pr, 0.6, 0.5);
      await phone.touchscreen.tap(...inside);
      await until(phone, () => {
        const m = window.__chartwick.chart().plugin('drawings');
        return m.overlay('main', m.context('main')).shapes.some((x) => x.k === 'text');
      });
      await t.shot(phone, `phone-${tool}-tap`);
      let now = id;
      const open = async () => {
        await still(phone);
        const [x, y] = await spot(phone, now);
        await longPress(phone, { x, y });
      };
      const list = (await readMenu(phone, open)).filter((x) => !x.disabled);
      await open();
      await t.shot(phone, `phone-${tool}-menu`);
      await closeAll(phone);
      const own = list.filter((x) => x.id === 'drawing.action');
      t.ok(own.length > 5, `its own entries are there: ${own.map((x) => x.label)}`);
      for (const x of own) {
        now = await make();
        const before = await fingerprint(phone);
        await clickItem(phone, open, x);
        if (x.checked === 'true') continue;
        const end = Date.now() + 5000;
        let after = before;
        const plain = (v) => JSON.stringify(JSON.parse(v).list);
        while (plain(after) === plain(before) && Date.now() < end) after = await fingerprint(phone);
        t.ok(plain(after) !== plain(before), `"${x.label}" does something on the phone`);
      }
      now = await make();
      await phone.evaluate((i) => window.__chartwick.commands.run('drawing.settings', { ids: [i] }), now);
      await phone.waitForSelector('.drawing-settings');
      await t.shot(phone, `phone-${tool}-settings`);
      t.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= 390), 'nothing is wider than the phone');
      await closeAll(phone);
    }
    await run(phone, 'drawing.removeAll');
  });
}

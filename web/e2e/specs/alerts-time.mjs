/** Alerts by time (the time axis, a vertical line) and one alert on the three prices of a position, judged by the server. */
import { DESKTOP, PHONE, ready, until as settled } from '../lib.mjs';
import { spot } from './drawing-menu.mjs';
import { run, still } from './drawing.mjs';

// Wednesday, 10:30 in New York.
const NOW = Date.UTC(2026, 11, 16, 15, 30) / 1000;
const HOUR = 3600;
export const serverArgs = ['-tick', '0', '-now', String(NOW)];

export default async function alertsByTime(t) {
  const send = (page, method, path, body) =>
    page.evaluate(([m, p, b]) => fetch(p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }).then((r) => r.json()), [method, path, body]);
  const fixture = (path, body) => fetch(`${t.server.url}/__fixture/${path}`, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json());
  const list = (page) => send(page, 'GET', '/api/alerts').then((r) => r.alerts);
  const until = async (page, what, fn) => {
    for (let i = 0; i < 100; i++) {
      const got = await fn();
      if (got) return got;
      await page.waitForTimeout(100);
    }
    throw new Error(`${what}: ${JSON.stringify(await list(page))}`);
  };
  /** The page's clock goes with the server's. */
  const setClock = async (page, sec) => page.clock.setFixedTime(new Date(sec * 1000));
  const forward = async (page, seconds) => {
    const { now } = await fixture('clock', { advance: seconds });
    await setClock(page, now);
    return now;
  };
  const start = async (page, tf = '1h') => {
    await setClock(page, (await fixture('clock', { advance: 0 })).now);
    await page.evaluate((x) => {
      window.__chartwick.workspace.setSymbol('US:TEST');
      window.__chartwick.workspace.setInterval(x);
    }, tf);
    await page.waitForFunction((x) => window.__chartwick.chart().tf === x && window.__chartwick.chart().symbol === 'US:TEST' && window.__chartwick.chart().data.length > 50, tf);
    await ready(page);
    // Room for what is to come.
    await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const n = c.data.length;
      c.lwc.timeScale().setVisibleLogicalRange({ from: n - 40, to: n + 25 });
    });
    await still(page);
  };
  /** A place on the time axis, or in the main pane. */
  const place = (page, time, part) =>
    page.evaluate(([sec, y]) => {
      const c = window.__chartwick.chart();
      const root = c.root.getBoundingClientRect();
      const r = c.panes.rect('main');
      const last = c.panes.rects().sort((a, b) => b.top - a.top)[0];
      return [root.left + r.left + c.time.timeToX(sec), y === null ? root.top + last.top + last.height + 12 : root.top + r.top + r.height * y];
    }, [time, part ?? null]);
  const lastBar = (page) => page.evaluate(() => window.__chartwick.chart().data.last.time);
  const field = (page, name) => page.locator(`.alert-dialog [data-f="${name}"]`);
  const item = (page, id) => page.locator(`.menu [data-item="${id}"]`);
  const labels = (page) => page.locator('.menu .menu-label').allTextContents();
  const gone = (page) => page.waitForSelector('.alert-dialog', { state: 'detached' });
  const save = async (page) => {
    const before = new Set((await list(page)).map((a) => a.id));
    await page.click('.alert-dialog button[type="submit"]');
    await gone(page);
    return (await list(page)).find((a) => !before.has(a.id));
  };
  const clear = (page) => send(page, 'POST', '/api/alerts/bulk', { action: 'delete', filter: {} });
  const marks = (page) => page.evaluate(() => window.__chartwick.chart().plugin('alert-times').marks.map((m) => ({ id: m.alert.id, at: m.at, on: m.alert.enabled })));
  const add = (page, tool, points) =>
    page.evaluate(([name, pts]) => {
      const m = window.__chartwick.chart().plugin('drawings');
      m.add([{ id: `e2e-${name}`, tool: name, pane: 'main', points: pts, style: {}, z: 0, createdAt: Date.now() }]);
      return `e2e-${name}`;
    }, [tool, points]);

  const page = await t.open({ viewport: DESKTOP });
  await clear(page);
  await start(page);
  // While the market is open: afterwards no prices come.
  await t.step('a position: one alert on entry, target and stop', async () => {
    await start(page);
    const { time, close } = await page.evaluate(() => window.__chartwick.chart().data.last);
    const round = (v) => Math.round(v * 100) / 100;
    const [entry, target, stop] = [round(close * 1.01), round(close * 1.03), round(close * 0.98)];
    const id = await add(page, 'long', [{ t: time - 12 * HOUR, p: entry }, { t: time + 8 * HOUR, p: target }, { t: time + 8 * HOUR, p: stop }]);
    await still(page);
    await page.mouse.click(...(await spot(page, id)), { button: 'right' });
    await item(page, 'alert.create').first().waitFor();
    t.ok((await labels(page)).includes('Add alert on entry, target and stop…') && (await labels(page)).includes('Add alert at'), (await labels(page)).join(' | '));
    await t.shot(page, 'position-menu');
    await page.locator('.menu .menu-item', { hasText: 'Add alert on entry, target and stop…' }).click();
    await page.waitForSelector('.alert-dialog');
    t.equal([await field(page, 'c0.op').count(), await field(page, 'add').count(), await page.locator('.alert-dialog [data-hint="plan"]').count()], [0, 0, 1], 'one condition, and what it means');
    await t.shot(page, 'position-dialog');
    const a = await save(page);
    t.equal([a.type, a.conditions[0].right.drawing.shape, a.conditions[0].right.drawing.points.map((p) => p.p)], ['drawing', 'plan', [entry, target, stop]], JSON.stringify(a));

    const price = (p) => fixture('price', { symbol: 'US:TEST', price: round(p) });
    const count = (n) => until(page, `fired ${n}`, async () => (await list(page))[0].triggerCount === n);
    await price(close * 1.001);
    await price(entry * 1.002);
    await count(1);
    t.equal((await list(page))[0].status, 'active', 'the entry is not the end');
    // The stop is moved up behind the entry: the entry is not told of again.
    await page.evaluate(([i, p]) => {
      const m = window.__chartwick.chart().plugin('drawings');
      m.update([i], 'e2e', (d) => ({ ...d, points: d.points.map((q, k) => (k === 2 ? { ...q, p } : q)) }));
    }, [id, round(close * 1.005)]);
    await until(page, 'followed', async () => (await list(page))[0].conditions[0].right.drawing.points[2].p === round(close * 1.005));
    await price(entry * 0.998);
    await price(entry * 1.002);
    await page.waitForTimeout(1200);
    t.equal((await list(page))[0].triggerCount, 1, 'each price once');
    await price(target * 1.001);
    await count(2);
    t.equal((await list(page))[0].status, 'triggered', 'the target after the entry is');
    const { entries } = await send(page, 'GET', '/api/alerts/log?limit=2');
    t.equal(entries.map((e) => e.parts), [['target'], ['entry']], JSON.stringify(entries));
    await run(page, 'panel.alerts');
    await page.locator('.alert-tabs [data-tab="log"]').click();
    await page.locator(`[data-note="${entries[0].id}"]`).waitFor();
    await t.shot(page, 'position-log');
    await page.locator('.alert-tabs [data-tab="list"]').click();
    await run(page, 'panel.alerts');
    await run(page, 'drawing.remove', { ids: [id] });
    await clear(page);
  });

  await start(page);
  const bar = await lastBar(page);
  let first;

  await t.step('the time axis: a time to come has an alert, a past one has none', async () => {
    await page.mouse.click(...(await place(page, bar - 10 * HOUR)), { button: 'right' });
    await item(page, 'chart.goTo').waitFor();
    t.equal(await item(page, 'alert.create').count(), 0, 'the past cannot come');
    await page.keyboard.press('Escape');

    await page.mouse.click(...(await place(page, bar + 4 * HOUR)), { button: 'right' });
    await item(page, 'alert.create').waitFor();
    await t.shot(page, 'axis-menu');
    await item(page, 'alert.create').click();
    await page.waitForSelector('.alert-dialog');
    t.equal(await field(page, 'c0.left').inputValue(), 'time', 'what it watches');
    t.equal([await field(page, 'expires').count(), await field(page, 'trigger').count(), await field(page, 'add').count(), await field(page, 'tf').count()], [0, 0, 0, 0], 'nothing that a time does not have');
    await t.shot(page, 'dialog');
    first = await save(page);
    t.equal([first.type, first.trigger, first.status, first.conditions[0].op, first.conditions[0].right], ['time', 'once', 'active', 'reaches', { type: 'time', at: bar + 4 * HOUR }], JSON.stringify(first));
    await page.waitForFunction(() => window.__chartwick.chart().plugin('alert-times').marks.length === 1);
    await page.mouse.move(...(await place(page, bar - 5 * HOUR, 0.3)));
    await t.shot(page, 'mark');
  });

  await t.step('the time is entered in the zone of the chart; one in the past is refused', async () => {
    await run(page, 'chart.zone', { zone: 'America/New_York' });
    await run(page, 'alert.create', {});
    await page.waitForSelector('.alert-dialog');
    await field(page, 'c0.left').selectOption('time');
    await field(page, 'c0.right.at').fill('2026-12-16T09:00');
    t.ok((await field(page, 'c0.right.note').textContent()).startsWith('New York'), 'the zone is named');
    await page.click('.alert-dialog button[type="submit"]');
    await page.waitForSelector('.alert-dialog .form-error:not([hidden])');
    t.equal(await page.textContent('.alert-dialog .form-error'), 'This time is in the past.', 'why not');
    await field(page, 'c0.right.at').fill('2026-12-16T11:45');
    await field(page, 'name').fill('Lunch');
    await t.shot(page, 'dialog-zone');
    const a = await save(page);
    t.equal(a.conditions[0].right.at, Date.UTC(2026, 11, 16, 16, 45) / 1000, 'the same moment in UTC');
    await run(page, 'alert.edit', { ids: [a.id] });
    await page.waitForSelector('.alert-dialog');
    t.equal(await field(page, 'c0.right.at').inputValue(), '2026-12-16T11:45', 'it is shown as it was entered');
    // To a price and back.
    await field(page, 'c0.left').selectOption('price');
    t.equal([await field(page, 'c0.right.value').count(), await field(page, 'trigger').count()], [1, 1], 'a price has a value and a trigger');
    await field(page, 'c0.left').selectOption('time');
    await field(page, 'c0.right.at').waitFor();
    await page.keyboard.press('Escape');
    await gone(page);
    await send(page, 'DELETE', `/api/alerts/${a.id}`);
    await run(page, 'chart.zone', { zone: 'local' });
    await until(page, 'one is left', async () => (await marks(page)).length === 1);
  });

  await t.step('its line: right click, pause and resume, drag, undo', async () => {
    const at = () => marks(page).then((l) => l[0]?.at);
    const spotOf = async () => place(page, await at(), 0.3);
    const menu = async (id) => {
      await page.mouse.click(...(await spotOf()), { button: 'right' });
      await item(page, id).waitFor();
      await item(page, id).click();
    };
    await menu('alert.toggle');
    await until(page, 'paused', async () => (await list(page))[0].status === 'paused' && (await marks(page))[0]?.on === false);
    await menu('alert.toggle');
    await until(page, 'on again', async () => (await list(page))[0].status === 'active' && (await marks(page))[0]?.on);
    await menu('alert.edit');
    await page.waitForSelector('.alert-dialog');
    await page.keyboard.press('Escape');
    await gone(page);
    const from = await spotOf();
    // The last bar of the day's trading: what is after it has no place on the chart until the next day begins.
    const next = bar + 5 * HOUR;
    const to = await place(page, next, 0.3);
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(to[0], to[1], { steps: 8 });
    await page.mouse.up();
    await until(page, 'moved', async () => (await list(page))[0].conditions[0].right.at === next);
    await run(page, 'edit.undo');
    await until(page, 'back', async () => (await list(page))[0].conditions[0].right.at === bar + 4 * HOUR);
    // Not into the past.
    await until(page, 'drawn', async () => (await at()) === bar + 4 * HOUR);
    const early = await place(page, bar - 5 * HOUR, 0.3);
    await page.mouse.move(...(await spotOf()));
    await page.mouse.down();
    await page.mouse.move(early[0], early[1], { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(400);
    t.ok((await list(page))[0].conditions[0].right.at > NOW, 'it stays in what is to come');
    await send(page, 'PATCH', `/api/alerts/${first.id}`, { conditions: first.conditions });
    await until(page, 'as it was', async () => (await at()) === bar + 4 * HOUR);
  });

  await t.step('it fires when the time comes, without a price', async () => {
    const due = bar + 4 * HOUR;
    await forward(page, due - NOW - 60);
    await page.waitForTimeout(1500);
    t.equal((await list(page))[0].status, 'active', 'a minute early');
    await forward(page, 61);
    await page.locator('.toast', { hasText: 'TEST reached' }).waitFor();
    await t.shot(page, 'fired');
    const [a] = await list(page);
    t.equal([a.status, a.triggerCount], ['triggered', 1], JSON.stringify(a));
    const { entries } = await send(page, 'GET', '/api/alerts/log?limit=1');
    t.equal([entries[0].type, entries[0].dueAt, entries[0].firedAt - due < 5], ['time', due, true], JSON.stringify(entries[0]));
    await setClock(page, due + 10); // its label is lit for eight seconds
    await until(page, 'the line is gone', async () => (await marks(page)).length === 0);
    await run(page, 'panel.alerts');
    const row = page.locator(`[data-alert="${a.id}"]`);
    await row.waitFor();
    t.equal(await row.locator('[data-command="alert.toggle"]').count(), 0, 'nothing to restart: its time is over');
    await row.click({ button: 'right' });
    await item(page, 'alert.edit').waitFor();
    t.ok(!(await labels(page)).some((l) => /Restart|Resume$/.test(l)), 'nor in its menu');
    await t.shot(page, 'list');
    await page.keyboard.press('Escape');
    await clear(page);
  });

  await t.step('a vertical line: from its menu, followed when it is moved, fires where it is now', async () => {
    await start(page);
    const now = await lastBar(page);
    // The last bar of a day: the second and the fifth of the next one
    const [there, later] = [now + 19 * HOUR, now + 22 * HOUR];
    const before = await page.evaluate(() => window.__chartwick.chart().data.bars.at(-6).time);
    const past = await add(page, 'vline', [{ t: before, p: 100 }]);
    await still(page);
    await page.mouse.click(...(await place(page, before, 0.3)), { button: 'right' });
    await item(page, 'drawing.remove').waitFor();
    t.equal(await item(page, 'alert.create').count(), 0, 'a line in the past has none');
    await page.keyboard.press('Escape');
    await run(page, 'drawing.remove', { ids: [past] });

    const id = await add(page, 'vline', [{ t: there, p: 100 }]);
    await still(page);
    await page.mouse.click(...(await place(page, there, 0.3)), { button: 'right' });
    await item(page, 'alert.create').click();
    await page.waitForSelector('.alert-dialog');
    await t.shot(page, 'vline-dialog');
    const a = await save(page);
    const d = a.conditions[0].right.drawing;
    t.equal([a.type, d.shape, d.id, Boolean(d.docId), d.points[0].t], ['time', 'time', id, true, there], JSON.stringify(a));
    const [from, to] = [await place(page, there, 0.3), await place(page, later, 0.3)];
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(to[0], to[1], { steps: 8 });
    await page.mouse.up();
    const moved = await page.evaluate((i) => window.__chartwick.chart().plugin('drawings').get(i).points[0].t, id);
    t.ok(moved === later, `moved to ${moved}`);
    await until(page, 'the alert follows', async () => (await list(page))[0].conditions[0].right.drawing.points[0].t === moved);
    const clock = (await fixture('clock', { advance: 0 })).now;
    await forward(page, there + 60 - clock);
    await page.waitForTimeout(1500);
    t.equal((await list(page))[0].status, 'active', 'not where the line was');
    await forward(page, 3 * HOUR);
    await until(page, 'fires', async () => (await list(page))[0].status === 'triggered');
    await run(page, 'drawing.remove', { ids: [id] });
    await clear(page);
  });

  await t.step('long press on the time axis of a phone; light, in Chinese', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await start(phone, '1D');
    const last = await lastBar(phone);
    const [x, y] = await place(phone, last + 5 * 86400);
    const client = await phone.context().newCDPSession(phone);
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await phone.waitForTimeout(700);
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await item(phone, 'alert.create').waitFor();
    await t.shot(phone, 'phone-menu');
    await item(phone, 'alert.create').tap();
    await phone.waitForSelector('.alert-dialog');
    await t.shot(phone, 'phone-dialog');
    t.ok(await phone.evaluate(() => document.querySelector('.alert-dialog').scrollWidth <= innerWidth), 'it fits');
    const a = await save(phone);
    t.ok(a.conditions[0].right.at > NOW, JSON.stringify(a));
    await settled(phone, () => window.__chartwick.chart().plugin('alert-times').marks.length === 1);
    await phone.waitForTimeout(300);
    await t.shot(phone, 'phone-mark');
  });
}

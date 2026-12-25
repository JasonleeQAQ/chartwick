/** Comfort of alerts: quiet times and their exceptions, presets, the notice after one is made, bells on drawings; from Singapore. */
import { DESKTOP, PHONE, ready, until } from '../lib.mjs';
import { closeMenus, longPress, rightClick } from '../menus.mjs';
import { run, still } from './drawing.mjs';

export const serverArgs = ['-tick', '0'];

export default async function alertsQuiet(t) {
  const post = (path, body) => fetch(t.server.url + path, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json().catch(() => ({})));
  const tick = (symbol, price) => post('/__fixture/price', { symbol, price });
  /** The hours of New York are those of the night here. */
  const inSingapore = async (page) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Singapore' });
    await page.reload();
    await ready(page);
  };
  const tools = (page) => {
    const send = (method, path, body) =>
      page.evaluate(([m, p, b]) => fetch(p, { method: m, headers: { 'content-type': 'application/json' }, body: b && JSON.stringify(b) }).then((r) => (r.status === 204 ? null : r.json())), [method, path, body]);
    return {
      send,
      list: () => send('GET', '/api/alerts').then((r) => r.alerts),
      log: () => send('GET', '/api/alerts/log').then((r) => r.entries),
      quiet: () => send('GET', '/api/alerts/quiet'),
      item: (id) => page.locator(`:is(.menu, .menu-sheet) [data-item="${id}"]`),
      f: (name) => page.locator(`.dialog [data-f="${name}"]`),
      wait: (fn, arg) => until(page, fn, arg),
      middle: async (sel) => {
        // null when the editor is drawn anew just then, as it is after a preset was saved
        let b = null;
        for (let i = 0; !b && i < 20; i++) b = await page.locator(sel).first().boundingBox();
        return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
      },
      /** Waits for what the server has, not the page */
      settled: async (what, fn) => {
        for (let i = 0; i < 100; i++) {
          const got = await fn();
          if (got) return got;
          await page.waitForTimeout(100);
        }
        throw new Error(`${what}: still not so`);
      },
      said: (text) => page.waitForFunction((s) => document.querySelector('.alert-quiet:not([hidden]) .alert-quiet-text')?.textContent === s, text),
    };
  };

  const page = await t.open({ viewport: DESKTOP });
  await inSingapore(page);
  const { send, list, log, quiet, item, f, middle, settled, said } = tools(page);
  // A coin: it trades while New York is closed.
  const symbol = 'BITSTAMP:BTCUSD';
  await page.evaluate((s) => window.__chartwick.workspace.setSymbol(s), symbol);
  await page.waitForFunction((s) => window.__chartwick.chart().symbol === s && window.__chartwick.chart().data.last?.close > 20_000, symbol);
  const close = await page.evaluate(() => window.__chartwick.chart().data.last.close);
  const make = (level, more = {}) =>
    send('POST', '/api/alerts', { symbol, name: 'x', conditions: [{ left: { type: 'price' }, op: 'crossing', right: { type: 'value', value: level } }], trigger: 'once', enabled: true, notify: { popup: true, sound: { id: 'ping' } }, ...more });
  /** From below an alert's level to above it: a crossing needs a price before it. */
  const cross = async (level) => {
    await tick(symbol, level * 0.995);
    await page.waitForTimeout(600);
    await tick(symbol, level * 1.001);
  };
  /** The market's clock stands still here: what fires next is after what has been read. */
  const later = () => post('/__fixture/clock', { advance: 5 });
  const clear = () => send('POST', '/api/alerts/bulk', { action: 'delete', filter: {} });
  const closeToasts = () => page.evaluate(() => document.querySelectorAll('.toast button.icon-btn').forEach((b) => b.click()));
  await clear();
  await run(page, 'panel.alerts');
  await page.waitForSelector('.alert-bell');

  await t.step('the bell: quiet times on, and when it becomes quiet the panel says until when', async () => {
    t.equal(await page.locator('.alert-quiet:not([data-f="silent"])').isVisible(), false, 'nothing is said while there are none');
    await page.click('.alert-bell');
    t.equal(await item('alert.quiet.until').count(), 0, 'no exception without quiet times');
    await item('alert.quiet.use').click();
    // Wednesday 10:30 in New York, 23:30 here: loud until 16:00 there.
    await page.waitForFunction(() => document.querySelector('.alert-bell').dataset.tip === 'Quiet from Thu 05:00');
    t.equal(await page.locator('.alert-quiet:not([data-f="silent"])').isVisible(), false, 'nor while it is loud anyway');
    await post('/__fixture/clock', { advance: 6 * 3600 });
    await said('Quiet until 22:30');
    t.equal(await page.locator('.alert-bell.quiet').count(), 1, 'the bell too');
    await t.shot(page, 'quiet');
  });

  await t.step('at a quiet time an alert is only logged, one that is always loud is not', async () => {
    const a = await make(close * 1.01);
    await cross(close * 1.01);
    const [e] = await settled('logged', async () => ((await log()).length === 1 ? log() : null));
    t.equal([e.alertId, e.quiet, e.notify.popup, e.notify.sound ?? null], [a.id, true, false, null], JSON.stringify(e));
    t.equal((await list())[0].notify.popup, true, 'the alert itself still wants its popup');
    await page.click('.alert-tabs [data-tab="log"], .alert-tabs button:nth-child(2)');
    await page.waitForSelector('.alert-card[data-log] [data-quiet]');
    t.equal(await page.locator('.toast.alert').count(), 0, 'no popup');
    await t.shot(page, 'log');
    await page.click('.alert-tabs [data-tab="list"], .alert-tabs button:nth-child(1)');
    const b = await make(close * 1.03, { name: 'loud one' });
    await page.waitForSelector(`[data-alert="${b.id}"]`);
    await rightClick(page, await middle(`[data-alert="${b.id}"]`));
    await item('alert.loud').click();
    await page.waitForSelector(`[data-loud="${b.id}"]`);
    await cross(close * 1.03);
    await page.waitForSelector('.toast.alert');
    await closeToasts();
    await clear();
  });

  await t.step('fired in the quiet: once more after it when that is asked for, and one summary', async () => {
    await run(page, 'alert.create', { symbol, price: Math.round(close * 1.06) });
    await page.waitForSelector('.alert-dialog');
    t.ok((await page.locator('[data-hint="again"]').innerText()).startsWith('It fires once and is over'), 'what happens without it');
    await f('again').check();
    t.ok((await page.locator('[data-hint="again"]').innerText()).startsWith('In a quiet time it is logged once and stays on'), 'and with it');
    await t.shot(page, 'again');
    await page.click('.alert-dialog button[type="submit"]');
    await page.waitForSelector('.alert-dialog', { state: 'detached' });
    await closeToasts();
    const [a] = await list();
    t.equal([a.notify.again, a.trigger], [true, 'once'], JSON.stringify(a));
    const once = await make(close * 1.061, { name: 'plain' });
    const before = (await log()).length;
    await later();
    await cross(close * 1.065);
    await settled('both logged', async () => (await log()).length === before + 2);
    const state = async (id) => (await list()).find((x) => x.id === id);
    t.equal([(await state(a.id)).status, (await state(a.id)).hint?.code, (await state(once.id)).status], ['active', 'again', 'triggered'], 'only the one that was asked to stays on');
    t.equal(await page.locator('.toast').count(), 0, 'nothing is said while it is quiet');
    await t.shot(page, 'again-waits');

    const summary = page.locator('.toast', { hasText: 'Fired in the quiet time: 2' });
    await page.reload();
    await ready(page);
    await summary.waitFor();
    const text = await summary.locator('.toast-body').innerText();
    t.ok(/^BTCUSD.* · .* at [\d,.]+ · now [\d,.]+ \([+-]?[\d.]+%\)$/m.test(text) && text.split('\n').length === 2, text);
    await t.shot(page, 'summary');
    await summary.locator('.toast-action').click();
    await page.waitForSelector('.alert-card[data-log]');
    t.equal(await page.locator('.toast').count(), 0, 'closed');
    await page.reload();
    await ready(page);
    await page.waitForTimeout(3500);
    t.equal(await page.locator('.toast').count(), 0, 'told once');

    // The end of the quiet time is another occasion, and there the first alert tells once more.
    await page.evaluate(() => window.__chartwick.panels.open('alerts'));
    await page.click('.alert-tabs [data-tab="list"], .alert-tabs button:nth-child(1)');
    await make(close * 1.07, { name: 'later' });
    await later();
    await cross(close * 1.07);
    await settled('logged', async () => (await log()).length === before + 3);
    await page.click('.alert-quiet [data-f="quiet.until"]');
    await item('alert.quiet.until').first().click();
    await page.locator('.toast', { hasText: 'Fired in the quiet time: 1' }).waitFor();
    await closeToasts();
    await cross(close * 1.06);
    await page.waitForSelector('.toast.alert');
    await settled('and is over', async () => (await state(a.id)).status === 'triggered');
    await closeToasts();
    await run(page, 'alert.quiet.end');
    await said('Quiet until 22:30');
    await clear();
  });

  await t.step('loud until: one click, and back', async () => {
    await page.click('.alert-quiet [data-f="quiet.until"]');
    const offered = await item('alert.quiet.until').allInnerTexts();
    t.equal(offered.map((x) => x.trim()), ['Loud for 1 h (until 06:30)', 'Loud until 08:00', 'Loud for 4 h (until 09:30)', 'Loud until the quiet time ends (22:30)', 'Loud until New York closes (Fri 05:00)'], 'in the order of time');
    await t.shot(page, 'until');
    await item('alert.quiet.until').first().click();
    await said('Loud until 06:30, by your choice');
    await make(close * 1.05);
    await cross(close * 1.05);
    await page.waitForSelector('.toast.alert');
    await closeToasts();
    await rightClick(page, await middle('.alert-quiet:not([data-f="silent"]) .alert-quiet-text'));
    await item('alert.quiet.end').click();
    await said('Quiet until 22:30');
    await clear();
  });

  await t.step('the times: days, hours across midnight, zone, push and webhooks', async () => {
    await page.click('.alert-bell');
    await item('alert.quiet.settings').click();
    await page.waitForSelector('.alert-spans');
    t.equal(await page.locator('.alert-span').count(), 1, 'the hours of New York');
    t.ok((await page.locator('.alert-span-note').innerText()).includes('22:30 – 05:00'), await page.locator('.alert-span-note').innerText());
    await f('span.add').click();
    await f('s1.from').fill('20:00');
    await f('s1.to').fill('01:00');
    await f('s1.to').blur();
    await f('s1.day5').click();
    await f('s1.day0').click();
    t.equal(await page.locator('[data-span="1"] .alert-span-note').innerText(), 'ends the next day', 'across midnight');
    await t.shot(page, 'times');
    await rightClick(page, await middle('[data-span="1"] .alert-span-note'));
    await item('alert.quiet.span.copy').click();
    await page.waitForSelector('[data-span="2"]');
    await rightClick(page, await middle('[data-span="2"] .alert-span-note'));
    await item('alert.quiet.span.remove').click();
    await page.waitForSelector('[data-span="2"]', { state: 'detached' });
    await page.locator('[data-key="quiet.push"] select').selectOption('none');
    await page.locator('[data-key="quiet.holdWebhooks"] input').check();
    await page.click('.alert-settings .btn.primary');
    await said('Quiet until 20:00');
    const q = await quiet();
    t.equal(
      [q.on, q.push, q.holdWebhooks, q.loud[1]],
      [true, 'none', true, { days: [0, 1, 2, 3, 4], from: '20:00', to: '01:00', zone: 'Asia/Singapore' }],
      JSON.stringify(q),
    );
  });

  const editor = async () => {
    await run(page, 'alert.create', { symbol, price: Math.round(close) });
    await page.waitForSelector('.alert-dialog');
  };
  const named = async (name) => {
    await page.locator('.dialog input.field.text').last().fill(name);
    await page.keyboard.press('Enter');
  };
  const chosen = (name) => page.waitForFunction((n) => document.querySelector('[data-f="preset"] span')?.textContent === n, name);

  await t.step('presets: saved from the editor, the default of new alerts, renamed, deleted and back', async () => {
    await editor();
    await f('c0.op').selectOption('crossing_up');
    await f('trigger').selectOption('once_per_bar');
    await f('expires').selectOption('1w');
    await f('message').fill('breakout');
    await f('loud').check();
    await f('preset').click();
    await item('alert.preset.save').click();
    await named('Breakout');
    await chosen('Breakout');
    await f('preset').click();
    await page.locator('.alert-presets .menu-row, .menu-row').first().locator('.icon-btn').first().click();
    await f('preset').click();
    t.ok((await item('alert.preset.apply').first().innerText()).includes('Default'), 'marked as the default');
    await t.shot(page, 'presets');
    await closeMenus(page);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.alert-dialog', { state: 'detached' });
    const [saved] = (await send('GET', '/api/docs/alert_preset?full=1')).docs;
    t.equal([saved.data.conditions, JSON.stringify(saved.data).includes(String(Math.round(close)))], [[{ left: { type: 'price' }, op: 'crossing_up' }], false], 'without the price');

    await editor();
    await chosen('Breakout');
    t.equal(
      await Promise.all([f('c0.op').inputValue(), f('c0.right.value').inputValue(), f('trigger').inputValue(), f('expires').inputValue(), f('message').inputValue(), f('loud').isChecked()]),
      ['crossing_up', String(Math.round(close)), 'once_per_bar', '1w', 'breakout', true],
      'a new alert begins with it, at its own price',
    );
    await t.shot(page, 'default');
    await f('message').fill('breakout!');
    await rightClick(page, await middle('[data-f="preset"]'));
    await item('alert.preset.over').click();
    await settled('saved over', async () => (await send('GET', '/api/docs/alert_preset?full=1')).docs[0].data.message === 'breakout!');
    await rightClick(page, await middle('[data-f="preset"]'));
    await item('alert.preset.rename').click();
    await named('Up');
    await chosen('Up');
    await rightClick(page, await middle('[data-f="preset"]'));
    await item('alert.preset.delete').click();
    await page.waitForFunction(() => document.querySelector('[data-f="preset"] span')?.textContent !== 'Up');
    await page.locator('.toast .toast-action').last().click();
    await chosen('Up');
    await rightClick(page, await middle('[data-f="preset"]'));
    t.equal(await item('alert.preset.default').getAttribute('aria-checked'), 'true', 'still the default');
    await item('alert.preset.default').click();
    await closeToasts();
  });

  await t.step('a new alert: undo and edit in the notice, and a menu on it', async () => {
    await page.click('.alert-dialog button[type="submit"]');
    const notice = page.locator('.toast', { hasText: 'Alert created' });
    await notice.waitFor();
    t.equal((await list()).length, 1, 'made');
    await t.shot(page, 'made');
    await notice.locator('.toast-action').first().click();
    await settled('taken back', async () => (await list()).length === 0);
    await run(page, 'edit.redo');
    await settled('made again', async () => (await list()).length === 1);
    await run(page, 'edit.undo');
    await settled('and gone', async () => (await list()).length === 0);

    await editor();
    await page.click('.alert-dialog button[type="submit"]');
    await notice.waitFor();
    await rightClick(page, await middle('.toast-body'));
    await item('alert.pause').or(item('alert.toggle')).first().click();
    await settled('paused', async () => (await list())[0].status === 'paused');
    await notice.locator('.toast-action').nth(1).click();
    await page.waitForSelector('.alert-dialog');
    await page.keyboard.press('Escape');
    await clear();
  });

  /** Where the bell of a drawing was drawn, on the screen */
  const bell = (p) =>
    p.evaluate(() => {
      const c = window.__chartwick.chart();
      const [b] = c.plugin('drawing-bells').bells;
      const r = c.panes.rect('main');
      const root = c.root.getBoundingClientRect();
      return b && { x: root.left + r.left + b.box.x + b.box.w / 2, y: root.top + r.top + b.box.y + b.box.h / 2, n: b.alerts.length };
    });
  const drawLine = (p) =>
    p.evaluate(() => {
      const c = window.__chartwick.chart();
      const { last } = c.data;
      const at = (back, part) => ({ t: last.time - back * 86400, p: last.close * part });
      c.plugin('drawings').add([{ id: 'line', tool: 'trendline', pane: 'main', points: [at(60, 0.98), at(10, 1.02)], style: {}, z: 0, createdAt: Date.now() }]);
    });

  await t.step('a line that is over: extend right in the editor, then its bell', async () => {
    await run(page, 'chart.interval', { tf: '1D' });
    await page.waitForFunction(() => window.__chartwick.chart().tf === '1D' && window.__chartwick.chart().data.length > 100);
    await still(page);
    await drawLine(page);
    await still(page);
    await run(page, 'alert.create', { drawingId: 'line' });
    await page.waitForSelector('.alert-dialog [data-hint="ended"]');
    await t.shot(page, 'ended');
    await f('extend').click();
    await page.waitForSelector('.alert-dialog [data-hint="ended"]', { state: 'detached' });
    t.equal(await page.evaluate(() => window.__chartwick.chart().plugin('drawings').get('line').style.extendR), true, 'the line on the chart too');
    await page.click('.alert-dialog button[type="submit"]');
    await page.waitForSelector('.alert-dialog', { state: 'detached' });
    const [a] = await list();
    t.equal([a.conditions[0].right.drawing.id, a.conditions[0].right.drawing.extendRight], ['line', true], JSON.stringify(a));
    await closeToasts();
    const at = await settled('the bell', () => bell(page));
    await t.shot(page, 'bell');
    await rightClick(page, at);
    t.ok((await item('alert.edit').count()) === 1, 'the menu of the alert, not that of the drawing');
    await closeMenus(page);
    await page.mouse.click(at.x, at.y);
    await page.waitForSelector('.alert-dialog');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.alert-dialog', { state: 'detached' });
    await clear();
    await settled('no bell without an alert', async () => !(await bell(page)));
    // Another line is drawn as before: only this one was extended.
    t.equal(await page.evaluate(() => window.__chartwick.chart().plugin('drawings').blank('trendline', 'main').style.extendR ?? false), false, 'the tool keeps its style');
  });

  for (const look of [{ theme: 'dark', lang: 'zh-CN' }, { theme: 'light', lang: 'en-US' }]) {
    await t.step(`on a phone, ${look.theme}, ${look.lang}: long presses and sheets`, async () => {
      const p = await t.open({ viewport: PHONE, touch: true, ...look });
      await inSingapore(p);
      const x = tools(p);
      const zh = look.lang === 'zh-CN';
      const wide = async (what) => t.ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${what} is wider than the screen`);
      await x.send('POST', '/api/alerts', { symbol, name: '', conditions: [{ left: { type: 'price' }, op: 'crossing', right: { type: 'value', value: Math.round(close * 1.08) } }], trigger: 'once', enabled: true, notify: { popup: true } });
      await later();
      await cross(close * 1.08);
      await x.settled('fired in the quiet', async () => (await x.list())[0].status === 'triggered');
      await p.reload();
      await ready(p);
      const summary = p.locator('.toast', { hasText: zh ? '安静时段内触发：1 次' : 'Fired in the quiet time: 1' });
      await summary.waitFor();
      await wide('the summary');
      await t.shot(p, `phone-${look.theme}-summary`);
      await summary.locator('.toast-head .icon-btn').tap();
      await clear();
      await run(p, 'panel.alerts');
      await x.said(zh ? '安静至 20:00' : 'Quiet until 20:00');
      await t.shot(p, `phone-${look.theme}-quiet`);
      await longPress(p, await x.middle('.alert-quiet:not([data-f="silent"]) .alert-quiet-text'));
      await t.shot(p, `phone-${look.theme}-until`);
      await x.item('alert.quiet.settings').tap();
      await p.waitForSelector('.alert-spans');
      await wide('the settings');
      await t.shot(p, `phone-${look.theme}-times`);
      await longPress(p, await x.middle('[data-span="1"] .alert-span-note'));
      t.equal(await x.item('alert.quiet.span.remove').count(), 1, 'the menu of a time');
      await closeMenus(p);
      await p.locator('.alert-settings .dialog-foot .btn:not(.primary)').last().tap();
      await p.waitForSelector('.alert-settings', { state: 'detached' });
      await run(p, 'alert.create', { symbol, price: Math.round(close) });
      await p.waitForSelector('.alert-dialog');
      await x.f('preset').tap();
      await x.item('alert.preset.apply').waitFor();
      await t.shot(p, `phone-${look.theme}-presets`);
      await x.item('alert.preset.apply').tap();
      await p.waitForFunction(() => document.querySelector('[data-f="preset"] span')?.textContent === 'Up');
      await longPress(p, await x.middle('[data-f="preset"]'));
      t.equal(await x.item('alert.preset.delete').count(), 1, 'the menu of a preset');
      await closeMenus(p);
      await wide('the editor');
      await x.f('loud').uncheck();
      await x.f('trigger').selectOption('once');
      await x.f('again').scrollIntoViewIfNeeded();
      await x.f('again').check();
      await wide('the editor with the choice for quiet times');
      await t.shot(p, `phone-${look.theme}-again`);
      await x.f('c0.left').selectOption(await x.f('c0.left').locator('option').evaluateAll((l) => l.find((o) => /^(Volume|成交量)$/.test(o.textContent.trim()))?.value));
      await x.f('c0.op').selectOption('crossing');
      await x.f('c0.right.value').fill('1000');
      await p.waitForSelector('[data-hint="volume"]');
      await x.f('c0.greater').scrollIntoViewIfNeeded();
      await wide('the hint on the volume');
      await t.shot(p, `phone-${look.theme}-volume`);
      await x.f('c0.greater').tap();
      t.equal(await x.f('c0.op').inputValue(), 'greater', 'changed with one tap');
      await x.f('c0.left').selectOption('price');
      await x.f('c0.right.value').fill(String(Math.round(close)));
      await t.shot(p, `phone-${look.theme}-editor`);
      await p.locator('.alert-dialog button[type="submit"]').tap();
      await p.waitForSelector('.toast-actions');
      await wide('the notice');
      await t.shot(p, `phone-${look.theme}-made`);
      await p.locator('.toast-actions .toast-action').first().tap();
      await x.settled('taken back', async () => (await x.list()).length === 0);
      await p.context().close();
    });
  }
}

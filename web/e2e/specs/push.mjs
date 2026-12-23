import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { run, start } from '../chart.mjs';
import { DESKTOP, PHONE, ready, signIn, startServer, until } from '../lib.mjs';
import { longPress, menuOpen, readMenu } from '../menus.mjs';
import { fakeNotifications, fakeSubscription, fakeWorkerNotifications, makeReceiver, readToken } from '../push-lib.mjs';

const GOOGLE = 'https://fcm.googleapis.com/fcm/send/';

/**
 * Alerts without an open page. The addresses are those of real push services, but the server under
 * test reaches only itself, and the browser is kept from asking for one. What arrives is decrypted
 * here and handed to the service worker through the debugger, as the browser would.
 */
export default async function (t) {
  const server = await startServer(['-tick', '0']);
  const post = async (path, body) => (await fetch(server.url + path, { method: 'POST', body: JSON.stringify(body) })).json();
  const price = (symbol, p) => post('/__fixture/price', { symbol, price: p });
  const messages = async () => (await (await fetch(`${server.url}/__fixture/push`)).json()).messages.map((m) => ({ ...m, body: Buffer.from(m.body, 'base64') }));
  let read = 0;
  /** The next message, once it is there. */
  const next = async () => {
    for (let i = 0; i < 100; i++) {
      const all = await messages();
      if (all.length > read) return all[read++];
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('no message came');
  };
  const quiet = async (what) => {
    await new Promise((r) => setTimeout(r, 600));
    t.equal((await messages()).length, read, what);
  };

  /** A signed-in browser whose push service gives it the address of `receiver`. */
  const open = async (receiver, o = {}) => {
    const context = await t.browser.newContext({ viewport: DESKTOP, locale: 'en-US', serviceWorkers: 'allow', ...o });
    t.pages.push(context);
    await context.addCookies(await signIn(server));
    await context.addInitScript(fakeNotifications);
    if (receiver) await context.addInitScript(fakeSubscription, { endpoint: receiver.endpoint, keys: receiver.keys });
    return { context, page: await load(context) };
  };
  const load = async (context, hash = '') => {
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on('pageerror', (e) => t.problems.push(`exception: ${e.stack ?? e}`));
    await page.goto(server.url + hash);
    await ready(page);
    return page;
  };
  const get = (page, path) => page.evaluate(async (p) => (await fetch(p)).json(), path);
  const devices = async (page) => (await get(page, '/api/push')).devices;
  const settings = async (page) => {
    await run(page, 'alert.settings');
    await page.waitForSelector('.push');
    await page.locator('.push').scrollIntoViewIfNeeded();
  };
  const rows = (page, n) => page.waitForFunction((want) => document.querySelectorAll('.push-row').length === want, n);
  const closeDialog = (page) => page.click('.settings-dialog .btn:has-text("Cancel"), .settings-dialog .btn:has-text("取消")');
  const crossing = (symbol, level, more = {}) => ({ symbol, tf: '1h', trigger: 'once', conditions: [{ left: { type: 'price' }, op: 'crossing', right: { type: 'value', value: level } }], notify: { popup: true, push: true }, ...more });
  const create = (page, alert) => page.evaluate(async (a) => (await fetch('/api/alerts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(a) })).json(), alert);

  const desk = makeReceiver(`${GOOGLE}desk`);
  const pocket = makeReceiver('https://web.push.apple.com/pocket');
  const { context, page } = await open(desk);
  let key = '';

  try {
    await t.step('off until it is turned on; what is there says no address', async () => {
      t.equal(await devices(page), [], 'devices at first');
      for (const level of [1, 2, 3]) await create(page, crossing('US:SPY', level, { notify: { popup: true } }));
      await settings(page);
      await page.waitForSelector('.push-turn .btn:has-text("Turn on for this device")');
      await page.waitForSelector('.push-list:has-text("No device gets them yet")');
      t.ok(await page.locator('.push-marks').isHidden(), 'nothing to mark for nobody');
      await t.shot(page, 'off');
      await page.evaluate(() => { window.noPushService = true; });
      await page.click('.push-turn .btn');
      await page.waitForSelector('.push-note.alert-bad:has-text("push service error")');
      t.equal(await devices(page), [], 'without an address');
      await page.evaluate(() => { window.noPushService = false; });
      await page.click('.push-turn .btn');
      await rows(page, 1);
      await page.waitForSelector('.push-turn .btn:has-text("Turn off for this device")');
      const answer = await get(page, '/api/push');
      key = answer.key;
      t.ok(!JSON.stringify(answer).includes('fcm') && answer.devices[0].service === 'Google' && answer.devices[0].current, JSON.stringify(answer));
      await t.shot(page, 'on');
    });

    await t.step('a test, by the button and from the menu; only this browser can read it', async () => {
      await page.click('.push-row [data-command="push.test"]');
      await page.waitForSelector('.toast:has-text("The test is on its way to Chrome")');
      const m = await next();
      t.equal(m.url, desk.endpoint, 'where to');
      const token = readToken(m.headers.Authorization);
      t.equal([token.alg, token.aud, token.key, token.sub], ['ES256', 'https://fcm.googleapis.com', key, 'mailto:chartwick@example.com'], 'token');
      t.ok(token.exp > Date.now() / 1000 && token.exp < Date.now() / 1000 + 86400, 'how long the token lasts');
      t.equal([m.headers['Content-Encoding'], m.headers.Ttl, m.headers.Urgency], ['aes128gcm', '43200', 'high'], 'headers');
      t.ok(!Object.entries(m.headers).some(([k, v]) => /cookie|referer|origin/i.test(k) || v.includes('127.0.0.1')), JSON.stringify(m.headers));
      t.equal(JSON.parse(desk.read(m.body)).title, 'Chartwick: a test', 'text');
      let other = '';
      try { other = pocket.read(m.body); } catch { /* as it should be */ }
      t.equal(other, '', 'another browser reads it');
      const menu = async () => { await page.locator('.push-row').click({ button: 'right', position: { x: 80, y: 14 } }); await page.waitForSelector('.context-menu'); };
      t.equal((await readMenu(page, menu)).map((x) => x.id), ['push.test', 'push.remove'], 'menu');
      await menu();
      await page.click('.context-menu [data-item="push.test"]');
      t.equal(JSON.parse(desk.read((await next()).body)).tag, 'test', 'from the menu');
    });

    await t.step('old alerts only when all are asked for', async () => {
      const marked = async () => (await get(page, '/api/alerts')).alerts.map((a) => a.notify.push === true);
      t.equal(await marked(), [false, false, false], 'at first');
      const every = page.locator('[data-push="all"]');
      await page.waitForSelector('.push-marks:has-text("0 of 3 alerts")');
      await every.click();
      await page.waitForSelector('.push-marks:has-text("3 of 3 alerts")');
      t.equal(await marked(), [true, true, true], 'marked');
      await every.click();
      await page.waitForSelector('.push-marks:has-text("0 of 3 alerts")');
      t.equal(await marked(), [false, false, false], 'and back');
      await closeDialog(page);
    });

    await t.step('a new alert has the tick, the next one what the last had; menus change it', async () => {
      await start(page, 'US:TEST', '1h');
      const tick = page.locator('.dialog [data-f="push"]');
      const edit = async () => { await run(page, 'alert.create', { symbol: 'US:TEST', price: 200 }); await tick.waitFor(); };
      const save = async () => { await page.click('.dialog .btn.primary'); await tick.waitFor({ state: 'detached' }); };
      await edit();
      t.ok(await tick.isChecked(), 'ticked after it was turned on');
      // At once: the editor draws itself anew when the scripts are there.
      await tick.evaluate((e) => e.scrollIntoView({ block: 'nearest' }));
      await t.shot(page, 'editor');
      await tick.click();
      await save();
      await edit();
      t.ok(!(await tick.isChecked()), 'the last choice');
      await page.keyboard.press('Escape');
      const [a] = (await get(page, '/api/alerts')).alerts.filter((x) => x.symbol === 'US:TEST');
      t.equal(a.notify.push, undefined, 'saved without');
      await run(page, 'alert.locate', { ids: [a.id] });
      const row = page.locator(`.alert-card[data-alert="${a.id}"]`);
      await row.click({ button: 'right' });
      await page.click('.context-menu [data-item="alert.push"]');
      await until(page, async (id) => (await (await fetch(`/api/alerts/${id}`)).json()).notify.push === true, a.id);
      await row.click({ button: 'right' });
      t.ok(await page.locator('.context-menu [data-item="alert.push"]').evaluate((el) => el.getAttribute('aria-checked') === 'true'), 'checked in the menu');
      await page.keyboard.press('Escape');
      await page.evaluate(async (id) => fetch(`/api/alerts/${id}`, { method: 'DELETE' }), a.id);
    });

    await t.step('with a page open: the message comes, and the page does not show it a second time', async () => {
      await create(page, crossing('US:TEST', 70, { name: 'With push' }));
      await create(page, crossing('US:TEST', 71, { name: 'Without', notify: { popup: true } }));
      await price('US:TEST', 60);
      await price('US:TEST', 70.5);
      await page.waitForSelector('.toast:has-text("With push")');
      const n = JSON.parse(desk.read((await next()).body));
      t.equal([n.title, n.open, n.lang], ['With push', 'alert', 'en'], 'message');
      t.equal(await page.evaluate(() => window.shown), 0, 'shown by the page');
      await price('US:TEST', 72);
      await page.waitForSelector('.toast:has-text("Without")');
      t.equal(await page.evaluate(() => window.shown), 1, 'one without push is');
      await quiet('nothing for the one without');
    });

    await t.step('no page open: it comes, is shown, and leads to the chart', async () => {
      await create(page, crossing('US:AAPL', 250, { name: '', message: 'Apple at {{close}} <b>' }));
      await start(page, 'US:MSFT', '1D');
      await page.close();
      await price('US:AAPL', 260);
      const plain = desk.read((await next()).body);
      const n = JSON.parse(plain);
      t.equal([n.title, n.body, n.open], ['Alert: AAPL', 'Apple at 260 <b>\nAAPL 1h', 'alert'], 'message');

      // Handed over the way the browser does; then what the user would see, and a click on it.
      const later = await load(context);
      const cdp = await context.newCDPSession(later);
      const registration = new Promise((ok) => cdp.on('ServiceWorker.workerRegistrationUpdated', (e) => e.registrations[0] && ok(e.registrations[0].registrationId)));
      await cdp.send('ServiceWorker.enable');
      const registrationId = await registration;
      const deliver = (data) => cdp.send('ServiceWorker.deliverPushMessage', { origin: new URL(server.url).origin, registrationId, data });
      const worker = context.serviceWorkers()[0];
      await worker.evaluate(fakeWorkerNotifications);
      const shown = () => worker.evaluate(() => self.notes.map(({ close: _c, ...x }) => x));
      const have = async (k) => {
        for (let i = 0; i < 50 && (await shown()).length !== k; i++) await new Promise((r) => setTimeout(r, 50));
        t.equal((await shown()).length, k, 'notifications');
      };
      await deliver(plain);
      await have(1);
      t.equal(await shown(), [{ title: 'Alert: AAPL', body: n.body, tag: n.tag, renotify: true, silent: false, lang: 'en', timestamp: n.at * 1000, icon: '/icon-192.png', badge: '/badge.png', data: { alert: n.tag } }], 'notification');
      t.ok(await later.evaluate(async () => (await Promise.all(['/icon-192.png', '/badge.png'].map(async (u) => { const i = new Image(); i.src = u; await i.decode(); return i.naturalWidth; }))).join() === '192,96'), 'its pictures');
      await deliver(plain);
      await later.waitForTimeout(200);
      t.equal((await shown()).length, 1, 'the same one twice');
      await deliver('');
      await have(2);

      /** A click made by a script gives no right to open a window: that one call is watched instead. */
      const click = (tag) => worker.evaluate(async (which) => {
        const opened = [];
        self.clients.openWindow = async (url) => { opened.push(url); return null; };
        const e = new Event('notificationclick');
        e.notification = self.notes.find((x) => x.tag === which);
        let work;
        e.waitUntil = (p) => { work = p; };
        self.dispatchEvent(e);
        await work;
        return opened;
      }, tag);
      t.equal(await later.evaluate(() => window.__chartwick.chart().symbol), 'US:MSFT', 'before the click');
      t.equal(await click(n.tag), [], 'the open page is used');
      await later.waitForFunction(() => { const c = window.__chartwick.chart(); return c.symbol === 'US:AAPL' && c.tf === '1h' && c.data.length > 0; });
      t.equal((await shown()).length, 1, 'gone after the click');
      await t.shot(later, 'after-click');
      await deliver(plain);
      await have(2);
      await start(later, 'US:MSFT', '1D');
      await later.close();
      await until(worker, async () => (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).length === 0);
      const [address] = await click(n.tag);
      t.equal(address, `/#alert=${n.tag}`, 'without a page');
      const fresh = await load(context, address);
      await fresh.waitForFunction(() => { const c = window.__chartwick.chart(); return c.symbol === 'US:AAPL' && c.tf === '1h' && c.data.length > 0; });
      t.equal(new URL(fresh.url()).hash, '', 'the address afterwards');
      await fresh.evaluate(() => { location.hash = '#alert=log'; });
      await fresh.waitForSelector('.alert-tabs [aria-selected="true"]:has-text("Log")');
      await t.shot(fresh, 'log');
      t.equal(await fresh.evaluate(() => caches.keys()), [], 'nothing is kept');
    });

    await t.step('the worker tells the server of a new address by itself', async () => {
      const worker = context.serviceWorkers()[0];
      const moved = makeReceiver('https://updates.push.services.mozilla.com/wpush/v2/moved');
      await worker.evaluate(async (s) => {
        PushManager.prototype.subscribe = async () => ({ toJSON: () => s });
        const e = new Event('pushsubscriptionchange');
        let work;
        e.waitUntil = (p) => { work = p; };
        self.dispatchEvent(e);
        await work;
      }, { endpoint: moved.endpoint, keys: moved.keys });
      const p = context.pages().at(-1);
      t.equal((await devices(p)).map((d) => d.service), ['Mozilla'], 'after the change');
      const [d] = await devices(p);
      await p.evaluate(async (id) => fetch(`/api/push/${id}/test`, { method: 'POST' }), d.id);
      t.equal(JSON.parse(moved.read((await next()).body)).tag, 'test', 'readable at the new address');
      await p.reload();
      await ready(p);
      await until(p, async () => (await (await fetch('/api/push')).json()).devices[0].service === 'Google');
    });

    const phone = await open(pocket, { viewport: PHONE, hasTouch: true, isMobile: true, locale: 'zh-CN' });
    await t.step('from a phone, in Chinese; a device ends the push of another', async () => {
      const p = phone.page;
      await settings(p);
      await p.click('.push-turn .btn');
      await rows(p, 2);
      await p.locator('.push').evaluate((el) => el.scrollIntoView());
      await t.shot(p, 'phone');
      t.ok(await p.evaluate(() => { const pane = document.querySelector('.settings-pane'); return pane.scrollWidth <= pane.clientWidth && document.documentElement.scrollWidth <= innerWidth; }), 'too wide');
      await create(p, crossing('US:NVDA', 5000));
      await price('US:NVDA', 5100);
      const both = [await next(), await next()].sort((a, b) => a.url.localeCompare(b.url));
      t.equal(both.map((m) => m.url), [desk.endpoint, pocket.endpoint], 'both get it');
      t.equal([desk.read(both[0].body), pocket.read(both[1].body)].map((x) => JSON.parse(x).title), ['Alert: NVDA', '提醒：NVDA'], 'each in its language');
      t.equal(readToken(both[1].headers.Authorization).aud, 'https://web.push.apple.com', 'a token for each service');

      const other = p.locator('.push-row', { hasNot: p.locator('.session-tag.this') });
      await other.scrollIntoViewIfNeeded();
      const at = await other.boundingBox();
      await longPress(p, { x: at.x + 80, y: at.y + 14 });
      t.ok(await menuOpen(p), 'long press');
      await p.click('.menu-sheet [data-item="push.remove"]');
      await rows(p, 1);
      const [first] = context.pages();
      await first.reload();
      await ready(first);
      await first.waitForFunction(() => localStorage.getItem('test.push') === null);
      t.equal((await devices(first)).length, 1, 'it does not come back by itself');
    });

    await t.step('one that is gone is forgotten; one that is refused says so', async () => {
      const p = phone.page;
      const as = (path) => p.evaluate(async ([e, k]) => (await fetch('/api/push', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: e, p256dh: k.p256dh, auth: k.auth }) })).status, [`${GOOGLE}${path}`, pocket.keys]);
      t.equal(await as('x/status/403'), 200, 'taken');
      await p.locator('.push-row [data-command="push.test"]').click();
      await p.waitForSelector('.push-row .alert-bad:has-text("HTTP 403")');
      await next();
      await t.shot(p, 'refused');
      t.equal(await as('x/status/410'), 200, 'taken');
      await p.locator('.push-row [data-command="push.test"]').click();
      await rows(p, 0);
      await next();
      t.equal(await p.evaluate(async ([k]) => (await fetch('/api/push', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: 'https://127.0.0.1/x', p256dh: k.p256dh, auth: k.auth }) })).status, [pocket.keys]), 400, 'an address of our own');
    });

    await t.step('signing out ends it, and it stays off after signing in', async () => {
      const [first] = context.pages();
      const p = phone.page;
      if (await first.locator('.settings-dialog').count()) await closeDialog(first);
      await settings(first);
      await first.click('.push-turn .btn');
      await rows(first, 1);
      await closeDialog(first);
      t.equal((await devices(p)).length, 1, 'on again');
      await run(first, 'account.logout');
      await first.waitForSelector('input[type="password"]');
      t.equal((await devices(p)).length, 0, 'after signing out');
      const [a] = (await get(p, '/api/alerts/log')).entries;
      await create(p, crossing('US:NVDA', 6000));
      await price('US:NVDA', 6100);
      await until(p, async (id) => (await (await fetch('/api/alerts/log')).json()).entries[0].id !== id, a.id);
      await quiet('nothing after signing out');
      await context.addCookies(await signIn(server));
      await first.reload();
      await ready(first);
      await first.waitForFunction(() => localStorage.getItem('test.push') === null);
      t.equal(await devices(first), [], 'after signing in');
    });

    await t.step('where it cannot be turned on, it says what to do', async () => {
      const iphone = await open(null, { viewport: PHONE, hasTouch: true, isMobile: true, locale: 'zh-CN', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1' });
      await iphone.context.addInitScript(() => { delete window.PushManager; });
      await iphone.page.reload();
      await ready(iphone.page);
      await settings(iphone.page);
      await iphone.page.waitForSelector('.push-note:has-text("添加到主屏幕")');
      t.ok(await iphone.page.locator('.push-turn .btn').isHidden(), 'no button that does nothing');
      await iphone.page.locator('.push').evaluate((el) => el.scrollIntoView());
      await t.shot(iphone.page, 'iphone');
      const [first] = context.pages();
      await first.evaluate(() => { window.permission = 'denied'; });
      await settings(first);
      await first.waitForSelector('.push-note:has-text("Notifications are blocked")');
    });

    await t.step('the key is a file of its own, and neither it nor an address is in the log', async () => {
      const file = join(server.data, 'push-key.pem');
      t.ok(existsSync(file) && (statSync(file).mode & 0o777) === 0o600, 'mode of the key');
      t.equal(statSync(join(server.data, 'push.json')).mode & 0o777, 0o600, 'mode of the devices');
      const log = server.log();
      const secrets = [...readFileSync(file, 'utf8').split('\n').filter((l) => l.length > 20), 'fcm.googleapis', 'web.push.apple', desk.keys.auth, pocket.keys.auth];
      t.ok(/push: message to Google failed/.test(log) && !secrets.some((s) => log.includes(s)), log);
    });
  } finally {
    await server.stop();
  }
}

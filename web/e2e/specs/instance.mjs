/**
 * Two installations on two ports of one host, in one browser: the second is an instance with a copy of the data of the
 * first, and sends nothing. A browser shares the cookies of a host between its ports, so each must leave those of the
 * other alone. Then the cookies with the names from before the program was called Chartwick.
 */
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../chart.mjs';
import { DESKTOP, PASSWORD, PHONE, ready, startServer, signIn } from '../lib.mjs';

export const serverArgs = ['-tick', '0', '-mail'];
const NEXT = 'fixture-password-2';

export default async function instance(t) {
  t.expected.push(/status of (401|403|409)/, /WebSocket connection to/);
  const live = t.server;
  const context = await t.browser.newContext({ viewport: DESKTOP, locale: 'en-US', serviceWorkers: 'block' });
  t.pages.push(context);
  await context.addCookies(await signIn(live));
  const jar = async (mine = () => true) => (await context.cookies()).filter((c) => mine(c.name)).map((c) => `${c.name}=${c.value}`).sort().join('\n');
  const ofLive = (name) => !name.endsWith('_try');
  const open = async (url) => {
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on('pageerror', (e) => t.problems.push(`exception: ${e.stack ?? e}`));
    await page.goto(url);
    return page;
  };
  const call = (page, method, path, body) =>
    page.evaluate(async ([m, p, b]) => { const r = await fetch(p, { method: m, headers: b ? { 'content-type': 'application/json' } : {}, body: b && JSON.stringify(b) }); return { status: r.status, body: await r.json().catch(() => null) }; }, [method, path, body]);
  const inside = async (page) => (await call(page, 'GET', '/api/state')).status === 200;
  const must = async (page, method, path, body) => {
    const r = await call(page, method, path, body);
    t.ok(r.status < 300, `${method} ${path}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };

  const first = await open(live.url);
  await ready(first);
  const alert = { symbol: 'US:TEST', trigger: 'every', message: 'Up', conditions: [{ left: { type: 'price' }, op: 'crossing_up', right: { type: 'value', value: 120 } }], notify: { popup: true, push: true, email: true, webhook: { url: 'http://hooks.example.com/a' } } };
  await must(first, 'POST', '/api/alerts', alert);
  await first.waitForTimeout(1500); // it is on disk
  const data = mkdtempSync(join(tmpdir(), 'chartwick-e2e-copy-'));
  cpSync(live.data, data, { recursive: true });
  const copy = await startServer(['-tick', '0', '-mail', '-instance', 'try', '-silent'], {}, data);
  try {
    t.equal(new URL(copy.url).hostname, new URL(live.url).hostname, 'one host');
    const before = await jar();
    const second = await open(copy.url);

    await t.step('the copy knows nobody by the cookies of the first site, and leaves them alone', async () => {
      await second.waitForSelector('input[type="password"]');
      t.equal(await jar(), before, 'the cookies');
      const r = await call(second, 'POST', '/api/login', { password: PASSWORD });
      t.equal(r.status, 200, 'the copied password');
      t.equal(await jar(ofLive), before, 'the cookies of the first site after signing in to the copy');
      t.equal((await context.cookies()).map((c) => c.name).filter((n) => !ofLive(n)).sort(), ['chartwick_device_try', 'chartwick_session_try'], 'the copy has its own');
      t.equal((await must(second, 'GET', '/api/sessions')).sessions.length, 1, 'no session came with the data');
      t.ok(await inside(first), 'the first site');
    });

    await t.step('whatever ends sessions in the copy ends none of the first site, and the other way round', async () => {
      const ends = {
        'signing out': (p) => must(p, 'POST', '/api/logout'),
        'ending all': (p) => must(p, 'POST', '/api/logout-all'),
        'ending the others': (p) => must(p, 'POST', '/api/logout-others'),
        'ending its own': async (p) => must(p, 'DELETE', `/api/sessions/${(await must(p, 'GET', '/api/sessions')).sessions[0].id}`),
        'another password': async (p) => {
          await must(p, 'POST', '/api/password', { currentPassword: PASSWORD, newPassword: NEXT });
          await must(p, 'POST', '/api/password', { currentPassword: NEXT, newPassword: PASSWORD });
        },
      };
      for (const [here, there, mine] of [[second, first, ofLive], [first, second, (n) => !ofLive(n)]]) {
        for (const [what, end] of Object.entries(ends)) {
          const was = await jar(mine);
          await end(here);
          t.ok(await inside(there), `${what} ends the session of the other`);
          t.equal(await jar(mine), was, `the cookies of the other after ${what}`);
          if (!(await inside(here))) t.equal((await call(here, 'POST', '/api/login', { password: PASSWORD })).status, 200, `signing in after ${what}`);
        }
      }
    });

    await t.step('a page on the other port is of the same site, and is refused all the same', async () => {
      for (const [from, to, own] of [[second, live, first], [first, copy, second]]) {
        const got = await from.evaluate(async (url) => {
          const send = (path, init) => fetch(url + path, { method: 'POST', credentials: 'include', ...init }).then((r) => `${r.type} ${r.status}`, () => 'refused');
          const socket = await new Promise((ok) => {
            const ws = new WebSocket(`${url.replace('http', 'ws')}/ws`);
            ws.onopen = () => ok('open');
            ws.onerror = () => ok('refused');
          });
          return [await send('/api/logout', { mode: 'no-cors' }), await send('/api/logout-all', { mode: 'no-cors', body: '{}' }), await send('/api/logout', { mode: 'cors' }), socket];
        }, to.url);
        t.equal(got.slice(2), ['refused', 'refused'], 'what it learns');
        t.ok(await inside(own), 'signed out from the other port');
      }
      // The browser refuses some of these by itself. The server does so too, with the right cookie.
      const cookie = (await context.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
      for (const headers of [{ origin: copy.url }, { origin: copy.url, 'sec-fetch-site': 'same-site' }, { origin: live.url, 'sec-fetch-site': 'same-site' }, { referer: `${copy.url}/` }, { origin: 'null' }, {}]) {
        t.equal((await fetch(`${live.url}/api/logout`, { method: 'POST', headers: { cookie, ...headers } })).status, 403, JSON.stringify(headers));
      }
      t.ok(await inside(first), 'signed out by one of them');
    });

    for (const page of [first, second]) { // they had been told that they are signed out
      await page.reload();
      await ready(page);
    }
    const fire = async (server) => {
      for (const price of [100, 130]) {
        await fetch(`${server.url}/__fixture/price`, { method: 'POST', body: JSON.stringify({ symbol: 'US:TEST', price }) });
        await first.waitForTimeout(700);
      }
    };
    const arrived = async (server) => ((await (await fetch(`${server.url}/__fixture/hooks`)).json()).hooks.length) + ((await (await fetch(`${server.url}/__fixture/mail`)).json()).messages ?? []).length + (await (await fetch(`${server.url}/__fixture/push`)).json()).messages.length;

    await t.step('the copy lists what fires and says that it sent nothing', async () => {
      await fire(live);
      await fire(copy);
      for (let i = 0; i < 50 && (await arrived(live)) < 2; i++) await first.waitForTimeout(100);
      t.equal([await arrived(live), await arrived(copy)], [2, 0], 'webhooks and e-mails of the two');
      await second.evaluate(() => { location.hash = '#alert=log'; });
      await second.waitForSelector('.alert-card [data-unsent], .alert-card[data-log] [data-unsent]');
      await second.waitForSelector('[data-f="silent"]:has-text("This installation sends nothing")');
      t.equal(await second.locator('.alert-card:has-text("Webhook failed")').count(), 0, 'no failure');
      await t.shot(second, 'log');
      await first.evaluate(() => { location.hash = '#alert=log'; });
      await first.waitForSelector('.alert-card:has-text("Webhook sent")');
      t.ok(await first.locator('[data-f="silent"]').isHidden(), 'the first site says nothing of it');
    });

    await t.step('no way to turn push on, and the test buttons say why', async () => {
      await run(second, 'alert.settings');
      await second.waitForSelector('.push-note:has-text("This installation sends nothing")');
      t.ok(await second.locator('.push-turn .btn').isHidden(), 'a button that does nothing');
      await second.locator('.push').scrollIntoViewIfNeeded();
      await t.shot(second, 'settings');
      await second.keyboard.press('Escape');
      await run(second, 'alert.create');
      await second.waitForSelector('.alert-dialog [data-f="silent"]');
      const field = (name) => second.locator(`.alert-dialog [data-f="${name}"]`);
      await field('email').check();
      await field('email.test').click();
      await second.waitForSelector('[data-f="email.note"]:has-text("Not sent")');
      await field('webhook').check();
      await field('webhook.url').fill('http://hooks.example.com/b');
      await field('webhook.test').click();
      await second.waitForSelector('[data-f="webhook.note"]:has-text("Not sent")');
      await field('silent').scrollIntoViewIfNeeded();
      await t.shot(second, 'editor');
      await second.keyboard.press('Escape');
      t.equal(await arrived(copy), 0, 'sent by a test');
    });

    await t.step('on a phone, in Chinese', async () => {
      const phone = await t.browser.newContext({ viewport: PHONE, hasTouch: true, isMobile: true, locale: 'zh-CN', serviceWorkers: 'block' });
      t.pages.push(phone);
      await phone.addCookies(await context.cookies());
      const page = await phone.newPage();
      await page.goto(copy.url);
      await ready(page);
      await page.evaluate(() => { location.hash = '#alert=log'; });
      await page.waitForSelector('[data-f="silent"]:has-text("不向外发送")');
      await page.waitForSelector('[data-unsent]:has-text("未发送")');
      t.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'too wide');
      await t.shot(page, 'phone');
    });
  } finally {
    await copy.stop();
  }

  await t.step('who is signed in by a cookie with the earlier name stays so, and signing out ends both', async () => {
    const find = async (name) => (await context.cookies()).find((c) => c.name === name);
    const { value } = await find('chartwick_session');
    await context.clearCookies();
    const ends = Math.floor(Date.now() / 1000) + 5 * 86_400;
    await context.addCookies([{ name: 'openbar_session', value, url: live.url, expires: ends, httpOnly: true, sameSite: 'Strict' }]);
    const page = await open(live.url);
    await ready(page);
    const made = await find('chartwick_session');
    t.equal(made?.value, value, 'the cookie of today');
    t.ok(made.httpOnly && made.sameSite === 'Strict' && made.expires <= Date.now() / 1000 + 30 * 86_400, JSON.stringify({ ...made, value: '' }));
    await run(page, 'account.logout');
    await page.waitForSelector('input[type="password"]');
    t.equal([await find('chartwick_session'), await find('openbar_session')], [undefined, undefined], 'after signing out');
    await context.addCookies([{ name: 'openbar_session', value, url: live.url }]);
    t.equal((await call(page, 'GET', '/api/state')).status, 401, 'a copy of it afterwards');
  });
}

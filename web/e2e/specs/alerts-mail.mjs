/** Alerts by e-mail: nothing of it without a mail server; with one, from the editor, the menu and the log. */
import { DESKTOP, PHONE, ready, startServer, signIn } from '../lib.mjs';
import { run } from './drawing.mjs';

export default async function mail(t) {
  t.expected.push(/status of 503/);
  const without = await t.open({ viewport: DESKTOP });
  await t.step('without a mail server there is no word of it', async () => {
    await run(without, 'alert.create');
    await without.waitForSelector('.alert-dialog');
    t.equal(await without.locator('.alert-dialog [data-f="email"]').count(), 0, 'no box');
    const status = await without.evaluate(() => fetch('/api/alerts/email-test', { method: 'POST' }).then((r) => r.status));
    t.equal(status, 503, 'and no test');
    await without.keyboard.press('Escape');
  });

  const server = await startServer(['-tick', '0', '-mail']);
  try {
    const context = await t.browser.newContext({ viewport: DESKTOP, locale: 'en-US' });
    t.pages.push(context);
    await context.addCookies(await signIn(server));
    const page = await context.newPage();
    await page.goto(server.url);
    await ready(page);
    const messages = async () => (await (await fetch(`${server.url}/__fixture/mail`)).json()).messages ?? [];
    const some = async (n) => {
      for (let i = 0; i < 100; i++) {
        const l = await messages();
        if (l.length >= n) return l;
        await page.waitForTimeout(100);
      }
      throw new Error(`${(await messages()).length} messages, want ${n}`);
    };
    const field = (name) => page.locator(`.alert-dialog [data-f="${name}"]`);
    const symbol = await page.evaluate(() => window.__chartwick.chart().symbol);
    const close = await page.evaluate(() => window.__chartwick.chart().data.last.close);

    await t.step('the box, and a test', async () => {
      await run(page, 'alert.create');
      await page.waitForSelector('.alert-dialog');
      await field('email').check();
      await field('email.test').click();
      await page.waitForFunction(() => /E-mail sent/.test(document.querySelector('[data-f="email.note"]')?.textContent ?? ''));
      await t.shot(page, 'editor');
      const [m] = await some(1);
      t.ok(/^To: <you@example.com>\r$/m.test(m), m);
    });

    await t.step('one that fires is sent, and the log says so', async () => {
      await field('c0.right.value').fill(String(Number((close * 1.02).toFixed(2))));
      await field('name').fill('Up 2 %');
      await page.click('.alert-dialog button[type="submit"]');
      await page.waitForSelector('.alert-dialog', { state: 'detached' });
      await fetch(`${server.url}/__fixture/price`, { method: 'POST', body: JSON.stringify({ symbol, price: close * 1.03 }) });
      const list = await some(2);
      t.ok(/^Subject: Up 2 %: /m.test(list[1]) && list[1].includes(symbol), list[1]);
      await run(page, 'panel.alerts');
      await page.locator('.alert-tabs [role="tab"]').nth(1).click();
      await page.locator('[data-mail]').waitFor();
      await page.waitForFunction(() => /E-mail sent/.test(document.querySelector('[data-mail]')?.textContent ?? ''));
      await t.shot(page, 'log');
      await page.waitForTimeout(500);
      t.equal((await messages()).length, 2, 'once');
    });

    await t.step('on a phone, in Chinese', async () => {
      const phone = await t.browser.newContext({ viewport: PHONE, locale: 'zh-CN', hasTouch: true, isMobile: true });
      t.pages.push(phone);
      await phone.addCookies(await signIn(server));
      const p = await phone.newPage();
      await p.goto(server.url);
      await ready(p);
      await run(p, 'alert.create');
      await p.waitForSelector('.alert-dialog');
      const box = p.locator('.alert-dialog [data-f="email"]');
      if (!(await box.isChecked())) await box.check();
      await box.scrollIntoViewIfNeeded();
      t.ok(await p.evaluate(() => document.querySelector('.alert-dialog').scrollWidth <= innerWidth), 'nothing is cut off');
      await t.shot(p, 'phone');
    });
  } finally {
    await server.stop();
  }
}

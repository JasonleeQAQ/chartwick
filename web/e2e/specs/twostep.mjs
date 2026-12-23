import { createHmac } from 'node:crypto';
import { run } from '../chart.mjs';
import { PASSWORD, PHONE, ready, until } from '../lib.mjs';
import { clickItem, longPress, readMenu } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

/** What an authenticator app shows for a key (RFC 6238); `later`: so many steps from now. */
function appCode(key, later = 0) {
  const bits = [...key.replace(/\s/g, '')].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const raw = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + later));
  const sum = createHmac('sha1', raw).update(step).digest();
  return String((sum.readUInt32BE(sum[19] & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** Two-step sign-in: set up, signing in with a code and with a recovery code, new recovery codes, off. */
export default async function (t) {
  const page = await t.open();
  const dialog = page.locator('.twostep-dialog');
  const field = (n) => dialog.locator('input').nth(n);
  const submit = dialog.locator('button[type="submit"].primary');
  let key = '';
  let codes = [];
  const menuOn = (sel) => async () => { await page.locator(sel).first().click({ button: 'right' }); await page.waitForSelector('.context-menu'); };
  /** Chooses entry `n` of the menu there and gives what it copied. */
  const copiedBy = async (sel, n) => {
    await page.evaluate(() => navigator.clipboard.writeText('nothing'));
    await clickItem(page, menuOn(sel), (await readMenu(page, menuOn(sel)))[n]);
    await until(page, async () => (await navigator.clipboard.readText()) !== 'nothing');
    return page.evaluate(() => navigator.clipboard.readText());
  };
  /** A device that was signed in before */
  let before;
  let password = PASSWORD;

  await t.step('off at first; a wrong password shows no key', async () => {
    await page.click('[data-open="account"]');
    await page.click('[data-item="account.twostep"]');
    await dialog.waitFor();
    t.expected.push(/status of 403/, /status of 401/);
    await page.keyboard.type('not the password');
    await page.keyboard.press('Enter');
    await dialog.locator('.form-error:has-text("Wrong password")').waitFor();
    t.equal(await dialog.locator('.twostep-qr').count(), 0, 'a key for a wrong password');
    await t.shot(page, 'off');
  });

  await t.step('the key as a QR code; only a right code turns it on', async () => {
    before = await t.open();
    await field(0).fill(PASSWORD);
    await page.keyboard.press('Enter');
    await dialog.locator('.twostep-qr svg').waitFor();
    key = await dialog.locator('.twostep-secret code').innerText();
    const uri = await dialog.locator('a[href^="otpauth:"]').getAttribute('href');
    t.ok(uri.includes(`secret=${key.replace(/\s/g, '')}`), 'the link has another key');
    t.ok(await field(0).evaluate((el) => el === document.activeElement), 'the code field has the focus');
    await t.shot(page, 'scan');
    t.equal([(await readMenu(page, menuOn('.twostep-qr'))).map((x) => x.label), await copiedBy('.twostep-secret code', 0)], [['Copy the key'], key.replace(/\s/g, '')], 'the menu of the key');
    await field(0).focus();
    await page.keyboard.type(appCode(key, 5));
    await page.keyboard.press('Enter');
    await dialog.locator('.form-error:has-text("clock")').waitFor();
    t.equal((await page.evaluate(() => fetch('/api/2fa').then((r) => r.json()))).enabled, false, 'on after a wrong code');
    await field(0).fill(appCode(key));
    await page.keyboard.press('Enter');
    await dialog.locator('.twostep-codes').waitFor();
    codes = await dialog.locator('.twostep-codes code').allInnerTexts();
    t.equal([codes.length, new Set(codes).size], [10, 10], 'recovery codes');
    await t.shot(page, 'codes');
    t.equal((await readMenu(page, menuOn('.twostep-codes li:nth-child(3)'))).map((x) => x.label), ['Copy this code', 'Copy all codes', 'Save as a file'], 'the menu of a code');
    t.equal([await copiedBy('.twostep-codes li:nth-child(3)', 0), await copiedBy('.twostep-codes li', 1)], [codes[2], codes.join('\n')], 'what is copied');
    const [byMenu] = await Promise.all([page.waitForEvent('download'), clickItem(page, menuOn('.twostep-codes li'), (await readMenu(page, menuOn('.twostep-codes li')))[2])]);
    t.ok(byMenu.suggestedFilename().endsWith('.txt'), byMenu.suggestedFilename());
    const others = dialog.locator('.twostep-others');
    t.ok((await others.innerText()).includes('signed in: 1.'), await others.innerText());
    t.equal(await before.evaluate(() => fetch('/api/state').then((r) => r.status)), 200, 'the other device, before it is signed out');
    await others.locator('button').click();
    await page.locator('.dialog .btn.danger[data-autofocus]').click();
    await dialog.locator('.twostep-others:has-text("signed out: 1.")').waitFor();
    await before.waitForSelector('input[type="password"]');
    t.equal(await dialog.locator('.twostep-codes code').count(), 10, 'the codes are still there');
    await t.shot(page, 'others-out');
    const [file] = await Promise.all([page.waitForEvent('download'), dialog.locator('.btn:has-text("Save as a file")').click()]);
    t.ok(file.suggestedFilename().endsWith('.txt'), file.suggestedFilename());
    await dialog.locator('.btn.primary').click();
    await dialog.waitFor({ state: 'detached' });
    t.equal(await page.evaluate(() => fetch('/api/state').then((r) => r.status)), 200, 'this device stays signed in');
  });

  let phone;
  await t.step('signing in on a phone: password, then the code', async () => {
    phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', signedIn: false });
    await phone.waitForSelector('.auth-form input[type="password"]');
    t.equal(await phone.locator('.auth-label:visible').count(), 1, 'fields at first');
    await phone.fill('.auth-form input[type="password"]', PASSWORD);
    await phone.keyboard.press('Enter');
    const code = phone.locator('.auth-form input[autocomplete="one-time-code"]:visible');
    await code.waitFor();
    t.ok(await code.evaluate((el) => el === document.activeElement), 'the code field has the focus');
    await t.shot(phone, 'login-code');
    await phone.keyboard.type(appCode(key, 7));
    await phone.keyboard.press('Enter');
    await phone.waitForSelector('.form-error:has-text("验证码不对")');
    await t.shot(phone, 'login-wrong');
    await code.fill(appCode(key, 1));
    await phone.keyboard.press('Enter');
    await ready(phone);
    await run(phone, 'account.twostep');
    await phone.waitForSelector('.twostep-dialog:has-text("剩余恢复码：10")');
    await t.shot(phone, 'phone');
    const box = await phone.locator('.twostep-dialog').boundingBox();
    t.ok(box.x >= 0 && box.x + box.width <= PHONE.width, 'wider than the screen');
  });

  await t.step('a recovery code signs in once', async () => {
    const other = await t.open({ signedIn: false });
    const enter = async (code) => {
      await other.waitForSelector('.auth-form input[type="password"]');
      await other.fill('.auth-form input[type="password"]', PASSWORD);
      await other.keyboard.press('Enter');
      await other.locator('.auth-form input[autocomplete="one-time-code"]:visible').fill(code);
      await other.keyboard.press('Enter');
    };
    await enter(codes[3].toUpperCase());
    await ready(other);
    await other.evaluate(() => fetch('/api/logout', { method: 'POST' }));
    await other.reload();
    await enter(codes[3]);
    await other.waitForSelector('.form-error:has-text("used already")');
  });

  await t.step('another password takes a code too', async () => {
    const next = `${PASSWORD}-2`;
    const change = page.locator('.dialog:has(input[autocomplete="new-password"])');
    const fields = change.locator('.auth-label:visible input');
    await run(page, 'account.password');
    await fields.nth(2).waitFor();
    t.equal(await fields.count(), 3, 'fields at first');
    for (const [n, v] of [PASSWORD, next, next].entries()) await fields.nth(n).fill(v);
    await page.keyboard.press('Enter');
    await change.locator('input[autocomplete="one-time-code"]:visible').waitFor();
    t.ok(await fields.nth(3).evaluate((el) => el === document.activeElement), 'the code field has the focus');
    await t.shot(page, 'password-code');
    await page.keyboard.type(codes[4]);
    await page.keyboard.press('Enter');
    await change.waitFor({ state: 'detached' });
    await page.waitForSelector('.toast:has-text("Password updated")');
    await page.waitForTimeout(800);
    t.equal(await page.locator('.auth-form').count(), 0, 'this device was signed out by its own new password');
    const login = (password) => page.evaluate((p) => fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: p }) }).then((r) => r.json()), password);
    t.equal([(await login(PASSWORD)).need, (await login(next)).need], [undefined, 'code'], 'which password is right');
    password = next;
  });

  await t.step('new recovery codes, then off again', async () => {
    await run(page, 'account.twostep');
    await dialog.locator(':text("Recovery codes left: 8")').waitFor();
    await t.shot(page, 'on');
    await field(0).fill(password);
    await field(1).fill(codes[0]);
    await submit.click();
    await dialog.locator('.twostep-codes').waitFor();
    const fresh = await dialog.locator('.twostep-codes code').allInnerTexts();
    t.ok(fresh.every((c) => !codes.includes(c)), 'old codes again');
    await page.keyboard.press('Escape');
    await page.click('.toast:has-text("not kept")');
    await dialog.waitFor();
    await field(0).fill(password);
    await field(1).fill(codes[1]);
    await dialog.locator('[data-off]').click();
    await dialog.locator('.form-error:has-text("used already")').waitFor();

    // The phone has been signed out by the new password: in again, and new codes there.
    await phone.reload();
    await phone.fill('.auth-form input[type="password"]', password);
    await phone.keyboard.press('Enter');
    await phone.locator('.auth-form input[autocomplete="one-time-code"]:visible').fill(fresh[1]);
    await phone.keyboard.press('Enter');
    await ready(phone);
    await run(phone, 'app.theme');
    await run(phone, 'account.twostep');
    await phone.locator('.twostep-dialog input').nth(0).fill(password);
    await phone.locator('.twostep-dialog input').nth(1).fill(fresh[2]);
    await phone.locator('.twostep-dialog button[type="submit"].primary').tap();
    await phone.waitForSelector('.twostep-codes');
    const newest = await phone.locator('.twostep-codes code').allInnerTexts();
    await t.shot(phone, 'phone-codes');
    const at = await phone.locator('.twostep-codes li').nth(1).boundingBox();
    const press = () => longPress(phone, { x: at.x + 40, y: at.y + at.height / 2 });
    t.equal((await readMenu(phone, press)).map((x) => x.label), ['复制这个恢复码', '复制全部恢复码', '存成文件'], 'by long press');
    await press();
    await t.shot(phone, 'phone-codes-menu');
    await phone.context().close();

    await field(1).fill(newest[0]);
    await dialog.locator('[data-off]').click();
    await dialog.waitFor({ state: 'detached' });
    await page.waitForSelector('.toast:has-text("is off")');
    t.equal(await page.evaluate(() => fetch('/api/2fa').then((r) => r.json())), { enabled: false, recovery: 0 }, 'off');
  });
}

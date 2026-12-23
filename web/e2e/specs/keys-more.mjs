import { closeDialog, openSettings, run, setField, start } from '../chart.mjs';
import { PHONE, ready, until } from '../lib.mjs';
import { closeMenus, spot } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const items = (page) => page.locator('.menu-pop .menu').last().locator('.menu-item').evaluateAll((l) => l.map((e) => [e.dataset.item, e.querySelector('.menu-label').textContent, e.getAttribute('aria-checked')]));

/** Keys and places of the workspace that other specs do not press: lists, alerts, the "+" at the pointer, the panel at the bottom. */
export default async function (t) {
  const page = await t.open();
  await start(page, 'US:TEST', '1h');
  await page.mouse.move(700, 300);

  await t.step('Ctrl+Alt+W: which list the symbol goes to', async () => {
    const lists = () => page.evaluate(async () => (await (await fetch('/api/state')).json()).watchlists.map((w) => ({ id: w.id, name: w.name, symbols: w.sections.flatMap((s) => s.symbols.map((x) => x.symbol)) })));
    const has = (name) => until(page, async (n) => (await (await fetch('/api/state')).json()).watchlists.find((w) => w.name === n)?.sections.some((s) => s.symbols.some((x) => x.symbol === 'US:TEST')), name);
    const [first] = await lists();
    t.ok(!first.symbols.includes('US:TEST'), 'the symbol is in the list already');
    await page.keyboard.press('Control+Alt+w');
    await page.waitForSelector('.menu-pop');
    t.equal((await items(page)).filter(([id]) => id === 'watchlist.addTo').map(([, label]) => label), [first.name], 'with one list');
    await t.shot(page, 'one-list');
    // Opened with the keys, used with the keys.
    await page.keyboard.press('Enter');
    await has(first.name);
    await run(page, 'watchlist.new');
    await page.fill('.dialog input', 'Second');
    await page.keyboard.press('Enter');
    await until(page, async () => (await (await fetch('/api/state')).json()).watchlists.length === 2);
    await page.mouse.move(700, 300);
    await page.keyboard.press('Control+Alt+w');
    await page.waitForSelector('.menu-pop');
    const two = (await items(page)).filter(([id]) => id === 'watchlist.addTo');
    t.equal(two.map(([, label, on]) => [label, on]), [[first.name, 'true'], ['Second', 'false']], 'with two lists');
    await t.shot(page, 'two-lists');
    await page.locator('.menu-pop .menu-item', { hasText: 'Second' }).click();
    await has('Second');
    t.equal((await lists()).map((l) => l.symbols.filter((s) => s === 'US:TEST').length), [1, 1], 'once in each');
    // The last entry makes a list with the symbol in it.
    await page.keyboard.press('Control+Alt+w');
    await page.waitForSelector('.menu-pop');
    t.equal((await items(page)).map(([id]) => id), ['watchlist.addTo', 'watchlist.addTo', 'watchlist.new'], 'entries');
    await page.click('.menu-pop [data-item="watchlist.new"]');
    await page.fill('.dialog input', 'Third');
    await page.keyboard.press('Enter');
    await has('Third');
    await run(page, 'watchlist.delete');
    await page.click('.dialog .btn.danger');
    await until(page, async () => (await (await fetch('/api/state')).json()).watchlists.length === 2);
  });

  await t.step('Ctrl+Alt: a "+" at the pointer opens what can be done there', async () => {
    await closeMenus(page);
    await page.evaluate(() => window.__chartwick.chart().settings.update({ scales: { plus: false } }));
    const p = await spot(page, 'chart.empty');
    await page.mouse.move(p.x - 30, p.y - 20);
    await page.mouse.move(p.x, p.y);
    const mark = page.locator('.plus-mark');
    t.ok(!(await mark.isVisible()), 'without keys');
    await page.keyboard.down('Control');
    await page.keyboard.down('Alt');
    await mark.waitFor({ state: 'visible' });
    const at = () => mark.boundingBox();
    const a = await at();
    t.ok(a.x > p.x && a.x < p.x + 20 && a.y + a.height <= p.y && a.y > p.y - 45, `beside the pointer: ${JSON.stringify([a, p])}`);
    await page.mouse.move(p.x + 60, p.y + 40);
    const b = await at();
    t.ok(Math.abs(b.x - a.x - 60) < 2 && Math.abs(b.y - a.y - 40) < 2, 'goes with it');
    await page.mouse.move(p.x, p.y);
    await t.shot(page, 'plus-at-pointer');
    await page.keyboard.up('Alt');
    await mark.waitFor({ state: 'hidden' });
    await page.keyboard.down('Alt');
    await mark.waitFor({ state: 'visible' });
    // A drag with these keys does nothing, a click opens the menu.
    const range = () => page.evaluate(() => JSON.stringify(window.__chartwick.chart().lwc.timeScale().getVisibleLogicalRange()));
    const was = await range();
    await page.mouse.down();
    await page.mouse.move(p.x - 80, p.y, { steps: 4 });
    await page.mouse.up();
    t.equal([await range(), await page.locator('.menu-pop').count()], [was, 0], 'after a drag');
    await page.mouse.move(p.x, p.y);
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForSelector('.menu-pop [data-item="alert.create"]');
    await page.keyboard.up('Alt');
    await page.keyboard.up('Control');
    const price = await page.evaluate((y) => { const c = window.__chartwick.chart(); const q = c.pointer.locate(600, y); return c.formatPrice(c.roundToTick(q.price)); }, p.y);
    const labels = (await items(page)).map(([, label]) => label);
    t.ok(labels.some((l) => l.includes(price)), `${price} in ${labels}`);
    t.ok(!labels.some((l) => l.includes('Hide')), 'offers to hide the button that is hidden already');
    await t.shot(page, 'plus-menu');
    await page.click('.menu-pop [data-item="alert.create"]');
    t.equal(await page.inputValue('.alert-dialog [data-f="c0.right.value"]'), String(Number(price.replace(/,/g, ''))), 'price of the alert');
    // Saved from the keyboard, whatever field has the focus.
    await page.keyboard.press('Control+Enter');
    await page.waitForSelector('.alert-dialog', { state: 'detached' });
    await until(page, async () => (await (await fetch('/api/alerts')).json()).alerts.some((x) => x.symbol === 'US:TEST'));
    await page.evaluate(() => window.__chartwick.chart().settings.update({ scales: { plus: true } }));
    await run(page, 'edit.undo');
  });

  await t.step('the list of alerts with the keyboard', async () => {
    await page.evaluate(async () => {
      const headers = { 'content-type': 'application/json' };
      await fetch('/api/alerts/bulk', { method: 'POST', headers, body: JSON.stringify({ action: 'delete', filter: {} }) });
      for (let i = 1; i <= 4; i++) await fetch('/api/alerts', { method: 'POST', headers, body: JSON.stringify({ symbol: 'US:TEST', name: `A${i}`, conditions: [{ left: { type: 'price' }, op: 'crossing', right: { type: 'value', value: 1000 + i } }], trigger: 'once', notify: { popup: true }, enabled: true }) });
    });
    await page.click('[data-panel-button="alerts"]');
    await page.waitForFunction(() => [...document.querySelectorAll('[data-alert] .alert-name')].map((e) => e.textContent).sort().join() === 'A1,A2,A3,A4');
    const names = () => page.locator('[data-alert] .alert-name').allTextContents();
    const order = await names();
    const picked = () => page.locator('[data-alert].selected .alert-name').allTextContents();
    const pick = async (keys, want, what) => {
      for (const k of keys) await page.keyboard.press(k);
      t.equal(await picked(), want.map((i) => order[i]), what);
      t.equal(await page.evaluate(() => document.activeElement.closest('[data-alert]') !== null), true, `${what}: the focus`);
    };
    await page.locator('[data-alert]').first().click();
    await pick(['ArrowDown'], [1], '↓');
    await pick(['Space'], [2], 'space');
    await pick(['Shift+Space'], [1], 'Shift+space');
    await pick(['ArrowUp'], [0], '↑');
    await pick(['Shift+ArrowDown', 'Shift+ArrowDown'], [0, 1, 2], 'Shift+↓');
    await pick(['Shift+ArrowUp'], [0, 1], 'Shift+↑');
    await page.locator('[data-alert]').nth(3).click({ modifiers: ['Control'] });
    await pick([], [0, 1, 3], 'Ctrl+click');
    await t.shot(page, 'alerts-picked');
    await pick(['Control+a'], [0, 1, 2, 3], 'Ctrl+A');
    await pick(['Escape', 'ArrowUp'], [2], 'one again');
    // A double click edits, Ctrl+Enter keeps it.
    await page.locator('[data-alert]').nth(1).dblclick();
    await page.waitForSelector('.alert-dialog');
    await page.fill('.alert-dialog [data-f="c0.right.value"]', '1234');
    await page.keyboard.press('Control+Enter');
    await page.waitForSelector('.alert-dialog', { state: 'detached' });
    await until(page, async (n) => (await (await fetch('/api/alerts')).json()).alerts.find((x) => x.name === n)?.conditions[0].right.value === 1234, order[1]);
    // Gone without a question, and back.
    for (const key of ['Shift+Delete', 'Shift+Backspace']) {
      await page.locator('[data-alert]').first().click();
      await page.keyboard.press('Shift+ArrowDown');
      await page.keyboard.press(key);
      await page.waitForFunction(() => document.querySelectorAll('[data-alert]').length === 2);
      t.equal(await page.locator('.dialog').count(), 0, `${key} asks`);
      await page.keyboard.press('Control+z');
      await page.waitForFunction(() => document.querySelectorAll('[data-alert]').length === 4);
      t.equal((await names()).sort(), [...order].sort(), `after ${key} and undo`);
    }
    await page.locator('[data-alert]').first().click();
    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Delete');
    await page.waitForSelector('.dialog .btn.danger');
    await page.keyboard.press('Escape');
    t.equal((await names()).length, 4, 'asked and not deleted');
    await page.click('[data-panel-button="watchlist"]');
  });

  await t.step('each panel at the bottom can be as tall as there is room', async () => {
    const height = () => page.evaluate(() => document.querySelector('.dock-bottom').offsetHeight);
    for (const [id, own] of [['paper', '.paper-head'], ['tester', '.st-head'], ['pine', null]]) {
      await run(page, `panel.${id}`);
      await page.waitForSelector(`.panel[data-panel="${id}"] *`);
      const low = await height();
      await page.locator(`[data-panel-button="${id}"]:visible`).click({ button: 'right' });
      await page.click('.menu-pop [data-item="panel.tall"]');
      await page.waitForFunction((h) => document.querySelector('.dock-bottom').offsetHeight > h, low);
      const high = await height();
      t.ok(high >= 0.7 * page.viewportSize().height, `${id}: ${high} px`);
      if (id === 'paper') await t.shot(page, 'tall');
      if (own) await page.click(`${own} [data-command="panel.tall"]`);
      else {
        await page.locator(`[data-panel-button="${id}"]:visible`).click({ button: 'right' });
        await page.click('.menu-pop [data-item="panel.tall"]');
      }
      await page.waitForFunction((h) => document.querySelector('.dock-bottom').offsetHeight === h, low);
      await run(page, `panel.${id}`);
    }
  });

  await t.step('two panels at the right, one over the other', async () => {
    const box = (id) => page.evaluate((x) => { const e = document.querySelector(`.dock-right .panel[data-panel="${x}"]`); const r = e?.getBoundingClientRect(); return e && !e.hidden && r.height > 0 ? { top: Math.round(r.top), height: Math.round(r.height) } : null; }, id);
    const tab = async (id, item) => {
      await page.locator(`.rail [data-panel-button="${id}"]:visible`).click({ button: 'right' });
      await page.click(`.menu-pop [data-item="${item}"]`);
    };
    const pressed = () => page.locator('.rail-buttons:not(.only-phone) .panel-btn.active').evaluateAll((l) => l.map((e) => e.dataset.panelButton));
    if (!(await box('watchlist'))) await run(page, 'panel.watchlist');
    await page.waitForSelector('.dock-right .wl-row');
    const whole = (await box('watchlist')).height;
    await tab('alerts', 'panel.below');
    await page.waitForSelector('.dock-right [data-alert]');
    let [up, low] = [await box('watchlist'), await box('alerts')];
    t.ok(low.top >= up.top + up.height && Math.abs(up.height - low.height) < 3 && Math.abs(up.height + low.height - whole) < 4, JSON.stringify([up, low, whole]));
    t.equal(await pressed(), ['watchlist', 'alerts'], 'buttons pressed');
    await t.shot(page, 'two-panels');
    const b = await page.locator('.dock-middle').boundingBox();
    await page.mouse.move(b.x + 100, b.y);
    await page.mouse.down();
    await page.mouse.move(b.x + 100, b.y + 120, { steps: 4 });
    await page.mouse.up();
    t.ok(Math.abs((await box('watchlist')).height - up.height - 120) < 4, 'dragged');
    // Another panel takes the upper place, the lower one stays, also after a reload.
    await page.click('.rail [data-panel-button="data"]');
    await page.waitForFunction(() => !document.querySelector('.dock-right .panel[data-panel="data"]')?.hidden);
    t.equal([await box('watchlist'), (await box('alerts')) !== null], [null, true], 'the data window over the alerts');
    await page.reload();
    await ready(page);
    await page.waitForSelector('.dock-right [data-alert]');
    [up, low] = [await box('data'), await box('alerts')];
    t.ok(up.height > low.height + 200, `kept: ${JSON.stringify([up, low])}`);
    await tab('data', 'panel.swap');
    [up, low] = [await box('alerts'), await box('data')];
    t.ok(up.top < low.top, 'swapped');
    // Closing the upper one leaves the lower one alone, with all the room.
    await page.click('.rail [data-panel-button="alerts"]');
    t.equal([await box('alerts'), (await box('data')).height, await pressed()], [null, whole, ['data']], 'the lower one alone');
    await tab('watchlist', 'panel.below');
    await page.click('.rail [data-panel-button="watchlist"]');
    t.equal([await box('watchlist'), (await box('data')).height], [null, whole], 'the lower one closed');
    await page.click('.rail [data-panel-button="watchlist"]');
    await page.waitForSelector('.dock-right .wl-row');
  });

  await t.step('the page for trading in the settings: buttons', async () => {
    await openSettings(page, 'trading');
    const shown = () => page.evaluate(() => document.querySelector('.paper-quick-box').hidden === false);
    t.equal(await shown(), true, 'at first');
    await setField(page, 'shared.paperButtons', false);
    await page.waitForFunction(() => document.querySelector('.paper-quick-box').hidden);
    await t.shot(page, 'settings-trading');
    await closeDialog(page, 'Cancel');
    await page.waitForFunction(() => !document.querySelector('.paper-quick-box').hidden);
    await openSettings(page, 'trading');
    await setField(page, 'shared.paperButtons', false);
    await closeDialog(page);
    t.equal(await shown(), false, 'after OK');
    await run(page, 'edit.undo');
    t.equal(await shown(), true, 'after undo');
  });

  await t.step('on a phone the lists are a sheet', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN' });
    await ready(phone);
    await run(phone, 'watchlist.pick');
    await phone.waitForSelector('.menu-sheet .menu-item');
    await phone.waitForTimeout(350);
    await t.shot(phone, 'phone-lists');
    await closeMenus(phone);
  });
}

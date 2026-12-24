import { run, start } from '../chart.mjs';
import { chartChecks } from '../checks.mjs';
import { PHONE, ready, until } from '../lib.mjs';
import { clickEvery, readMenu } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

/** Runs `fn(chart, manager, arg)` in the page. */
const on = (page, fn, arg) => page.evaluate(`(${fn})(window.__chartwick.chart(), window.__chartwick.chart().plugin('indicators'), ${JSON.stringify(arg ?? null)})`);
const settled = (page, n) => until(page, (k) => { const l = window.__chartwick.chart().plugin('indicators').entries; return l.length === k && l.every((e) => e.view && !e.loading); }, n);
const label = (page, nth) => on(page, (_c, m, n) => m.label(m.list()[n].key), nth);
const named = (page, nth, want) => until(page, ([n, w]) => { const m = window.__chartwick.chart().plugin('indicators'); return m.label(m.list()[n].key) === w; }, [nth, want]);
const steps = (page) => on(page, (c) => c.undo.past.length);
const panel = (page) => page.locator('.dock-right .dock-settings');
const title = (page, want) => until(page, (w) => { const e = document.querySelector('.dock-right .dock-settings'); return e && !e.hidden && e.querySelector('.dock-name').textContent === w; }, want);
const settings = (page, nth) => on(page, (_c, m, n) => window.__chartwick.commands.run('indicator.settings', { ids: [m.list()[n].key] }), nth);

export default async function (t) {
  const page = await t.open();
  await start(page, 'US:AAPL', '1D');
  for (const [i, [id, name]] of [['lib:ema', 'EMA'], ['lib:rsi', 'Relative Strength Index'], ['lib:bollinger', 'Bollinger Bands']].entries()) {
    await run(page, 'indicator.add', { id, name });
    await settled(page, i + 1);
  }

  await t.step('the pin keeps the settings open at the right, with what was typed so far', async () => {
    await settings(page, 0);
    await page.waitForSelector('.settings-dialog [data-settings="dock"]');
    await t.shot(page, 'dialog');
    await page.locator('.settings-dialog input[type=number]').first().fill('21');
    await page.click('.settings-dialog [data-settings="dock"]');
    await title(page, 'EMA 21');
    t.equal(await page.locator('.dialog').count(), 0, 'dialogs');
    t.equal(await panel(page).locator('input[type=number]').first().inputValue(), '21', 'the length in the panel');
    await settled(page, 3);
    await t.shot(page, 'panel');
  });

  await t.step('each change is drawn at once, and all of them are one step', async () => {
    const before = await steps(page);
    const last = () => on(page, (_c, m) => m.result(m.list()[0].key).plots[0].values.at(-1));
    const seen = [await last()];
    for (const n of [30, 40, 50]) {
      await panel(page).locator('input[type=number]').first().fill(String(n));
      await page.keyboard.press('Enter');
      await named(page, 0, `EMA ${n}`);
      await settled(page, 3);
      seen.push(await last());
    }
    t.equal(new Set(seen).size, 4, `values of the average: ${seen}`);
    t.equal(await steps(page), before, 'steps after three more changes');
    await panel(page).locator('.tab[data-tab="visibility"]').click();
    await panel(page).locator('.tab[data-tab="inputs"]').click();
    await run(page, 'edit.undo');
    await title(page, 'EMA 9');
    t.equal(await panel(page).locator('input[type=number]').first().inputValue(), '9', 'the form after undo');
    await run(page, 'edit.redo');
    await title(page, 'EMA 50');
    t.equal(await panel(page).locator('input[type=number]').first().inputValue(), '50', 'the form after redo');
  });

  await t.step('another indicator chosen on the chart shows its settings', async () => {
    await page.locator('.legend-row:not(.legend-main) .legend-title', { hasText: 'RSI' }).click();
    await title(page, 'RSI 14');
    await panel(page).locator('.tab[data-tab="style"]').click();
    await page.locator('.legend-row:not(.legend-main) .legend-title', { hasText: 'BB' }).click();
    await title(page, 'BB 20 2');
    t.equal(await panel(page).locator('.tab.active').getAttribute('data-tab'), 'style', 'the open tab');
    await t.shot(page, 'style');
    // The name in the head is a menu of the others.
    await panel(page).locator('.panel-title').click();
    t.equal((await page.locator('.menu .menu-label').allTextContents()).join(' | '), 'EMA 50 | RSI 14 | BB 20 2', 'the menu of the head');
    await page.locator('.menu .menu-item', { hasText: 'EMA 50' }).click();
    await title(page, 'EMA 50');
    await panel(page).locator('.panel-title').click();
    await page.locator('.menu .menu-item', { hasText: 'BB' }).click();
    await title(page, 'BB 20 2');
    // A click into the empty chart keeps what one is working on.
    await on(page, (_c, m) => m.select(null));
    await title(page, 'BB 20 2');
  });

  await t.step('a right click in the panel opens the menu of the indicator', async () => {
    const open = async () => { await panel(page).locator('.dialog-foot').click({ button: 'right', position: { x: 200, y: 20 } }); await page.waitForSelector('.menu-pop'); };
    const items = await readMenu(page, open);
    t.ok(items.length > 10 && items.some((i) => i.id === 'indicator.remove'), `entries: ${items.map((i) => i.id)}`);
    t.ok(!items.some((i) => i.id === 'indicator.settings'), 'the menu leads to where one is');
    const seen = { clicked: [], disabled: [], failures: [] };
    await clickEvery(t, page, 'panel of settings', open, chartChecks, seen, ['indicator.visible', 'indicator.scale', 'indicator.move', 'indicator.copy']);
    t.equal(seen.failures.join('; '), '', 'entries that failed');
    t.ok(seen.clicked.length >= 4, `clicked: ${seen.clicked}`);
    await title(page, 'BB 20 2');
  });

  await t.step('what is changed elsewhere is in the form, and a removed one leaves it', async () => {
    const key = await on(page, (_c, m) => m.list()[2].key);
    await run(page, 'indicator.visible', { ids: [key] });
    await until(page, () => document.querySelector('.dock-settings .form-row[data-key="visible"] input')?.checked === false);
    await run(page, 'edit.undo');
    await until(page, () => document.querySelector('.dock-settings .form-row[data-key="visible"] input')?.checked === true);
    await run(page, 'indicator.remove', { ids: [key] });
    await page.waitForSelector('.dock-settings [data-choose]');
    t.equal((await panel(page).locator('[data-choose]').allTextContents()).join(' | '), 'EMA 50 | RSI 14', 'what there is to choose from');
    await t.shot(page, 'choose');
    await panel(page).locator('[data-choose]').first().click();
    await title(page, 'EMA 50');
  });

  await t.step('the panel is remembered, and goes back to what was there before', async () => {
    await until(page, async () => (await (await fetch('/api/docs/layout?full=1')).text()).includes('50'));
    await page.reload();
    await ready(page);
    await settled(page, 2);
    await page.waitForSelector('.dock-settings [data-choose]');
    await run(page, 'panel.watchlist');
    await settings(page, 1);
    await title(page, 'RSI 14');
    await t.shot(page, 'again');
    await panel(page).locator('.panel-head button:visible').last().click();
    await until(page, () => window.__chartwick.panels.isOpen('watchlist'));
  });

  await t.step('light and in Chinese', async () => {
    const p = await t.open({ lang: 'zh-CN', theme: 'light' });
    await start(p, 'US:AAPL', '1D');
    await settled(p, 2);
    await settings(p, 1);
    await p.waitForSelector('.settings-dialog [data-settings="dock"]');
    await p.click('.settings-dialog [data-settings="dock"]');
    await title(p, 'RSI 14');
    await t.shot(p, 'light-zh');
    await p.close();
  });

  await t.step('the pin again makes it a dialog', async () => {
    await settings(page, 0);
    await title(page, 'EMA 50');
    await page.click('.dock-settings [data-settings="undock"]');
    await page.waitForSelector('.settings-dialog');
    t.equal(await page.locator('[data-panel-button="indicatorSettings"]').count(), 0, 'buttons of the panel');
    t.equal(await page.locator('.settings-dialog input[type=number]').first().inputValue(), '50', 'the length');
    await page.keyboard.press('Escape');
    t.equal(await label(page, 0), 'EMA 50', 'after Escape');
  });

  await t.step('on a phone it stays a sheet', async () => {
    const p = await t.open({ viewport: PHONE, touch: true });
    await p.evaluate(() => localStorage.setItem('chartwick.indicatorSettings', 'panel'));
    await p.reload();
    await ready(p);
    await settled(p, 2);
    await settings(p, 0);
    await p.waitForSelector('.settings-dialog');
    t.equal(await p.locator('[data-settings]').count(), 0, 'pins on a phone');
    t.equal(await p.locator('.dock-settings').count(), 0, 'panels on a phone');
    await t.shot(p, 'phone');
    await p.close();
  });
}

import { PASSWORD, PHONE, ready } from '../lib.mjs';
import { closeMenus } from '../menus.mjs';

const run = (page, id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
const closed = (page) => page.waitForSelector('.dialog', { state: 'detached' });
const names = (page) => page.evaluate(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().map((i) => m.title(i.key)); });

/** Object tree, Pine editor, dialogs and typing, in both languages and on the phone. */
export default async function (t) {
  const page = await t.open();
  await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:TEST'));
  await ready(page);

  await t.step('indicator catalogue: search, add, favourite', async () => {
    await page.click('.topbar [data-command="indicator.add"]');
    await page.waitForSelector('.ind-row');
    await t.shot(page, 'catalogue');
    await page.keyboard.type('相对强弱');
    await page.waitForFunction(() => document.querySelector('.ind-row')?.dataset.id === 'lib:rsi');
    await page.keyboard.press('Enter');
    // It stays for the next one, with the text to type over.
    await page.waitForSelector('.ind-row[data-id="lib:rsi"] .ind-added');
    t.equal(await page.evaluate(() => { const e = document.activeElement; return [e.matches('.ind-dialog .search-input'), e.selectionStart, e.selectionEnd]; }), [true, 0, 4], 'the text is chosen');
    await page.fill('.ind-dialog .search-input', 'macd');
    await page.click('.ind-row[data-id="lib:macd"] .icon-btn');
    await page.waitForFunction(() => window.__chartwick.store.get().prefs.indicatorFavorites?.includes('lib:macd'));
    await page.click('.ind-row[data-id="lib:macd"] .ind-row-text');
    await page.waitForSelector('.ind-row[data-id="lib:macd"] .ind-added');
    await page.keyboard.press('Escape');
    await closed(page);
    await run(page, 'indicator.add');
    await page.waitForSelector('.ind-row');
    t.equal(await page.locator('.ind-cat').first().textContent(), 'Favorites', 'first category');
    await page.keyboard.press('Escape');
    await closed(page);
    t.equal((await names(page)).length, 2, 'indicators on the chart');
  });

  await t.step('object tree', async () => {
    await page.click('[data-panel-button="objects"]');
    await page.waitForFunction(() => document.querySelectorAll('.tree-row').length === 3);
    const row = page.locator('.tree-row[data-object="ind-1"]');
    await row.click();
    await page.waitForSelector('.tree-row.selected[data-object="ind-1"]');
    await row.hover();
    await row.locator('[data-command="indicator.visible"]').click();
    await page.waitForSelector('.tree-row.off[data-object="ind-1"]');
    await t.shot(page, 'objects');
    await run(page, 'edit.undo');
    await page.waitForSelector('.tree-row.off', { state: 'detached' });
    await row.dblclick();
    await page.waitForSelector('.dialog');
    await page.keyboard.press('Escape');
    await closed(page);
    await row.click({ button: 'right' });
    await page.waitForSelector('.menu-pop [data-item="indicator.settings"]');
    await page.click('.menu-pop [data-item="indicator.remove"]');
    await page.waitForFunction(() => document.querySelectorAll('.tree-row').length === 2);
    await run(page, 'edit.undo');
    await page.waitForFunction(() => document.querySelectorAll('.tree-row').length === 3);
    await page.locator('.tree-row[data-object="main"]').click({ button: 'right' });
    await page.click('.menu-pop [data-item="chart.series.hide"]');
    await page.waitForFunction(() => !window.__chartwick.chart().mainSeries().options().visible);
    await run(page, 'chart.series.hide');
    await page.click('[data-panel-button="watchlist"]');
  });

  await t.step('indicator settings: inputs, style, cancel, OK, undo', async () => {
    const len = () => page.evaluate(() => window.__chartwick.chart().plugin('indicators').get('ind-1').inputs ?? {});
    await run(page, 'indicator.settings', { ids: ['ind-1'] });
    const field = page.locator('.dialog .field.number').first();
    const old = await field.inputValue();
    await field.fill('33');
    await field.press('Tab');
    await t.shot(page, 'indicator-settings');
    await page.click('.dialog .dialog-foot .btn:has-text("Cancel")');
    await closed(page);
    t.ok(!Object.values(await len()).includes(33), 'cancel keeps the change');
    await run(page, 'indicator.settings', { ids: ['ind-1'] });
    await page.locator('.dialog .field.number').first().fill('33');
    await page.locator('.dialog .field.number').first().press('Tab');
    await page.click('.dialog .btn.primary');
    await closed(page);
    t.ok(Object.values(await len()).includes(33), 'OK does not store the input');
    await run(page, 'edit.undo');
    await page.waitForFunction(() => !Object.values(window.__chartwick.chart().plugin('indicators').get('ind-1').inputs ?? {}).includes(33));
    t.ok(old !== '33');
  });

  await t.step('Pine editor: run, error line, save, on the chart, delete', async () => {
    // A script with an error, and later a wrong password.
    t.expected.push(/status of 40[0-9]/);
    const write = (text) => page.evaluate((s) => window.__chartwick.pine().reset(s, 'Mine'), text);
    await page.click('.bottom-tabs [data-panel-button="pine"]');
    await page.waitForSelector('.pine-text .cm-content');
    await write('//@version=6\nindicator("Mine", overlay=true)\nplot(close +)\n');
    await page.locator('.pine-text .cm-content').press('Control+Enter');
    await page.waitForSelector('.pine-status.error');
    await page.waitForSelector('.cm-lint-marker-error');
    await write('//@version=6\nindicator("Mine", overlay=true)\nplot(ta.sma(close, 5), "Avg", color=color.orange)\n');
    await page.click('.pine-bar [data-command="pine.run"]');
    await page.waitForSelector('.pine-status.ok');
    await page.locator('.pine-text .cm-content').press('Control+s');
    await page.fill('.dialog input', 'My average');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /My average/.test(document.querySelector('.pine-status.ok')?.textContent ?? ''));
    await page.waitForFunction(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().some((i) => m.title(i.key).includes('My average') || m.title(i.key).includes('Mine')); });
    await t.shot(page, 'pine-saved');
    await page.click('.pine-name');
    await page.click('.menu-pop [data-item="pine.delete"]');
    await page.click('.dialog .btn.danger');
    await page.waitForFunction(() => window.__chartwick.pine().script.id === null);
    await page.click('.bottom-tabs [data-panel-button="pine"]');
  });

  await t.step('chart settings: every tab, preview, cancel', async () => {
    await page.click('.topbar [data-command="chart.settings"]');
    const tabs = page.locator('.dialog [role="tab"]');
    await tabs.first().waitFor();
    const n = await tabs.count();
    t.ok(n >= 5, `${n} tabs`);
    for (let i = 0; i < n; i++) {
      await tabs.nth(i).click();
      t.ok((await page.locator('.settings-pane .form-row, .settings-pane label').count()) > 0, `tab ${i} is empty`);
      await t.shot(page, `settings-${i}`);
    }
    const before = await page.evaluate(() => JSON.stringify(window.__chartwick.chart().settings.get()));
    await tabs.first().click();
    await page.locator('.settings-pane .check').first().click();
    await page.waitForFunction((b) => JSON.stringify(window.__chartwick.chart().settings.get()) !== b, before);
    await page.click('.dialog .btn:has-text("Cancel")');
    await closed(page);
    t.equal(await page.evaluate(() => JSON.stringify(window.__chartwick.chart().settings.get())), before, 'settings after cancel');
  });

  await t.step('go to a date and a range', async () => {
    await page.locator('.chart-canvas').first().click({ position: { x: 300, y: 300 } });
    await page.keyboard.press('Alt+g');
    const field = page.locator('.dialog input:not([disabled])').first();
    const long = (await field.getAttribute('type')) === 'datetime-local';
    const day = await page.evaluate(() => { const b = window.__chartwick.chart().data.bars; return new Date(b[Math.floor(b.length / 3)].time * 1000).toISOString().slice(0, 10); });
    await field.fill(long ? `${day}T10:00` : day);
    await page.keyboard.press('Enter');
    await closed(page);
    await page.waitForFunction((d) => { const v = window.__chartwick.chart().visibleTimeRange(); const s = Date.parse(d) / 1000; return v.from - 86400 <= s && s <= v.to + 86400; }, day);
    await run(page, 'chart.reset');
  });

  await t.step('typing on the chart: symbol, interval; search, palette, shortcuts', async () => {
    const chart = () => page.locator('.chart-canvas').first().click({ position: { x: 300, y: 300 } });
    await chart();
    await page.keyboard.type('msft');
    await page.waitForSelector('.search-row[data-symbol="US:MSFT"]');
    t.equal(await page.locator('.search-dialog').count(), 1, 'search boxes');
    await t.shot(page, 'search');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__chartwick.chart().symbol === 'US:MSFT');
    await ready(page);
    await chart();
    await page.keyboard.type('45');
    await page.waitForFunction(() => document.querySelector('.interval-hint')?.textContent === '45m');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__chartwick.chart().tf === '45m');
    await ready(page);
    await page.keyboard.press('Control+k');
    await page.waitForSelector('.command-row');
    await page.keyboard.type('hollow');
    await page.waitForFunction(() => document.querySelector('.command-row')?.dataset.command === 'chart.type.hollow');
    await t.shot(page, 'palette');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__chartwick.chart().type === 'hollow');
    await chart();
    await page.keyboard.press('?');
    await page.waitForSelector('.key-row');
    await t.shot(page, 'shortcuts');
    await page.keyboard.press('Escape');
    await closed(page);
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => window.__chartwick.chart().type === 'candles');
  });

  await t.step('password dialog refuses a wrong password', async () => {
    await run(page, 'account.password');
    const f = page.locator('.dialog input');
    await f.nth(0).fill('not the password');
    await f.nth(1).fill('another-password-2');
    await f.nth(2).fill('another-password-2');
    await page.click('.dialog .btn.primary');
    await page.waitForSelector('.dialog .form-error:not([hidden])');
    await t.shot(page, 'password');
    await page.keyboard.press('Escape');
    await closed(page);
  });

  await t.step('Chinese', async () => {
    await run(page, 'app.lang.zh');
    await page.waitForFunction(() => document.documentElement.lang === 'zh-CN');
    await ready(page);
    await page.waitForFunction(() => /[一-鿿]/.test(document.querySelector('.legend-row[data-row^="ind-"] .legend-title')?.textContent ?? ''));
    await run(page, 'indicator.add');
    await page.waitForSelector('.ind-row');
    await page.keyboard.type('bollinger');
    await page.waitForFunction(() => /布林/.test(document.querySelector('.ind-row-name')?.textContent ?? ''));
    await t.shot(page, 'zh-catalogue');
    await page.keyboard.press('Escape');
    await closed(page);
    await page.locator('.legend-main .legend-title').click({ button: 'right' });
    await page.waitForSelector('.menu-pop');
    await t.shot(page, 'zh-menu');
    const english = await page.locator('.menu-pop .menu-label').evaluateAll((l) => l.map((e) => e.textContent).filter((x) => !/[一-鿿]/.test(x)));
    t.equal(english, [], 'entries without Chinese');
    await closeMenus(page);
  });

  await t.step('the phone: panels, search, indicators', async () => {
    await page.context().close();
    const p = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN' });
    await t.shot(p, 'phone-zh');
    const logo = await p.evaluate(() => { const r = document.querySelector('#tv-attr-logo')?.getBoundingClientRect(); return r && [r.width, r.height]; });
    t.ok(logo && logo[0] > 8 && logo[0] < 30, `the logo is ${logo}`);
    await p.locator('.symbol-btn').tap();
    await p.waitForSelector('.search-dialog');
    await t.shot(p, 'phone-search');
    await p.keyboard.press('Escape');
    await closed(p);
    for (const id of ['watchlist', 'objects', 'pine']) {
      await p.locator(`[data-panel-button="${id}"]:visible`).first().tap();
      await p.waitForSelector(`.panel[data-panel="${id}"]:not([hidden])`);
      await p.waitForTimeout(400);
      await t.shot(p, `phone-${id}`);
      const wide = await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      t.ok(!wide, `${id} is wider than the phone`);
      await run(p, `panel.${id}`);
    }
    t.ok(PASSWORD.length > 0);
  });
}

import { closeDialog, openSettings, setField } from '../chart.mjs';
import { PHONE, ready, until } from '../lib.mjs';
import { run } from '../checks-panels.mjs';

export const serverArgs = ['-tick', '0'];

/** Small things: each was in the way once. */
export default async function (t) {
  const page = await t.open();
  await ready(page);

  await t.step('Shift+B with order hotkeys off: said once where they are switched on', async () => {
    await page.mouse.move(500, 400);
    await page.keyboard.press('Shift+B');
    await page.waitForSelector('.toast:has-text("Order hotkeys are off")');
    await page.waitForSelector('.search-dialog');
    await t.shot(page, 'hint');
    await page.click('.toast-action');
    await page.waitForFunction(() => window.__chartwick.commands.get('paper.hotkeys').checked());
    await run(page, 'paper.hotkeys');
    while ((await page.locator('.dialog').count()) > 0) await page.keyboard.press('Escape');
    await page.keyboard.press('Shift+B');
    await page.waitForSelector('.search-dialog');
    t.equal(await page.locator('.toast:has-text("Order hotkeys are off")').count(), 0, 'a second time');
    await page.keyboard.press('Escape');
  });

  await t.step('a template of indicators can remember symbol and interval', async () => {
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:NVDA'));
    await ready(page);
    await run(page, 'indicator.add', { id: 'lib:rsi', name: 'RSI' });
    await run(page, 'indicator.template.save');
    await page.fill('.dialog input.text', 'With all');
    await page.locator('.dialog .check-row').first().click();
    await page.locator('.dialog .check-row').nth(1).click();
    await t.shot(page, 'template');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.toast:has-text("With all")');
    const tf = await page.evaluate(() => window.__chartwick.chart().tf);
    await run(page, 'indicator.removeAll');
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:MSFT'));
    await run(page, 'chart.interval', { tf: tf === '1D' ? '1h' : '1D' });
    await ready(page);
    const id = await page.evaluate(async () => (await (await fetch('/api/docs/indicator_template?full=1')).json()).docs[0].id);
    await run(page, 'indicator.template.apply', { id });
    await page.waitForFunction((x) => { const c = window.__chartwick.chart(); return c.symbol === 'US:NVDA' && c.tf === x && c.snapshot().indicators.length === 1; }, tf);
  });

  await t.step('layouts: tips in words, all in view', async () => {
    await page.click('.topbar [data-part="arrangement"]');
    await page.waitForSelector('.arrangement-grid');
    const names = await page.locator('.arrangement').evaluateAll((l) => l.map((e) => e.getAttribute('aria-label')));
    t.equal(names[0], 'One chart', 'the first');
    t.ok(names.includes('4 charts, 2 × 2'), names.join(' | '));
    t.ok(!names.some((x) => x.includes('(')), 'names of the program');
    t.ok(await page.locator('.arrangement-grid').evaluate((e) => e.scrollHeight <= e.clientHeight + 1 && e.scrollWidth <= e.clientWidth + 1), 'has to be scrolled');
    await t.shot(page, 'arrangements');
    await page.keyboard.press('Escape');
  });

  await t.step('the settings of the chart lead to those of the alerts', async () => {
    await run(page, 'chart.settings', { tab: 'alerts' });
    await page.waitForSelector('.dialog [data-open="alert.settings"]');
    await t.shot(page, 'settings');
    await page.click('.dialog [data-open="alert.settings"]');
    await page.waitForSelector('.alert-settings');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.dialog'));
  });

  await t.step('the page of events asks for notices of news: an alert, made and taken back', async () => {
    const stories = () => page.evaluate(async () => { const r = await (await fetch('/api/alerts')).json(); return (r.alerts ?? r).filter((x) => x.conditions?.[0]?.left?.event?.kind === 'story').length; });
    await run(page, 'chart.settings', { tab: 'events' });
    const box = page.locator('.dialog [data-open="news.notify"] input');
    await box.waitFor();
    await t.shot(page, 'settings-events');
    t.equal([await box.isChecked(), await stories()], [false, 0], 'at first');
    await box.check();
    await until(page, async () => { const r = await (await fetch('/api/alerts')).json(); return (r.alerts ?? r).some((x) => x.conditions?.[0]?.left?.event?.kind === 'story'); });
    await page.keyboard.press('Escape');
    await run(page, 'chart.settings', { tab: 'events' });
    await box.waitFor();
    t.equal(await box.isChecked(), true, 'when opened again');
    await box.uncheck();
    await until(page, async () => { const r = await (await fetch('/api/alerts')).json(); return !(r.alerts ?? r).some((x) => x.conditions?.[0]?.left?.event?.kind === 'story'); });
    await page.keyboard.press('Escape');
  });
  await t.step('the hours of a share are among its settings', async () => {
    await page.evaluate(() => { window.__chartwick.workspace.setSymbol('US:NVDA'); window.__chartwick.workspace.setInterval('15m'); });
    await ready(page);
    await page.waitForFunction(() => window.__chartwick.chart().info?.sessions?.length === 2);
    const session = () => page.evaluate(() => window.__chartwick.chart().session ?? null);
    await openSettings(page, 'symbol');
    await setField(page, 'series.session', 'eth');
    await page.waitForFunction(() => window.__chartwick.chart().session === 'eth');
    await t.shot(page, 'settings-hours');
    await closeDialog(page, 'Cancel');
    t.equal(await session(), null, 'after Cancel');
    await openSettings(page, 'symbol');
    await setField(page, 'series.session', 'eth');
    await closeDialog(page);
    t.equal(await session(), 'eth', 'after OK');
    await run(page, 'edit.undo');
    t.equal(await session(), null, 'undone');
  });
  await page.context().close();

  await t.step('phone: the five tabs of paper trading fit', async () => {
    const p = await t.open({ viewport: PHONE, touch: true });
    await ready(p);
    await p.evaluate(() => window.__chartwick.panels.open('paper'));
    await p.waitForSelector('.paper-tabs .tab');
    await t.shot(p, 'phone-tabs');
    t.ok(await p.locator('.paper-tabs').evaluate((e) => e.scrollWidth <= e.clientWidth), 'a tab is cut off');
  });
}

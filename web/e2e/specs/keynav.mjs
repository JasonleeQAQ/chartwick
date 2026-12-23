import { DESKTOP, ready } from '../lib.mjs';

export const serverArgs = ['-tick', '0'];

/** Alt+Z: the page used without a mouse. */
export default async function (t) {
  const page = await t.open({ viewport: DESKTOP });
  const key = (...keys) => keys.reduce((p, k) => p.then(() => page.keyboard.press(k)), Promise.resolve());
  /** What has the focus: the area, and what the button is. */
  const at = () => page.evaluate(() => {
    const el = document.activeElement;
    const area = el.closest('.topbar, .left-bar, .workspace, .chart-strip, .dock-bottom, .dock-right, .rail, .statusbar, .menu-pop, .popover, .dialog')?.className.split(' ')[0] ?? el.tagName;
    return { area, what: el.dataset.command ?? el.dataset.open ?? el.dataset.tf ?? el.dataset.item ?? el.dataset.panelButton ?? el.className };
  });
  const on = () => page.evaluate(() => document.documentElement.classList.contains('key-nav'));
  const settled = () => page.waitForTimeout(80);

  await t.step('Alt+Z begins at the top bar, arrows go from button to button', async () => {
    await key('Alt+z');
    t.ok(await on(), 'it is on');
    t.equal(await at(), { area: 'topbar', what: 'symbol.search' }, 'first');
    await key('ArrowRight');
    const second = await at();
    await key('ArrowRight', 'ArrowLeft');
    t.equal(await at(), second, 'there and back');
    await key('End');
    t.equal((await at()).what, 'account', 'last');
    await key('ArrowRight');
    t.equal((await at()).what, 'symbol.search', 'round to the first');
    await t.shot(page, 'top');
    t.ok((await page.locator('.keynav-hint').innerText()).startsWith('Top bar'), 'the hint names the area');
  });

  await t.step('a menu opens with Enter, has the focus, and gives it back', async () => {
    await key('End', 'Enter');
    await page.waitForSelector('.menu-pop');
    await settled();
    t.equal((await at()).area, 'popover', 'in the menu');
    await key('ArrowDown', 'ArrowDown', 'Escape');
    await settled();
    t.equal(await at(), { area: 'topbar', what: 'account' }, 'back at its button');
    t.ok(await on(), 'still on');
    // A list that is no menu.
    await page.evaluate(() => document.querySelector('[data-open="arrangements"]').focus());
    await key('Enter');
    await page.waitForSelector('.arrangements');
    await settled();
    t.equal((await at()).area, 'popover', 'in the list');
    await key('ArrowRight', 'ArrowRight');
    t.equal(await page.evaluate(() => document.activeElement.dataset.grid), await page.evaluate(() => document.querySelectorAll('.arrangement')[2].dataset.grid), 'arrows go on there');
    await key('Escape');
    await settled();
    t.equal((await at()).what, 'arrangements', 'back again');
  });

  await t.step('Tab goes through the areas, and back to where one was', async () => {
    const seen = [];
    for (let i = 0; i < 12; i++) {
      await key('Tab');
      const { area } = await at();
      if (seen.at(-1) !== area) seen.push(area);
      if (area === 'dock-right' || area === 'dock') break;
    }
    t.equal(seen.slice(0, 2), ['left-bar', 'workspace'], `areas ${seen}`);
    await t.shot(page, 'panel');
    await page.evaluate(() => document.querySelector('.rail .panel-btn').focus());
    await key('Tab');
    t.equal((await at()).area, 'statusbar', 'after the panel buttons');
    await key('Tab');
    t.equal(await at(), { area: 'topbar', what: 'arrangements' }, 'where the top bar was left');
    await key('Shift+Tab');
    t.equal((await at()).area, 'statusbar', 'backwards');
  });

  await t.step('a tool is taken and an interval is chosen with the keys alone', async () => {
    await key('Tab', 'Home');
    for (let i = 0; i < 12 && (await at()).what !== '1h'; i++) await key('ArrowRight');
    await key('Enter');
    await page.waitForFunction(() => window.__chartwick.chart().tf === '1h');
    await ready(page);
    await settled();
    t.equal(await at(), { area: 'topbar', what: '1h' }, 'the button keeps the focus');
    await key('Tab', 'Home', 'ArrowDown');
    const tool = await page.evaluate(() => document.activeElement.closest('.left-bar') !== null);
    t.ok(tool, 'in the tools');
    await t.shot(page, 'tools');
  });

  await t.step('in the chart its own keys work; Escape ends it there', async () => {
    await key('Tab');
    t.equal(await at(), { area: 'workspace', what: 'chart-root' }, 'the chart');
    const range = () => page.evaluate(() => window.__chartwick.chart().lwc.timeScale().getVisibleLogicalRange().from);
    const before = await range();
    await key('ArrowLeft');
    await page.waitForFunction((x) => Math.abs(window.__chartwick.chart().lwc.timeScale().getVisibleLogicalRange().from - x) > 0.5, before);
    await key('Tab');
    await key('Escape');
    t.ok(!(await on()), 'off');
    t.equal((await at()).what, 'chart-root', 'the chart has the focus');
    t.equal(await page.locator('.keynav-hint').count(), 0, 'no hint');
    await key('Alt+z', 'Alt+z');
    t.ok(!(await on()), 'the same keys end it');
    await key('Alt+z');
    await page.mouse.click(600, 400);
    t.ok(!(await on()), 'so does the mouse');
  });

  await t.step('the menu key works on a button', async () => {
    await key('Alt+z');
    await page.evaluate(() => document.querySelector('.layout-btn').focus());
    await key('Shift+F10');
    await page.waitForSelector('.context-menu');
    t.ok((await page.locator('.context-menu').innerText()).includes('Copy'), 'the menu of the layout');
    await key('Escape', 'Escape');
  });
}

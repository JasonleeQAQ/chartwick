import { chartChecks } from '../checks.mjs';
import { PHONE } from '../lib.mjs';
import { clickEvery, closeMenus, longPress, menuOpen, rightClick, spot, touch } from '../menus.mjs';
import { prepare } from './contextmenu.mjs';
import { still } from './drawing.mjs';

export const serverArgs = ['-tick', '0'];

const run = (page, id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
const focusedItem = (page) => page.evaluate(() => { const e = document.activeElement; return e?.classList.contains('menu-item') ? (e.dataset.item ?? 'back') : null; });
const boxes = (page) => page.evaluate(() => Array.from(document.querySelectorAll('.menu-pop'), (e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; }));

/** Every entry of the chart's menus by a long press; the tablet has a spec of its own, since each takes minutes. */
export async function fingers(t, name, viewport) {
  const p = await t.open({ viewport, touch: true });
  await prepare(p);
  await run(p, 'chart.pageLeft');
  await still(p);
  const press = (target, id) => async () => longPress(p, await spot(p, target, id, true));

  await t.step(`${name}: what is no long press`, async () => {
    const at = await spot(p, 'chart.empty', undefined, true);
    await touch(p, at, 650, (send) => send('touchMove', [{ x: at.x + 14, y: at.y, id: 1 }]));
    t.ok(!(await menuOpen(p)), 'a moving finger opens the menu');
    await touch(p, at, 650, (send) => send('touchStart', [{ ...at, id: 1 }, { x: at.x + 60, y: at.y + 60, id: 2 }]));
    t.ok(!(await menuOpen(p)), 'two fingers open the menu');
    await touch(p, at, 120);
    t.ok(!(await menuOpen(p)), 'a tap opens the menu');
  });
  await t.step(`${name}: no click after a long press`, async () => {
    const before = await p.evaluate(() => window.__chartwick.chart().symbol);
    // On a phone it starts closed.
    await p.evaluate(() => window.__chartwick.panels.open('watchlist'));
    await p.waitForSelector('.wl-row');
    const row = await p.locator('.wl-row').nth(2).boundingBox();
    await longPress(p, { x: row.x + 40, y: row.y + row.height / 2 });
    await t.shot(p, `${name}-watch-row`);
    t.equal(await p.evaluate(() => window.__chartwick.chart().symbol), before, 'the row was opened as well');
    await closeMenus(p);
    // It lies over the chart on both.
    await p.evaluate(() => window.__chartwick.panels.close('right'));
  });
  const seen = { clicked: [], disabled: [], failures: [] };
  for (const target of ['chart.empty', 'chart.series', 'chart.priceAxis', 'chart.timeAxis', 'indicator', 'chart.pane']) {
    const id = target === 'indicator' ? 'ind-1' : target === 'chart.pane' ? await p.evaluate(() => window.__chartwick.chart().panes.ids()[1]) : undefined;
    // On both widths the panel that an entry opened lies over the chart.
    await p.evaluate(() => window.__chartwick.panels.close('right'));
    await press(target, id)();
    await t.shot(p, `${name}-${target}`);
    await closeMenus(p);
    await t.step(`${name}: ${target}`, () => clickEvery(t, p, `${name} ${target}`, press(target, id), chartChecks, seen));
  }
  t.save(`${name}.txt`, [...seen.clicked, '', 'Greyed out:', ...seen.disabled].join('\n'));
  console.log(`  ${name}: ${seen.clicked.length} entries tapped`);
  t.problems.push(...seen.failures);
  await p.context().close();
}

/** Menus without a mouse, at the edges of the screen, and the browser's own menu. */
export default async function (t) {
  const page = await t.open();
  await prepare(page);
  const inside = async (what, { width, height } = page.viewportSize()) => {
    for (const [l, top, r, b] of await boxes(page)) t.ok(l >= 0 && top >= 0 && r <= width && b <= height, `${what}: a menu leaves the screen (${[l, top, r, b]})`);
  };

  await t.step('the browser menu stays away, except in fields', async () => {
    await page.evaluate(() => {
      window.menus = [];
      window.addEventListener('contextmenu', (ev) => window.menus.push(ev.defaultPrevented));
    });
    const prevented = async (selector) => {
      await page.locator(selector).first().click({ button: 'right' });
      const last = await page.evaluate(() => window.menus.at(-1));
      await closeMenus(page);
      return last;
    };
    for (const s of ['.topbar', '.statusbar', '.rail', '.legend-main', '.wl-row', '.chart-canvas']) t.ok(await prevented(s), `the browser menu opens on ${s}`);
    await run(page, 'symbol.search');
    t.ok((await prevented('.search-dialog input')) === false, 'no browser menu in the search field');
    t.ok(await prevented('.dialog .dialog-head'), 'the browser menu opens on a dialog');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.dialog', { state: 'detached' });
  });

  await t.step('the four corners', async () => {
    const { width, height } = page.viewportSize();
    const box = await page.locator('.chart-canvas').first().boundingBox();
    const corners = {
      'top-left': [box.x + 3, box.y + 90],
      'top-right': [box.x + box.width - 90, box.y + 45],
      'bottom-left': [box.x + 3, box.y + box.height - 40],
      'bottom-right': [box.x + box.width - 5, box.y + box.height - 5],
    };
    for (const [name, [x, y]] of Object.entries(corners)) {
      await rightClick(page, { x, y });
      await inside(name);
      const sub = page.locator('.menu-pop .menu-item[aria-haspopup="menu"]').last();
      if (await sub.count()) {
        await sub.hover();
        await page.waitForFunction(() => document.querySelectorAll('.menu-pop').length === 2);
        await inside(`${name}, submenu`);
      }
      await t.shot(page, `corner-${name}`);
      await closeMenus(page);
    }
    await page.locator('.rail .panel-btn:visible').last().click({ button: 'right' });
    await inside('right edge of the window');
    await closeMenus(page);
    await page.setViewportSize({ width: 900, height: 420 });
    await rightClick(page, await spot(page, 'chart.empty'));
    await inside('a low window');
    t.ok(await page.evaluate(() => { const e = document.querySelector('.menu-pop'); return [e, ...e.querySelectorAll('.menu')].some((x) => x.scrollHeight > x.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(x).overflowY)); }), 'a menu higher than the window does not scroll');
    await t.shot(page, 'low-window');
    await closeMenus(page);
    await page.setViewportSize({ width, height });
  });

  await t.step('what closes a menu', async () => {
    const open = async () => rightClick(page, await spot(page, 'chart.empty'));
    const closed = async (what) => {
      await page.waitForFunction(() => !document.querySelector('.menu-pop'), undefined, { timeout: 1500 }).catch(() => { throw new Error(`${what} leaves the menu open`); });
    };
    await open();
    await page.keyboard.press('Escape');
    await closed('Escape');
    await open();
    await page.mouse.click(300, 20);
    await closed('a press outside');
    await open();
    await page.mouse.move(200, 500);
    await page.mouse.wheel(0, 100);
    await closed('the wheel');
    await open();
    await page.setViewportSize({ width: 1400, height: 880 });
    await closed('a new window size');
    await page.setViewportSize({ width: 1440, height: 900 });
    await open();
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await closed('another window');
    await open();
    await page.keyboard.press('End');
    await page.keyboard.type('look of');
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelectorAll('.menu-pop').length === 2);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelectorAll('.menu-pop').length === 1);
    await page.keyboard.press('Escape');
    await closed('Escape in a submenu, twice');
    // Resting on an entry opens its submenu; the click that often follows must not take it away.
    await open();
    const more = page.locator('.menu-pop .menu-item[aria-haspopup="menu"]').first();
    await more.hover();
    await page.waitForFunction(() => document.querySelectorAll('.menu-pop').length === 2);
    await more.click();
    await page.waitForTimeout(300);
    t.equal((await boxes(page)).length, 2, 'menu and submenu after a click on the entry');
    await closeMenus(page);
    // Another right click moves the menu, Shift leaves the browser its own.
    await open();
    await page.locator('.wl-row').nth(3).click({ button: 'right' });
    await page.waitForSelector('.menu-pop [data-item="watchlist.open"]');
    t.equal((await boxes(page)).length, 1, 'open menus');
    await closeMenus(page);
    const p = await spot(page, 'chart.empty');
    await page.keyboard.down('Shift');
    await page.mouse.click(p.x, p.y, { button: 'right' });
    await page.keyboard.up('Shift');
    t.ok(!(await menuOpen(page)) && !(await page.evaluate(() => window.menus.at(-1))), 'Shift + right click does not leave the browser its menu');
  });

  await t.step('keyboard only', async () => {
    await page.locator('.chart-canvas').first().click({ position: { x: 300, y: 300 } });
    await page.keyboard.press('Shift+F10');
    await page.waitForSelector('.menu-pop');
    const first = await focusedItem(page);
    t.equal(first, await page.evaluate(() => document.querySelector('.menu-pop .menu-item:not(:disabled)').dataset.item), 'entry with the focus');
    await page.keyboard.press('ArrowDown');
    t.ok((await focusedItem(page)) !== first, 'arrow down does not move');
    await page.keyboard.press('End');
    t.equal(await focusedItem(page), 'menu.more', 'End');
    await page.keyboard.press('Home');
    t.equal(await focusedItem(page), first, 'Home');
    const levels = (n) => page.waitForFunction((k) => document.querySelectorAll('.menu-pop').length === k, n);
    await page.keyboard.type('look of');
    await page.keyboard.press('ArrowRight');
    await levels(2);
    t.equal(await focusedItem(page), 'menu.chartType', 'the submenu has no focus');
    await page.keyboard.press('ArrowRight');
    await levels(3);
    t.ok(/^chart\.type\./.test(await focusedItem(page)), 'the third level has no focus');
    await page.keyboard.press('ArrowLeft');
    await levels(2);
    await page.keyboard.press('ArrowRight');
    await levels(3);
    await page.keyboard.type('area');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__chartwick.chart().type === 'area' && !document.querySelector('.menu-pop'));
    await run(page, 'edit.undo');
    await page.keyboard.press('ContextMenu');
    await page.waitForSelector('.menu-pop');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.menu-pop', { state: 'detached' });
    await page.locator('.wl-row').first().focus();
    await page.keyboard.press('Shift+F10');
    await page.waitForSelector('.menu-pop [data-item="watchlist.open"]');
    await page.keyboard.press('Escape');
    t.ok(await page.evaluate(() => document.activeElement.classList.contains('wl-row')), 'the focus does not come back');
  });

  // Both would show the same layout and follow each other's changes.
  await page.context().close();
  await fingers(t, 'phone', PHONE);
}

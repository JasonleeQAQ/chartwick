import { checks, plain, run, serverHelpers } from '../checks-panels.mjs';
import { until } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, copies } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const calm = (page) => page.waitForFunction(() => document.querySelector('.mk-grid:not(.busy) .mk-row'));
const calmHeat = async (page) => {
  await page.waitForFunction(() => document.querySelector('.heat-canvas') && !document.querySelector('.heat-area.busy') && document.querySelector('.heat-canvas').getAttribute('aria-label'));
  await page.waitForTimeout(80);
};
const pref = (page, name) => page.evaluate((n) => window.__chartwick.store.get().prefs[`markets.${n}`], name);
const heads = () => Array.from(document.querySelectorAll('.mk-head [data-col]'), (x) => x.dataset.col);
const row = (n) => `.mk-row[aria-rowindex="${n + 2}"]`;

/** Screens and their keys, columns moved by the mouse, several rows at once, the result as a heatmap, how often it asks again */
export default async function (t) {
  const page = await t.open();
  await serverHelpers(page);
  await run(page, 'markets.screener');
  await until(page, async () => (await (await fetch('/api/markets/stocks?limit=1')).json()).state === 'ok', undefined, { timeout: 60_000 });
  await page.click('.mk-top [data-tip="Load again"]');
  await calm(page);

  await t.step('keys: a condition, the screens, a new one', async () => {
    await page.focus('.mk-grid');
    await page.keyboard.press('Shift+F');
    await page.click('.menu-item:has-text("Price")');
    await page.waitForSelector('.mk-cond');
    await page.click('.mk-choices .btn >> nth=0');
    await page.waitForSelector('[data-cond="price"]');
    await page.focus('.mk-grid');
    await page.keyboard.press('Shift+N');
    await page.waitForSelector('[data-cond="price"]', { state: 'detached' });
    for (const name of ['Top gainers', 'Gap up']) {
      await page.focus('.mk-grid');
      await page.keyboard.press('.');
      await page.click(`.menu-item:has-text("${name}") >> nth=-1`);
    }
    await page.focus('.mk-grid');
    await page.keyboard.press('.');
    await page.waitForSelector('.menu-pop:has-text("Last opened")');
    t.equal(await pref(page, 'recent'), ['preset:gapUp', 'preset:gainers'], 'the last ones, the newest first');
    await t.shot(page, 'recent');
    await page.click('.menu-item:has-text("Save screen as")');
    await page.fill('.dialog input', 'Mine');
    await page.keyboard.press('Enter');
    await until(page, async () => (await fetch('/api/docs/screener?full=1').then((r) => r.text(), () => '')).includes('"Mine"'));
    await page.click('[data-pill="screens"]');
    await page.hover('.menu-item:has-text("Mine")');
    await page.click('.menu-pop [aria-label="Make a copy"]');
    await until(page, async () => (await fetch('/api/docs/screener?full=1').then((r) => r.text(), () => '')).includes('Mine (2)'));
    await closeMenus(page);
    await page.click('[data-pill="screens"]');
    await page.click('.menu-item:has-text("Forget the last opened")');
    t.equal(await pref(page, 'recent'), [], 'forgotten');
    await run(page, 'markets.newScreen');
    await calm(page);
  });

  await t.step('a column is moved with the mouse', async () => {
    const before = await page.evaluate(heads);
    const box = async (col) => page.locator(`.mk-head [data-col="${col}"]`).boundingBox();
    const [a, b] = [await box('cap'), await box('price')];
    await page.mouse.move(a.x + a.width / 2, a.y + 16);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + 40, b.y + 16, { steps: 8 });
    await page.mouse.move(b.x + 10, b.y + 16, { steps: 4 });
    await page.waitForSelector('.mk-drop:not([hidden])');
    await t.shot(page, 'drag');
    await page.mouse.up();
    await page.waitForFunction(() => document.querySelectorAll('.mk-head [data-col]')[1].dataset.col === 'cap');
    t.equal(await page.evaluate(heads), ['symbol', 'cap', ...before.filter((c) => c !== 'cap' && c !== 'symbol')], 'the others keep their order');
    t.equal((await pref(page, 'screen')).sort, 'cap', 'the order of the rows stays');
    // Escape gives up; a click still sorts.
    const c = await box('pct');
    await page.mouse.move(c.x + c.width / 2, c.y + 16);
    await page.mouse.down();
    await page.mouse.move(b.x + 10, b.y + 16, { steps: 4 });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    t.equal((await page.evaluate(heads))[1], 'cap', 'given up');
    t.ok(await page.locator('.mk-page').count(), 'and the page is still there');
    await run(page, 'markets.newScreen');
    await calm(page);
    await page.click('.mk-head [data-col="pct"] .mk-sort');
    await calm(page);
    t.equal((await pref(page, 'screen')).sort, 'pct', 'a click sorts');
    await run(page, 'markets.newScreen');
    await calm(page);
  });

  const symbols = () => page.evaluate(() => Array.from(document.querySelectorAll('.mk-row.picked'), (r) => [Number(r.getAttribute('aria-rowindex')), r.dataset.symbol]).sort((a, b) => a[0] - b[0]).map((x) => x[1]));
  const pickThree = async () => {
    await page.click(row(1));
    await page.click(row(3), { modifiers: ['Shift'] });
  };
  await t.step('several rows', async () => {
    await pickThree();
    t.equal((await symbols()).length, 3, 'with Shift, from one to the other');
    await page.click(row(5), { modifiers: ['Control'] });
    t.equal((await symbols()).length, 4, 'one more with Ctrl');
    await page.click(row(2), { modifiers: ['Control'] });
    t.equal((await symbols()).length, 3, 'one less');
    await page.click(row(3), { button: 'right' });
    await page.waitForSelector('.menu-pop:has-text("Copy symbols")');
    await t.shot(page, 'menu-rows');
    await closeMenus(page);
    await page.focus('.mk-grid');
    await page.keyboard.press('Escape');
    t.equal((await symbols()).length, 0, 'Escape lets them go');
    t.ok(await page.locator('.mk-page').count(), 'and leaves the page open');
  });
  const seen = { clicked: [], disabled: [], failures: [] };
  await page.evaluate(() => window.__chartwick.workspace.setSymbol('TVC:SPX'));
  await t.step('every entry: markets.stocks', () =>
    clickEvery(t, page, 'markets.stocks', async () => {
      if ((await symbols()).length !== 3) await pickThree();
      await page.click(row(2), { button: 'right' });
      await page.waitForSelector('.menu-pop');
    }, {
      ...checks,
      'markets.copySymbols': copies((text) => text.split('\n').length === 3 && text.startsWith('US:')),
      'markets.compareAll': plain(() => window.__chartwick.chart().plugin('compare').list().map((c) => c.symbol), {
        want: (_i, before, now) => now.length >= before.length + 2,
        after: async (p) => { await run(p, 'compare.removeAll'); await run(p, 'markets.screener'); await calm(p); },
      }),
    }, seen));

  const savedScreens = () => page.evaluate(async () => (await (await fetch('/api/docs/screener?full=1')).json()).docs.map((d) => [d.data.name, d.data.screen.where.map((w) => w.col).join()]).sort((a, b) => (a[0] < b[0] ? -1 : 1)));
  const nameOf = () => page.locator('[data-pill="screens"] .mk-pill-text').textContent();
  const key = async (k) => {
    await page.focus('.mk-grid');
    await page.keyboard.press(k);
  };
  const conditions = () => page.locator('.mk-bar [data-cond]').evaluateAll((l) => l.map((x) => x.dataset.cond));

  await t.step('Ctrl+S saves the open screen, Ctrl+Z and Ctrl+Y go through the changes, Shift+H puts the bar away', async () => {
    await run(page, 'markets.newScreen');
    t.equal(await nameOf(), 'Screens', 'no name yet');
    await run(page, 'markets.screen', { preset: 'nearHigh' });
    await page.waitForFunction(() => document.querySelector('[data-pill="screens"]').textContent.includes('Near the 52-week high'));
    // A ready-made one is not written over: it asks for a name.
    await key('Control+s');
    await page.fill('.dialog input', 'Ours');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('[data-pill="screens"] .mk-pill-text').textContent === 'Ours');
    await run(page, 'markets.reset');
    await page.waitForSelector('[data-pill="screens"].changed');
    await t.shot(page, 'screen-changed');
    await key('Control+z');
    await page.waitForSelector('[data-cond="fromHigh"]');
    t.equal(await page.locator('[data-pill="screens"].changed').count(), 0, 'as it was saved');
    await key('Control+y');
    await page.waitForSelector('[data-cond="fromHigh"]', { state: 'detached' });
    await key('Control+Shift+z');
    await key('Control+s');
    await page.waitForSelector('.toast:has-text("“Ours” is saved")');
    t.equal((await savedScreens()).find((x) => x[0] === 'Ours'), ['Ours', ''], 'without the condition');
    // The chart behind the page is left alone, also when there is nothing to undo.
    const chart = () => page.evaluate(() => JSON.stringify(window.__chartwick.workspace.snapshot().charts));
    const before = await chart();
    for (let i = 0; i < 60; i++) await key('Control+z');
    t.equal(await chart(), before, 'the chart');
    await key('Shift+H');
    await page.waitForSelector('.mk-bar', { state: 'hidden' });
    await key('Shift+H');
    await page.waitForSelector('.mk-bar', { state: 'visible' });
  });

  await t.step('every entry: the name of the screen', async () => {
    const own = async () => {
      const id = await page.evaluate(async () => (await (await fetch('/api/docs/screener?full=1')).json()).docs.find((d) => d.data.name === 'Ours')?.id);
      await run(page, 'markets.screen', { id });
      await run(page, 'markets.sort', { column: 'price' });
      await run(page, 'markets.sort', { column: 'pct' });
      await run(page, 'markets.undo');
      await page.waitForFunction(() => document.querySelector('[data-pill="screens"] .mk-pill-text').textContent === 'Ours');
    };
    const open = async () => {
      await page.click('[data-pill="screens"]', { button: 'right' });
      await page.waitForSelector('.menu-pop');
    };
    const typed = async (name) => {
      await page.waitForSelector('.dialog input');
      await page.fill('.dialog input', name);
      await page.keyboard.press('Enter');
      await page.waitForFunction((n) => document.querySelector('[data-pill="screens"] .mk-pill-text').textContent === n, name);
    };
    const again = { after: own };
    await own();
    await open();
    await t.shot(page, 'menu-screen');
    await closeMenus(page);
    await clickEvery(t, page, 'markets.screen', open, {
      ...checks,
      'markets.save': { after: async (p) => { await p.waitForSelector('.toast:has-text("is saved")'); await own(); } },
      'markets.saveScreen': { after: async () => { await typed('Another'); await own(); } },
      'markets.copyScreen': { after: async (p) => { await p.waitForFunction(() => /^Ours \(\d\)$/.test(document.querySelector('[data-pill="screens"] .mk-pill-text').textContent)); await own(); } },
      'markets.renameScreen': { after: async () => { await typed('Theirs'); await run(page, 'markets.renameScreen'); await typed('Ours'); await own(); } },
      'markets.newScreen': { after: async (p) => { await p.waitForFunction(() => document.querySelector('[data-pill="screens"] .mk-pill-text').textContent === 'Screens'); await own(); } },
      'markets.alertScreen': { after: async (p) => { await p.waitForSelector('.dialog input'); t.equal(await p.inputValue('.dialog input'), 'Ours', 'it is changed: saved first, under its name'); await p.keyboard.press('Enter'); await p.waitForSelector('.dialog [data-f="target"]'); await p.keyboard.press('Escape'); await p.waitForFunction(() => !document.querySelector('.dialog')); await own(); } },
      'markets.pin': plain(() => document.querySelectorAll('.mk-pins [data-pin]').length, { after: (p) => run(p, 'markets.pin') }),
      'markets.autoSave': plain(() => window.__chartwick.store.get().prefs['markets.autoSave'] ?? false, { after: (p) => run(p, 'markets.autoSave') }),
      'markets.undo': plain(() => window.__chartwick.store.get().prefs['markets.screen'], again),
      'markets.redo': plain(() => window.__chartwick.store.get().prefs['markets.screen'], again),
      'markets.export': { click: async (p, open2, item) => { const [file] = await Promise.all([p.waitForEvent('download'), clickItem(p, open2, item)]); t.ok(/^stocks-.*\.csv$/.test(file.suggestedFilename()), 'the file'); } },
      'markets.screen': plain(() => { const el = document.querySelector('[data-pill="screens"]'); return [el.textContent, el.classList.contains('changed')]; }, { radio: true, after: own }),
      'markets.deleteScreen': { after: async (p) => { await p.click('.dialog .btn:not(.danger):not(.icon-btn)'); } },
    }, seen);
    await run(page, 'markets.newScreen');
    await calm(page);
    t.equal(await conditions(), [], 'conditions left');
  });

  await t.step('how often it asks again', async () => {
    const button = '.mk-top [data-tip="Load again"]';
    await page.click(button, { button: 'right' });
    await t.shot(page, 'menu-refresh');
    await page.click('.menu-item:has-text("Only when asked")');
    t.equal(await page.evaluate(() => localStorage.getItem('chartwick.markets.every')), '0', 'kept on this device');
    await page.click(button, { button: 'right' });
    await page.click('.menu-item:has-text("Load again")');
    await calm(page);
    await page.click(button, { button: 'right' });
    await page.click('.menu-item:has-text("Every minute")');
  });

  await t.step('the conditions are put away and come back', async () => {
    await run(page, 'markets.bar');
    t.ok(!(await page.locator('.mk-bar').isVisible()), 'gone');
    await page.focus('.mk-grid');
    await page.keyboard.press('Shift+F');
    await page.waitForSelector('.menu-item:has-text("Market cap")');
    t.ok(await page.locator('.mk-bar').isVisible(), 'back with the key');
    await closeMenus(page);
  });

  await t.step('the result as a heatmap; what the tiles say', async () => {
    await page.click('[data-pill="sector"]');
    await page.click('.menu-item:has-text("Energy")');
    await closeMenus(page);
    await calm(page);
    const total = Number((await page.textContent('.mk-count')).match(/^[\d,]+/)[0].replace(',', ''));
    await page.click('.mk-bar [data-command="markets.asHeatmap"]');
    await calmHeat(page);
    t.ok(new RegExp(`of ${total} stocks`).test(await page.getAttribute('.heat-canvas', 'aria-label')), `the same ${total}`);
    await t.shot(page, 'heat-screen');
    await page.click('[data-pill="tiles"]');
    await page.click('.menu-item:has(.menu-label:text-is("Name"))');
    await page.click('.menu-item:has(.menu-label:text-is("Price"))');
    await t.shot(page, 'menu-tiles');
    await closeMenus(page);
    t.equal([(await pref(page, 'heat')).title, (await pref(page, 'heat')).value], ['name', 'price'], 'both are kept');
    await page.waitForTimeout(100);
    await t.shot(page, 'heat-names');
    await run(page, 'markets.heat', { title: 'none', value: 'size' });
    await calmHeat(page);
    await t.shot(page, 'heat-numbers');
    // Leading back it keeps the conditions the heatmap was made from.
    await run(page, 'markets.toScreener', {});
    await calm(page);
    t.equal((await pref(page, 'screen')).sectors, ['energy'], 'still only energy');
  });

  t.equal(seen.disabled, [], 'entries greyed out');
  t.equal(seen.failures, [], 'entries that do not work');
}

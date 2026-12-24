import { checks, plain, run, serverHelpers } from '../checks-panels.mjs';
import { PHONE, until } from '../lib.mjs';
import { clickEvery, closeMenus, copies, dialog, longPress } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const calm = (page) => page.waitForFunction(() => document.querySelector('.mk-grid:not(.busy) .mk-row'));
const daily = (page) => until(page, async () => { const r = await (await fetch('/api/markets/stocks?limit=1&cols=rsi')).json(); return r.state === 'ok' && r.technical.stocks > 1000 && !r.technical.left; }, undefined, { timeout: 300_000 });
const pref = (page, name) => page.evaluate((n) => window.__chartwick.store.get().prefs[`markets.${n}`], name);
const labels = (page) => page.locator('.find-row .menu-label').allTextContents();
const pinned = (page) => page.locator('.mk-pins [data-pin]').evaluateAll((l) => l.map((x) => x.textContent));
const SIDE = '[data-panel="scan"]';
const saved = (page, name) => page.evaluate(async (n) => (await (await fetch('/api/docs/screener?full=1')).json()).docs.find((d) => d.data.name === n)?.data.screen, name);

/** Conditions and columns found by words and typed as a whole, screens as buttons, saving by itself, the Pine screener beside the chart, the phone's head */
export default async function (t) {
  const page = await t.open();
  await serverHelpers(page);
  await run(page, 'markets.screener');
  await daily(page);
  await page.click('.mk-top [data-tip="Load again"]');
  await calm(page);
  const type = async (text) => {
    await page.focus('.mk-grid');
    await page.keyboard.press('Shift+F');
    await page.waitForSelector('.find-pop');
    await page.keyboard.type(text);
  };

  await t.step('by keyboard alone: whole conditions', async () => {
    await page.focus('.mk-grid');
    await page.keyboard.press('Shift+F');
    await page.waitForSelector('.find-pop');
    t.ok(await page.evaluate(() => document.activeElement.classList.contains('find-input')), 'the box has the keyboard');
    await t.shot(page, 'list');
    await page.keyboard.type('price > ema50');
    await page.waitForSelector('.find-row.active:has-text("Price > EMA 50")');
    await t.shot(page, 'typed');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-cond="price gt ema.50"]');
    for (const [text, key] of [['rsi < 60', 'rsi lt 60'], ['市值 > 100亿', 'cap gt 10000000000'], ['pe 5-60', 'pe']]) {
      await type(text);
      await page.keyboard.press('Enter');
      await page.waitForSelector(`[data-cond="${key}"]`);
    }
    await calm(page);
    const want = await page.evaluate(async () => (await (await fetch('/api/markets/stocks?limit=1&f=price:gt:ema.50&f=rsi:lt:60&f=cap:gt:10000000000&f=pe:5:60')).json()).total);
    await page.waitForFunction((n) => document.querySelector('.mk-count').textContent.startsWith(`${n.toLocaleString('en-US')} of`), want);
    t.ok(want > 0, 'something is found');
    await t.shot(page, 'conditions');
    await type('price > rsi');
    await page.waitForSelector('.find-none:has-text("cannot be asked")');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.find-pop', { state: 'detached' });
    t.ok(await page.locator('.mk-page').count(), 'Escape closes the list only');
    await run(page, 'markets.newScreen');
    await calm(page);
  });

  await t.step('found by abbreviation, by meaning and in the other language, with the group', async () => {
    for (const [text, label] of [['ema', 'EMA'], ['均线', 'SMA'], ['volume', 'Volume'], ['量', 'Volume'], ['mcap', 'Market cap'], ['return on equity', 'ROE'], ['oversold', 'RSI']]) {
      await type(text);
      const got = await labels(page);
      t.ok(got.slice(0, 6).some((x) => x.includes(label)), `${text}: ${got.slice(0, 6).join(', ')}`);
      if (text === '均线') await t.shot(page, 'averages');
      t.ok((await page.locator('.find-row.active .menu-hint').textContent()).length > 2, 'its group');
      await page.keyboard.press('Escape');
    }
    // A name without a number asks for it.
    await type('roe');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.mk-cond');
    await page.keyboard.type('20');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-cond="roe.t"]');
    await page.focus('.mk-grid');
    await page.keyboard.press('Shift+F');
    await page.waitForSelector('.find-pop');
    t.equal((await labels(page)).slice(0, 2), ['ROE', 'P/E'], 'the last used come first');
    await t.shot(page, 'last-used');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    t.ok(await page.locator('.find-row.active:has-text("P/E")').count(), 'the arrows go through it');
    await page.keyboard.press('Escape');
    await run(page, 'markets.newScreen');
    await calm(page);
  });

  await t.step('columns: Enter turns them on and off, the list stays', async () => {
    await page.focus('.mk-grid');
    await page.keyboard.press('Shift+C');
    await page.waitForSelector('.find-pop');
    await page.keyboard.type('ema 50');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.mk-head [data-col="ema.50"]');
    await page.fill('.find-input', '股息率');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.mk-head [data-col="divYield"]');
    t.ok(await page.locator('.find-row.active.checked:has-text("Yield")').count(), 'marked');
    await t.shot(page, 'columns');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.mk-head [data-col="divYield"]', { state: 'detached' });
    await page.keyboard.press('Escape');
    await run(page, 'markets.newScreen');
    await calm(page);
  });

  const seen = { clicked: [], disabled: [], failures: [] };
  await t.step('screens as buttons: chosen, dragged, opened', async () => {
    for (const name of ['Top gainers', 'Top losers']) {
      await page.click('[data-pill="screens"]');
      const line = page.locator('.menu-row', { has: page.locator(`.menu-label:text-is("${name}")`) });
      await line.hover();
      await line.locator('[aria-label="Show as a button in the bar"]').click();
      await page.waitForSelector(`.mk-pins [data-pin]:has-text("${name}")`);
    }
    await run(page, 'markets.screen', { preset: 'largest' });
    await run(page, 'markets.saveScreen');
    await page.fill('.dialog input', 'Ours');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('[data-pill="screens"] .mk-pill-text').textContent === 'Ours');
    await run(page, 'markets.pin');
    await page.waitForFunction(() => document.querySelectorAll('.mk-pins [data-pin]').length === 3);
    t.equal(await pinned(page), ['Top gainers', 'Top losers', 'Ours'], 'in the order they were chosen');
    const [a, b] = [await page.locator('.mk-pins [data-pin]').nth(2).boundingBox(), await page.locator('.mk-pins [data-pin]').nth(0).boundingBox()];
    await page.mouse.move(a.x + a.width / 2, a.y + 14);
    await page.mouse.down();
    await page.mouse.move(b.x + 8, b.y + 14, { steps: 8 });
    await page.waitForSelector('.mk-pin-drop:not([hidden])');
    await t.shot(page, 'drag');
    await page.mouse.up();
    await page.waitForFunction(() => document.querySelector('.mk-pins [data-pin]').textContent === 'Ours');
    t.equal(await pinned(page), ['Ours', 'Top gainers', 'Top losers'], 'dragged to the front');
    t.equal((await page.locator('.mk-pins .on').allTextContents()), ['Ours'], 'the drag opened nothing');
    await page.click('.mk-pins [data-pin]:has-text("Top losers")');
    await page.waitForSelector('.mk-pins .on:has-text("Top losers")');
    t.equal((await pref(page, 'screen')).sort, 'pct', 'a click opens it');
    await calm(page);
    await t.shot(page, 'buttons');
  });

  await t.step('every entry: a button of the bar', async () => {
    const id = await page.locator('.mk-pins [data-pin]:has-text("Ours")').getAttribute('data-pin');
    const keep = (await pref(page, 'pins')).filter((x) => x !== id);
    // In the middle, open and changed: then it has every entry.
    const ready = async () => {
      await page.evaluate((v) => window.__chartwick.store.update((s) => { s.prefs['markets.pins'] = v; }), [keep[0], id, keep[1]]);
      await run(page, 'markets.screen', { id });
      await run(page, 'markets.sort', { column: 'price' });
      await page.waitForSelector(`.mk-pins [data-pin="${id}"].on.changed`);
    };
    const own = { before: ready };
    const open = async () => {
      await page.click(`.mk-pins [data-pin="${id}"]`, { button: 'right' });
      await page.waitForSelector('.menu-pop');
    };
    const named = async (p, name) => {
      await p.fill('.dialog input', name);
      await p.keyboard.press('Enter');
      await p.waitForSelector(`.mk-pins [data-pin="${id}"]:has-text("${name}")`);
    };
    await ready();
    await open();
    await t.shot(page, 'menu-button');
    await closeMenus(page);
    await clickEvery(t, page, 'markets.pin', open, {
      'markets.screen': plain(() => document.querySelector('.mk-pins .on').classList.contains('changed'), own),
      'markets.save': { ...own, after: async (p) => { await p.waitForSelector('.toast:has-text("is saved")'); await p.waitForSelector('.mk-pins .on:not(.changed)'); } },
      'markets.renameScreen': { ...own, after: async (p) => { await named(p, 'Theirs'); await run(p, 'markets.renameScreen', { id }); await named(p, 'Ours'); } },
      'markets.copyScreen': { ...own, after: (p) => until(p, async () => (await (await fetch('/api/docs/screener?full=1')).json()).docs.some((d) => d.data.name === 'Ours (2)')) },
      'markets.alertScreen': { ...own, after: async (p) => { await p.waitForSelector('.dialog [data-f="target"]'); await p.keyboard.press('Escape'); await p.waitForFunction(() => !document.querySelector('.dialog')); } },
      'markets.pinMove': plain(() => [...document.querySelectorAll('.mk-pins [data-pin]')].map((x) => x.dataset.pin).join(), own),
      'markets.pin': plain(() => document.querySelectorAll('.mk-pins [data-pin]').length, own),
      'markets.deleteScreen': { ...own, after: async (p) => { await p.click('.dialog .btn:not(.danger):not(.icon-btn)'); } },
    }, seen);
    await ready();
  });

  await t.step('a changed screen saves itself only when that is chosen, and Undo takes it back', async () => {
    await run(page, 'markets.screen', { id: await page.locator('.mk-pins [data-pin]:has-text("Ours")').getAttribute('data-pin') });
    const before = await saved(page, 'Ours');
    await run(page, 'markets.sort', { column: 'volume' });
    await page.waitForSelector('[data-pill="screens"].changed');
    await page.waitForTimeout(1200); // longer than it would wait
    t.equal(await saved(page, 'Ours'), before, 'off by default');
    await run(page, 'markets.undo');
    await run(page, 'markets.autoSave');
    await run(page, 'markets.sort', { column: 'volume' });
    await page.waitForSelector('.toast:has-text("are saved by themselves")');
    await page.waitForSelector('[data-pill="screens"]:not(.changed)');
    t.equal((await saved(page, 'Ours')).sort, 'volume', 'saved');
    await t.shot(page, 'saved-itself');
    await page.click('.toast .toast-action');
    await until(page, async (sort) => (await (await fetch('/api/docs/screener?full=1')).json()).docs.find((d) => d.data.name === 'Ours').data.screen.sort === sort, before.sort);
    // A change just before another screen is opened is saved under its own name.
    await run(page, 'markets.sort', { column: 'price' });
    await run(page, 'markets.screen', { preset: 'gainers' });
    await until(page, async () => (await (await fetch('/api/docs/screener?full=1')).json()).docs.find((d) => d.data.name === 'Ours').data.screen.sort === 'price');
    t.equal((await saved(page, 'Ours')).where, before.where, 'and nothing of the next one');
    await run(page, 'markets.autoSave');
    await run(page, 'markets.newScreen');
  });

  const scan = async (p) => {
    // The command is there for indicators that are known: the list is read when it is first wanted, as by the dialog.
    await run(p, 'indicator.add');
    await p.waitForSelector('.ind-row');
    while (await p.locator('.dialog').count()) await p.keyboard.press('Escape');
    await p.waitForFunction(() => window.__chartwick.commands.get('markets.scanWith').when({ id: 'lib:rsi' }));
    await p.evaluate(() => window.__chartwick.commands.run('markets.scanWith', { id: 'lib:rsi' }));
    await p.waitForFunction(() => /^(Scan again|重新扫描)$/.test(document.querySelector('.scan-view .scan-run')?.textContent ?? ''), undefined, { timeout: 90_000 });
    await p.evaluate(() => { const { store } = window.__chartwick; store.update((s) => { s.prefs['markets.scan'].looks = { 'lib:rsi': { where: [{ col: 'p0', op: 'below', a: 45 }], sort: 'p0', up: true } }; }); });
  };
  const order = (p) => p.locator(`${SIDE} .mk-row`).evaluateAll((l) => l.sort((a, b) => a.getAttribute('aria-rowindex') - b.getAttribute('aria-rowindex')).map((r) => r.dataset.symbol));
  await t.step('the Pine screener beside the chart: a click and the arrow keys go through the hits', async () => {
    await scan(page);
    await page.click('.scan-view [data-command="scan.beside"]');
    await page.waitForSelector(`${SIDE} .mk-row`);
    t.equal(await page.locator('.mk-page').count(), 0, 'the chart is there');
    const hits = await order(page);
    t.ok(hits.length > 5, `${hits.length} hits`);
    t.ok(/ of \d+ match/.test(await page.textContent('.scan-side-said')), 'how many');
    await page.click(`${SIDE} .mk-row[data-symbol="${hits[0]}"]`);
    await page.waitForFunction((s) => window.__chartwick.chart().symbol === s, hits[0]);
    for (const n of [1, 2]) {
      await page.keyboard.press('ArrowDown');
      await page.waitForFunction((s) => window.__chartwick.chart().symbol === s, hits[n]);
      await page.waitForSelector(`${SIDE} .mk-row.current[data-symbol="${hits[n]}"]`);
    }
    await page.keyboard.press('ArrowUp');
    await page.waitForFunction((s) => window.__chartwick.chart().symbol === s, hits[1]);
    await t.shot(page, 'beside');
    await page.click(`${SIDE} [data-side="setup"]`);
    await page.waitForSelector(`${SIDE} .scan-bar`);
    await t.shot(page, 'beside-setup');
    await page.click(`${SIDE} [data-cond="p0"] .mk-pill-x`);
    await page.waitForFunction((n) => /^\d+ stocks$/.test(document.querySelector('.scan-side-said').textContent) && n, 1);
    await page.click(`${SIDE} [data-side="setup"]`);
  });

  await t.step('below the chart, too', async () => {
    await run(page, 'panel.move.bottom', { ids: ['scan'] });
    await page.waitForSelector(`.dock-bottom ${SIDE} .mk-row`);
    await t.shot(page, 'below');
    await run(page, 'panel.move.right', { ids: ['scan'] });
    await page.waitForSelector(`.dock-right ${SIDE} .mk-row`);
  });

  await t.step('every entry: a row, and several', async () => {
    const back = (p) => p.evaluate(() => { window.__chartwick.workspace.setSymbol('TVC:SPX'); window.__chartwick.panels.open('scan'); });
    await back(page);
    const row = async () => {
      await page.waitForSelector(`${SIDE} .mk-row`);
      await page.locator(`${SIDE} .mk-row[aria-rowindex="4"]`).click({ button: 'right', position: { x: 30, y: 10 } });
      await page.waitForSelector('.menu-pop');
    };
    const own = {
      ...checks,
      'scan.chart': plain(() => [window.__chartwick.chart().symbol, window.__chartwick.chart().plugin('indicators').list().length], { after: back }),
      'scan.copyRow': copies((text) => text.split('\t').length > 3),
      'alert.create': dialog('.alert-dialog'),
      'symbol.info': dialog(''),
      'note.edit': dialog(''),
    };
    await row();
    await t.shot(page, 'menu-hit');
    await closeMenus(page);
    await clickEvery(t, page, 'scan.row', row, own, seen);
    await back(page);
    await clickEvery(t, page, 'scan.row, several', async () => {
      await page.click(`${SIDE} .mk-row[aria-rowindex="3"]`);
      await page.click(`${SIDE} .mk-row[aria-rowindex="5"]`, { modifiers: ['Shift'] });
      await page.waitForTimeout(300); // the chart follows a click after a moment, and that is a step to undo as well
      await row();
    }, own, seen);
  });
  await page.context().close();

  await t.step('light', async () => {
    const light = await t.open({ theme: 'light' });
    await run(light, 'markets.screener');
    await calm(light);
    await run(light, 'markets.addCondition');
    await light.fill('.find-input', 'dividend');
    await light.waitForSelector('.find-row.active');
    await t.shot(light, 'light');
    await light.context().close();
  });

  await t.step('on a phone, in Chinese: one line in the head, the list as a sheet, the menu of a button by long press', async () => {
    for (const theme of ['dark', 'light']) {
      const zh = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme });
      await run(zh, 'markets.screener');
      await calm(zh);
      const line = await zh.evaluate(() => { const r = document.querySelector('.mk-short').getBoundingClientRect(); const s = document.querySelector('.mk-status').getBoundingClientRect(); return [document.querySelector('.mk-short').textContent, r.right <= innerWidth, s.height, document.querySelector('.mk-short').scrollWidth <= document.querySelector('.mk-short').clientWidth]; });
      t.ok(/^[\d,]+ · (刚刚|\d+ (分钟|小时|天)前)$/.test(line[0]) && line[1] && line[2] <= 40 && line[3], `the line: ${line}`);
      await t.shot(zh, `phone-${theme}`);
      await zh.tap('.mk-short');
      await zh.waitForSelector('.mk-told:has-text("新浪")');
      await t.shot(zh, `phone-about-${theme}`);
      await zh.keyboard.press('Escape');
      await zh.locator('[data-pill="add"]').scrollIntoViewIfNeeded();
      await zh.tap('[data-pill="add"]');
      await zh.waitForSelector('.find-sheet');
      await zh.tap('.find-input');
      await zh.keyboard.type(theme === 'dark' ? '市值 > 100亿' : '量');
      await zh.waitForSelector('.find-row.active');
      await t.shot(zh, `phone-list-${theme}`);
      if (theme === 'dark') {
        await zh.tap('.find-row.active');
        await zh.waitForSelector('[data-cond="cap gt 10000000000"]');
        await run(zh, 'markets.newScreen');
      } else await closeMenus(zh);
      if (theme === 'dark') {
        await zh.locator('.mk-pins [data-pin]').first().scrollIntoViewIfNeeded();
        const b = await zh.locator('.mk-pins [data-pin]').first().boundingBox();
        await longPress(zh, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
        await t.shot(zh, 'phone-menu');
        await closeMenus(zh);
      } else {
        await scan(zh);
        await zh.locator('.scan-view [data-command="scan.beside"]').scrollIntoViewIfNeeded();
        await zh.tap('.scan-view [data-command="scan.beside"]');
        await zh.waitForSelector(`${SIDE} .mk-row`);
        await t.shot(zh, 'phone-beside');
        const [hit] = await order(zh);
        await zh.locator(`${SIDE} .mk-row[data-symbol="${hit}"]`).tap();
        await zh.waitForFunction((s) => window.__chartwick.chart().symbol === s, hit);
        t.ok(!(await zh.locator(SIDE).isVisible()), 'the chart is seen');
      }
      t.ok(await zh.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'not wider than the screen');
      await zh.context().close();
    }
  });
  console.log(`    ${seen.clicked.length} entries clicked`);
  t.equal(seen.disabled, [], 'entries greyed out');
  t.equal(seen.failures, [], 'entries that failed');
}

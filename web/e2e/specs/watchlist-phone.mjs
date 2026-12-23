import { checks, run, serverHelpers } from '../checks-panels.mjs';
import { PHONE } from '../lib.mjs';
import { clickEvery, closeMenus, drawn, longPress, touch } from '../menus.mjs';
import { center, longList, shown, use } from '../watchlist-lib.mjs';

export const serverArgs = ['-tick', '0'];

const START = 'A:AAPL,MSFT,NVDA B:TSLA,AMZN,META C:GOOG';

/** The watchlist with a finger on a screen of 390 px, in Chinese and light. */
export default async function (t) {
  const page = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
  await use(page, START);
  await page.evaluate(() => window.__chartwick.panels.open('watchlist'));
  await page.waitForSelector('.wl-row');
  await page.waitForTimeout(400);
  const row = (s) => `.wl-row[data-symbol="US:${s}"]`;
  const head = (i) => `.wl-sec-header[data-section="${i}"]`;
  /** Holds for a time, then moves to a height inside another line. */
  const carry = async (from, to, part, hold, during) => {
    const a = await center(page, from);
    const { b } = await center(page, to);
    const end = b.y + b.height * part;
    await touch(page, a, 60, async (send) => {
      await page.waitForTimeout(hold);
      for (let i = 1; i <= 8; i++) {
        await send('touchMove', [{ x: a.x, y: a.y + ((end - a.y) * i) / 8, id: 1 }]);
        await page.waitForTimeout(16);
      }
      await drawn(page);
      await during?.();
    });
    await drawn(page);
  };

  await t.step('hold and move: a row goes to its new place', async () => {
    await t.shot(page, 'phone');
    await carry(row('AAPL'), row('NVDA'), 0.8, 380, () => t.shot(page, 'phone-drag'));
    t.equal(await shown(page), 'A:MSFT,NVDA,AAPL B:TSLA,AMZN,META C:GOOG', 'after the drop');
    t.equal(await page.locator('.menu-sheet').count(), 0, 'a menu opened as well');
    await run(page, 'edit.undo');
  });

  await t.step('the menu opens while holding on; moving on closes it and drags', async () => {
    await carry(row('MSFT'), row('AMZN'), 0.2, 750, async () => t.equal(await page.locator('.menu-sheet').count(), 0, 'the menu is still there'));
    t.equal(await shown(page), 'A:AAPL,NVDA B:TSLA,MSFT,AMZN,META C:GOOG', 'after the drop');
    await run(page, 'edit.undo');
  });

  await t.step('a section with the finger', async () => {
    await carry(`${head(2)} .wl-sec-name`, head(0), 0.2, 380);
    t.equal(await shown(page), 'C:GOOG A:AAPL,MSFT,NVDA B:TSLA,AMZN,META', 'after the drop');
    await run(page, 'edit.undo');
  });

  await t.step('moving at once scrolls and moves nothing', async () => {
    await longList(page, 200);
    await drawn(page);
    const a = await center(page, row('Q8'));
    const before = await shown(page);
    await touch(page, a, 0, async (send) => {
      for (let i = 1; i <= 10; i++) {
        await send('touchMove', [{ x: a.x, y: a.y - i * 15, id: 1 }]);
        await page.waitForTimeout(16);
      }
    });
    await page.waitForFunction(() => document.querySelector('.wl-scroll').scrollTop > 60);
    t.equal(await shown(page), before, 'the list');
    await use(page, START);
  });

  await t.step('a row pushed to the left offers a colour and to take it out', async () => {
    const push = async (s, dx) => {
      const a = await center(page, row(s));
      const from = { x: a.b.x + a.b.width * 0.7, y: a.y };
      await touch(page, from, 0, async (send) => {
        for (let i = 1; i <= 8; i++) {
          await send('touchMove', [{ x: from.x + (dx * i) / 8, y: from.y + i / 4, id: 1 }]);
          await page.waitForTimeout(16);
        }
      });
      await page.waitForTimeout(200);
    };
    await push('MSFT', -130);
    t.equal(await page.locator('.wl-swipe button').count(), 2, 'buttons');
    t.equal(await page.locator('.menu-sheet, .wl-ghost').count(), 0, 'a menu or a drag as well');
    await t.shot(page, 'phone-swipe');
    await page.locator('.wl-swipe-flag').tap();
    t.equal(await page.evaluate(() => window.__chartwick.store.get().prefs['watch.flags']), { red: ['US:MSFT'] }, 'the colour');
    t.equal(await page.locator('.wl-swipe').count(), 0, 'the buttons stay');
    await push('MSFT', -130);
    await page.locator('.wl-swipe-remove').tap();
    t.equal(await shown(page), 'A:AAPL,NVDA B:TSLA,AMZN,META C:GOOG', 'taken out');
    await page.waitForTimeout(200);
    await t.shot(page, 'phone-swipe-removed');
    await run(page, 'edit.undo');
    await push('NVDA', -130);
    await page.locator(row('GOOG')).tap();
    t.equal(await page.locator('.wl-swipe').count(), 0, 'a tap elsewhere does not close them');
    await page.evaluate(() => window.__chartwick.panels.open('watchlist'));
    await page.evaluate(() => window.__chartwick.store.update((s) => { s.prefs['watch.flags'] = {}; }));
    await use(page, START);
    await page.waitForSelector(row('AAPL'));
  });

  await t.step('cards, and all columns on a narrow screen', async () => {
    await run(page, 'watchlist.table');
    await page.waitForFunction(() => document.querySelector('.wl-cards .wl-desc')?.textContent);
    await t.shot(page, 'phone-cards');
    await run(page, 'watchlist.table');
    for (const column of ['abs', 'vol']) await run(page, 'watchlist.column', { column });
    await drawn(page);
    await t.shot(page, 'phone-columns');
    t.ok(await page.evaluate(() => { const e = document.querySelector('.wl-scroll'); return e.scrollWidth <= e.clientWidth; }), 'the list is wider than the screen');
    for (const column of ['cap', 'rsi', 'sma50', 'perfM']) await run(page, 'watchlist.column', { column });
    await drawn(page);
    await t.shot(page, 'phone-figures');
    t.ok(await page.evaluate(() => { const e = document.querySelector('.wl-scroll'); return e.scrollWidth <= e.clientWidth && [...document.querySelectorAll('.wl-row')].every((r) => r.querySelector('.wl-code').getBoundingClientRect().width > 15); }), 'more columns than fit');
    await page.evaluate(() => window.__chartwick.store.update((s) => { delete s.prefs['watch.view']; }));
    await drawn(page);
  });

  await t.step('groups by industry: a heading closes by a tap and has a menu by long press', async () => {
    const before = await shown(page);
    await run(page, 'watchlist.group', { group: 'industry' });
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.wl-sec-name')).some((x) => x.textContent === '半导体'));
    await drawn(page);
    await t.shot(page, 'phone-industries');
    const semis = page.locator('.wl-sec-header:has(.wl-sec-name:text-is("半导体"))');
    const rows = () => page.locator('.wl-row').count();
    const all = await rows();
    await semis.locator('.wl-sec-toggle').tap();
    await drawn(page);
    t.equal(await rows(), all - 1, 'rows with the group closed');
    const b = await semis.boundingBox();
    const press = () => longPress(page, { x: b.x + 90, y: b.y + b.height / 2 });
    await press();
    await t.shot(page, 'phone-industry-menu');
    await page.locator('.menu-sheet [data-item="watchlist.section.select"]').tap();
    await drawn(page);
    t.equal(await page.locator('.wl-row.picked').evaluateAll((l) => l.map((x) => x.dataset.symbol)), ['US:NVDA'], 'its symbols, opened and chosen');
    await run(page, 'watchlist.selectNone');
    t.equal(await shown(page), before, 'the list itself');
    await page.evaluate(() => window.__chartwick.store.update((s) => { delete s.prefs['watch.view']; }));
    await drawn(page);
  });

  await t.step('choose by touch: menu, taps, action bar', async () => {
    await longPress(page, await center(page, row('AAPL')));
    await t.shot(page, 'phone-menu');
    await page.locator('.menu-sheet [data-item="watchlist.select"]').tap();
    await page.waitForSelector('.wl-picked:not([hidden])');
    await page.waitForTimeout(400);
    await page.locator(row('TSLA')).tap();
    t.equal(await page.locator('.wl-row.picked').count(), 2, 'chosen');
    t.equal(await page.locator('.wl-row .wl-acts >> visible=true').count(), 0, 'a remove button under the finger');
    await t.shot(page, 'phone-picked');
    await page.locator('.wl-picked [data-command="watchlist.picked"]').tap();
    await page.waitForSelector('.menu-sheet');
    await t.shot(page, 'phone-picked-menu');
    await page.locator('.menu-sheet [data-item="watchlist.remove"]').tap();
    await drawn(page);
    t.equal(await shown(page), 'A:MSFT,NVDA B:AMZN,META C:GOOG', 'both removed');
    t.equal(await page.locator('.wl-picked:not([hidden])').count(), 0, 'the bar stays');
  });

  await t.step('the dialog of all lists', async () => {
    await run(page, 'watchlist.openDialog');
    await page.waitForSelector('.wl-dialog');
    await page.waitForTimeout(300);
    await t.shot(page, 'phone-dialog');
    t.ok(await page.evaluate(() => { const r = document.querySelector('.wl-dialog').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; }), 'wider than the screen');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.wl-dialog'));
  });

  await t.step('every entry of the menu of several rows, by long press', async () => {
    await use(page, START);
    await serverHelpers(page);
    const seen = { clicked: [], disabled: [], failures: [] };
    const several = async () => {
      await page.evaluate(() => window.__chartwick.panels.open('watchlist'));
      await run(page, 'watchlist.selectNone');
      await run(page, 'watchlist.select', { symbol: 'US:MSFT' });
      await page.waitForTimeout(250);
      await page.locator(row('TSLA')).tap();
      await longPress(page, await center(page, row('TSLA')));
    };
    await clickEvery(t, page, 'watchlist.rows', several, checks, seen);
    await closeMenus(page);
    t.save('clicked.txt', [...seen.clicked, '', 'Greyed out:', ...seen.disabled].join('\n'));
    t.equal(seen.failures, [], 'entries that failed');
  });
}

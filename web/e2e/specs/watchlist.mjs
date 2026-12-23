import { checks, run, serverHelpers } from '../checks-panels.mjs';
import { ready, until } from '../lib.mjs';
import { clickEvery, closeMenus, drawn } from '../menus.mjs';
import { center, dragTo, limits, shown, use } from '../watchlist-lib.mjs';

export const serverArgs = ['-tick', '0'];

/** The watchlist with mouse and keys: dragging, choosing, sections, several lists, their dialog, undo. */
export default async function (t) {
  const page = await t.open();
  const undo = async () => {
    await page.keyboard.press('Control+z');
    await drawn(page);
  };
  const row = (s) => `.wl-row[data-symbol="US:${s}"]`;
  const head = (i) => `.wl-sec-header[data-section="${i}"]`;
  const START = 'A:AAPL,MSFT,NVDA B:TSLA,AMZN,META C:GOOG';

  await t.step('the seed list has all its prices, also below what is on screen', async () => {
    // The list fills in after the panel is there, and gives way to what stands under it.
    await until(page, () => {
      const rows = [...document.querySelectorAll('.wl-row')];
      const list = rows[0]?.closest('.wl-scroll');
      return !!list && rows.at(-1).getBoundingClientRect().top >= list.getBoundingClientRect().bottom;
    });
    await until(page, () => [...document.querySelectorAll('.wl-row')].every((e) => /\d\.\d/.test(e.innerText)), undefined, { timeout: 8000 });
  });

  await use(page, START);

  await t.step('drag a row inside its section and undo', async () => {
    const during = async () => {
      t.equal(await page.locator('.wl-ghost').textContent(), 'AAPL', 'what is carried');
      t.ok(await page.locator('.wl-drop').isVisible(), 'no line where it goes');
      await t.shot(page, 'drag-row');
    };
    const symbol = await page.evaluate(() => window.__chartwick.chart().symbol);
    await dragTo(page, row('AAPL'), row('NVDA'), 0.8, during);
    t.equal(await shown(page), 'A:MSFT,NVDA,AAPL B:TSLA,AMZN,META C:GOOG', 'after the drop');
    t.equal(await page.evaluate(() => window.__chartwick.chart().symbol), symbol, 'the click that ends a drag opened a row');
    t.equal(await page.locator('.wl-ghost, .wl-drop').count(), 0, 'left over');
    await undo();
    t.equal(await shown(page), START, 'undone');
    await page.keyboard.press('Control+Shift+z');
    await drawn(page);
    t.equal(await shown(page), 'A:MSFT,NVDA,AAPL B:TSLA,AMZN,META C:GOOG', 'redone');
    await undo();
  });

  await t.step('drag several rows into another section', async () => {
    await page.click(row('AAPL'), { modifiers: ['Control'] });
    await page.click(row('NVDA'), { modifiers: ['Control'] });
    t.equal(await page.locator('.wl-row.picked').count(), 2, 'chosen');
    t.equal(await page.locator('.wl-picked-n').textContent(), '2 selected', 'said above the list');
    await t.shot(page, 'picked');
    await dragTo(page, row('NVDA'), row('AMZN'), 0.2, async () => {
      t.equal(await page.locator('.wl-ghost').textContent(), '2 selected', 'what is carried');
    });
    t.equal(await shown(page), 'A:MSFT B:TSLA,AAPL,NVDA,AMZN,META C:GOOG', 'after the drop');
    await undo();
    t.equal(await shown(page), START, 'one step to undo');
    await run(page, 'watchlist.selectNone');
  });

  await t.step('Escape and letting go elsewhere change nothing', async () => {
    const a = await center(page, row('AAPL'));
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(a.x, a.y + 60, { steps: 5 });
    await page.keyboard.press('Escape');
    t.equal(await page.locator('.wl-ghost').count(), 0, 'still carried');
    await page.mouse.up();
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(400, 400, { steps: 6 });
    t.ok(await page.locator('.wl-ghost.nowhere').isVisible(), 'the ghost does not say that this is no place');
    await page.mouse.up();
    t.equal(await shown(page), START, 'the list');
  });

  await t.step('sections: close, drop into a closed one, drag whole, remember after a reload', async () => {
    await page.click(`${head(1)} .wl-sec-toggle`);
    t.equal(await page.locator('.wl-row').count(), 4, 'rows while B is closed');
    await dragTo(page, row('MSFT'), head(1), 0.6, async () => {
      t.ok(await page.locator(`${head(1)}.drop-into`).isVisible(), 'the closed section is not marked');
      await t.shot(page, 'drop-into');
    });
    t.equal(await shown(page), 'A:AAPL,NVDA B!:TSLA,AMZN,META,MSFT C:GOOG', 'into the closed section');
    await undo();
    await dragTo(page, `${head(2)} .wl-sec-name`, head(0), 0.2, () => t.shot(page, 'drag-section'));
    t.equal(await shown(page), 'C:GOOG A:AAPL,MSFT,NVDA B!:TSLA,AMZN,META', 'section first');
    await page.waitForTimeout(700);
    await page.reload();
    await ready(page);
    t.equal(await shown(page), 'C:GOOG A:AAPL,MSFT,NVDA B!:TSLA,AMZN,META', 'after a reload');
    t.equal(await page.locator('.wl-row').count(), 4, 'rows after a reload');
  });

  await t.step('the heading goes, its symbols stay', async () => {
    await use(page, START);
    await page.hover(head(1));
    await page.click(`${head(1)} [data-command="watchlist.section.delete"]`);
    t.equal(await shown(page), 'A:AAPL,MSFT,NVDA,TSLA,AMZN,META C:GOOG', 'joined the section above');
    await page.hover(head(0));
    await page.click(`${head(0)} [data-command="watchlist.section.delete"]`);
    t.equal(await shown(page), ':AAPL,MSFT,NVDA,TSLA,AMZN,META C:GOOG', 'without a heading');
    t.equal(await page.locator('.wl-sec-header').count(), 1, 'headings');
    await undo();
    await undo();
    t.equal(await shown(page), START, 'undone');
  });

  await t.step('a double click on a heading renames it', async () => {
    await page.dblclick(`${head(2)} .wl-sec-name`);
    await page.fill('.dialog-form input', 'Third');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.wl-sec-header[data-section="2"] .wl-sec-name').textContent === 'Third');
    t.equal(await shown(page), 'A:AAPL,MSFT,NVDA B:TSLA,AMZN,META Third:GOOG', 'renamed and still open');
    await undo();
  });

  await t.step('keys: move, chart follows, choose, delete, undo', async () => {
    await page.click(row('AAPL'));
    await page.locator(row('AAPL')).focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction(() => window.__chartwick.chart().symbol === 'US:TSLA');
    await page.keyboard.press('Shift+Space');
    await page.waitForFunction(() => window.__chartwick.chart().symbol === 'US:NVDA');
    await page.keyboard.press('Space');
    await page.waitForFunction(() => window.__chartwick.chart().symbol === 'US:TSLA');
    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Shift+ArrowDown');
    t.equal(await page.locator('.wl-row.picked').allTextContents().then((x) => x.length), 3, 'rows by Shift and arrows');
    await page.keyboard.press('Delete');
    t.equal(await shown(page), 'A:AAPL,MSFT,NVDA B: C:GOOG', 'deleted');
    t.ok(await page.evaluate(() => document.activeElement.dataset.symbol === 'US:GOOG'), 'the next row has the keyboard');
    await undo();
    t.equal(await shown(page), START, 'undone');
    await page.locator(row('AAPL')).focus();
    await page.keyboard.press('Control+a');
    t.equal(await page.locator('.wl-row.picked').count(), 7, 'all');
    await page.keyboard.press('Escape');
    t.equal(await page.locator('.wl-row.picked').count(), 0, 'none after Escape');
    await page.click(row('MSFT'), { modifiers: ['Control'] });
    await page.click(row('AMZN'), { modifiers: ['Shift'] });
    t.equal(await page.locator('.wl-row.picked').count(), 4, 'range by Shift and click');
    await page.click(row('GOOG'));
    t.equal(await page.locator('.wl-row.picked').count(), 0, 'a plain click ends choosing');
    await page.waitForFunction(() => window.__chartwick.chart().symbol === 'US:GOOG');
    await page.click(row('MSFT'), { modifiers: ['Shift'] });
    t.equal(await page.locator('.wl-row.picked').count(), 6, 'from the row clicked before to this one');
    await page.keyboard.press('Escape');
  });

  await t.step('the arrows are the list’s only after a click or Tab into it', async () => {
    const now = () => page.evaluate(() => { const c = window.__chartwick.chart(); return [c.symbol, c.lwc.timeScale().getVisibleLogicalRange().to]; });
    await page.click(row('AAPL'));
    await page.waitForFunction(() => window.__chartwick.chart().symbol === 'US:AAPL' && window.__chartwick.chart().data.length > 0);
    await page.mouse.click(600, 500);
    await page.waitForTimeout(300);
    const before = await now();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowLeft');
    await page.waitForFunction((to) => Math.abs(window.__chartwick.chart().lwc.timeScale().getVisibleLogicalRange().to - to + 1) < 0.1, before[1]);
    t.equal((await now())[0], 'US:AAPL', 'the symbol after an arrow on the chart');
  });

  await t.step('menu of the list name: recent, favourite, switch', async () => {
    await page.evaluate(() => {
      window.__chartwick.store.update((s) => {
        s.watchlists.push({ id: 'l2', name: 'Chips', sections: [{ name: '', symbols: [{ symbol: 'US:AMD', display: 'AMD' }] }] }, { id: 'l3', name: 'Energy', sections: [{ name: '', symbols: [] }] });
      });
    });
    await page.click('.wl-name');
    await page.waitForSelector('.menu-pop');
    await t.shot(page, 'list-menu');
    await page.locator('.menu-pop .menu-item', { hasText: 'Chips' }).first().click();
    t.equal(await page.locator('.wl-name-text').textContent(), 'Chips', 'the open list');
    t.equal(await page.locator('.wl-row').count(), 1, 'its rows');
    await page.click('.wl-name');
    await page.locator('.menu-pop .menu-row', { hasText: 'Energy' }).locator('.icon-btn').click();
    t.equal(await page.evaluate(() => window.__chartwick.store.get().prefs['watch.favorites']), ['l3'], 'starred with a click');
    await page.click('.wl-name');
    await page.waitForSelector('.menu-pop');
    const order = await page.locator('.menu-pop .menu-item .menu-label').allTextContents();
    t.equal(order.slice(0, 2), ['Energy', 'Chips'], 'favourites first, then the last used');
    await t.shot(page, 'list-menu-favourite');
    await closeMenus(page);
  });

  await t.step('all lists: Shift+W, search, keys, rename, copy, delete with undo', async () => {
    await page.mouse.click(600, 400);
    await page.keyboard.press('Shift+W');
    await page.waitForSelector('.wl-dialog');
    t.equal(await page.locator('.wl-list:not([data-list^="hot"])').count(), 3, 'lists');
    t.ok((await page.locator('.wl-list[data-list^="hot"]').count()) > 10, 'and the movers of the markets');
    await t.shot(page, 'dialog');
    await page.fill('.wl-dialog input', 'ene');
    t.equal(await page.locator('.wl-list-name').allTextContents(), ['Energy'], 'found');
    await page.locator('.wl-list [data-command="watchlist.rename"]').click();
    await page.fill('.dialog-form input', 'Energy two');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.wl-list-name')?.textContent === 'Energy two');
    await page.locator('.wl-dialog .search-input').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.wl-name-text').textContent === 'Energy two' && !document.querySelector('.wl-dialog'));
    await run(page, 'watchlist.openDialog');
    await page.waitForSelector('.wl-dialog');
    await page.locator('.wl-list.current [data-command="watchlist.delete"]').click();
    await page.click('.dialog .btn.danger');
    await page.waitForFunction(() => document.querySelectorAll('.wl-list:not([data-list^="hot"])').length === 2);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.wl-dialog'));
    await undo();
    t.equal(await page.locator('.wl-name-text').textContent(), 'Energy two', 'the deleted list is back and open');
  });

  await t.step('new list and the symbol of the chart with Alt+W', async () => {
    await run(page, 'watchlist.new');
    await page.fill('.dialog-form input', 'Fresh');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.wl-name-text').textContent === 'Fresh');
    await t.shot(page, 'empty-list');
    await page.keyboard.press('Alt+w');
    await page.waitForSelector('.wl-row');
    t.equal(await page.locator('.wl-row').count(), 1, 'rows');
  });

  await t.step('the + button searches and adds; a symbol is in a list once', async () => {
    await page.click('.wl-header [data-command="watchlist.addSymbol"]');
    await page.fill('.search-dialog input', 'MSFT');
    await page.locator('.search-dialog .search-row[data-symbol="US:MSFT"]').click();
    await page.waitForSelector(row('MSFT'));
    const before = await shown(page);
    for (let i = 0; i < 2; i++) await run(page, 'watchlist.add', { symbol: 'US:MSFT' });
    await run(page, 'watchlist.addTo', { symbols: ['US:MSFT'], id: await page.evaluate(() => window.__chartwick.store.get().activeWatchlist) });
    t.equal(await shown(page), before, 'the list after adding it again');
    if (await page.locator('.search-dialog').count()) await page.keyboard.press('Escape');
  });

  await t.step('limits are told, not hit', () => limits(t, page));

  await t.step('every entry of the menus for several rows and for a list in the dialog', async () => {
    await use(page, START);
    await page.evaluate(() => window.__chartwick.store.update((s) => { s.prefs['watch.favorites'] = []; }));
    await serverHelpers(page);
    const seen = { clicked: [], disabled: [], failures: [] };
    const several = async () => {
      await run(page, 'watchlist.selectNone');
      for (const s of ['MSFT', 'TSLA']) await page.click(row(s), { modifiers: ['Control'] });
      await page.click(row('TSLA'), { button: 'right' });
      await page.waitForSelector('.menu-pop');
    };
    await several();
    await t.shot(page, 'menu-several');
    await closeMenus(page);
    await clickEvery(t, page, 'watchlist.rows', several, {
      ...checks,
      'watchlist.selectAll': { ...checks['watchlist.selectAll'], want: (_i, _b, now) => now === 7 },
    }, seen);
    await run(page, 'watchlist.selectNone');
    const item = async () => {
      if ((await page.locator('.wl-dialog').count()) === 0) await run(page, 'watchlist.openDialog');
      await page.locator('.wl-list[data-list="l1"]').click({ button: 'right' });
      await page.waitForSelector('.menu-pop');
    };
    await item();
    await t.shot(page, 'menu-list');
    await closeMenus(page);
    await clickEvery(t, page, 'watchlist.item', item, checks, seen);
    t.save('clicked.txt', [...seen.clicked, '', 'Greyed out:', ...seen.disabled].join('\n'));
    t.equal(seen.failures, [], 'entries that failed');
  });
}

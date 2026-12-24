import { lists } from '../checks.mjs';
import { plain, run } from '../checks-panels.mjs';
import { PHONE, ready } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, copies, drawn, readMenu } from '../menus.mjs';
import { center, shown, use } from '../watchlist-lib.mjs';

export const serverArgs = ['-tick', '0'];

const START = 'A:MSFT,AAPL,NVDA B:TSLA,AMZN C:GOOG';
const heads = (page) => page.locator('.wl-order').evaluateAll((l) => l.map((x) => x.dataset.order));

/** Columns in an order of one's own, rows to other lists, symbols pasted, an order for good that can be taken back. */
export default async function (t) {
  const page = await t.open();
  const row = (s) => `.wl-row[data-symbol="US:${s}"]`;
  const undo = async () => {
    await page.keyboard.press('Control+z');
    await drawn(page);
  };
  const other = (id = 'l2') => page.evaluate((x) => window.__chartwick.store.get().watchlists.find((w) => w.id === x).sections.map((s) => `${s.name}:${s.symbols.map((y) => y.symbol.slice(3)).join(',')}`).join(' '), id);
  const toast = (text) => page.locator('.toast', { hasText: text }).last().waitFor();
  /** With three lists, the first one open */
  const three = async () => {
    await use(page, START);
    await page.evaluate(() => window.__chartwick.store.update((s) => {
      const list = (id, name, symbols) => ({ id, name, sections: [{ name: '', symbols: symbols.map((x) => ({ symbol: `US:${x}`, display: x })) }] });
      s.watchlists.push(list('l2', 'Chips', ['AMD', 'NVDA']), list('l3', 'Energy', []));
    }));
    await drawn(page);
  };
  await three();

  await t.step('the head of a column is dragged to another place; that is no click on it', async () => {
    await page.evaluate(() => window.__chartwick.panels.setSize('right', 460));
    await page.evaluate(() => window.__chartwick.store.update((s) => { s.prefs['watch.view'] = { cols: ['last', 'chg', 'abs'] }; }));
    await drawn(page);
    t.equal(await heads(page), ['symbol', 'last', 'abs', 'chg'], 'stored by an earlier version: as that one showed them');
    const drag = async (from, to, part, during) => {
      const [a, b] = await Promise.all([from, to].map((id) => page.locator(`.wl-head[data-head="${id}"]`).boundingBox()));
      await page.mouse.move(a.x + a.width / 2, a.y + 10);
      await page.mouse.down();
      await page.mouse.move(a.x + a.width / 2 - 12, a.y + 10, { steps: 3 });
      await page.mouse.move(b.x + b.width * part, b.y + 10, { steps: 6 });
      await during?.();
      await page.mouse.up();
      await drawn(page);
    };
    await drag('chg', 'last', 0, async () => {
      t.ok(await page.locator('.wl-col-line').isVisible(), 'no line where it goes');
      await t.shot(page, 'column-drag');
    });
    t.equal(await heads(page), ['symbol', 'chg', 'last', 'abs'], 'first now');
    t.equal(await page.locator('.wl-head.on').count(), 0, 'the rows were put in order by the end of the drag');
    t.ok((await page.locator(`${row('AAPL')} > :nth-child(3)`).getAttribute('class')).includes('wl-chg'), 'the rows follow');
    await drag('last', 'abs', 1, () => page.keyboard.press('Escape'));
    t.equal(await heads(page), ['symbol', 'chg', 'last', 'abs'], 'Escape leaves it');
    await page.waitForTimeout(700);
    await page.reload();
    await ready(page);
    await page.waitForSelector('.wl-order[data-order="abs"]');
    t.equal(await heads(page), ['symbol', 'chg', 'last', 'abs'], 'after a reload');
    await page.click('.wl-order[data-order="last"]');
    await page.waitForSelector('.wl-head.on[data-head="last"]');
    await run(page, 'watchlist.order.reset');
  });

  await t.step('the menu of a head moves and hides its column', async () => {
    const open = async () => {
      await page.click('.wl-order[data-order="last"]', { button: 'right' });
      await page.waitForSelector('.menu-pop');
    };
    const item = async (id, label) => (await readMenu(page, open)).find((x) => x.id === id && x.label === label);
    await clickItem(page, open, await item('watchlist.column.move', 'Column to the left'));
    await drawn(page);
    t.equal(await heads(page), ['symbol', 'last', 'chg', 'abs'], 'to the left');
    t.ok((await item('watchlist.column.move', 'Column to the left')).disabled, 'there is nothing further left');
    await closeMenus(page);
    await clickItem(page, open, await item('watchlist.column.hide', 'Hide this column'));
    await drawn(page);
    t.equal(await heads(page), ['symbol', 'chg', 'abs'], 'hidden');
    await page.evaluate(() => window.__chartwick.store.update((s) => { delete s.prefs['watch.view']; }));
    await drawn(page);
  });

  const carry = async (symbol, list, key) => {
    const a = await center(page, row(symbol));
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(a.x - 4, a.y + 9, { steps: 3 });
    await page.waitForSelector('.wl-shelf');
    const b = await page.locator(`.wl-shelf-list[data-list="${list}"]`).boundingBox();
    await page.mouse.move(b.x + 40, b.y + b.height / 2, { steps: 6 });
    if (key) await page.keyboard.down(key);
    await page.waitForSelector(`.wl-shelf-list.on[data-list="${list}"]`);
    await drawn(page);
    await t.shot(page, `shelf-${key ?? 'add'}`);
    t.ok(!(await page.locator('.wl-ghost.nowhere').count()), 'the ghost says that this is no place');
    await page.mouse.up();
    if (key) await page.keyboard.up(key);
    await drawn(page);
    t.equal(await page.locator('.wl-shelf').count(), 0, 'the shelf is left over');
  };
  await t.step('a row let go on another list is added there, with Shift it moves; one step each', async () => {
    await carry('AAPL', 'l2');
    t.equal([await shown(page), await other()], [START, ':AAPL,AMD,NVDA'], 'added, and still here');
    t.ok(await page.locator('.toast', { hasText: 'AAPL added to “Chips”' }).locator('.toast-action').isVisible(), 'no way back in the message');
    await undo();
    t.equal(await other(), ':AMD,NVDA', 'undone');
    await page.click(row('TSLA'), { modifiers: ['Control'] });
    await page.click(row('NVDA'), { modifiers: ['Control'] });
    await carry('NVDA', 'l2', 'Shift');
    t.equal([await shown(page), await other()], ['A:MSFT,AAPL B:AMZN C:GOOG', ':TSLA,AMD,NVDA'], 'moved, and none twice');
    await toast('moved to “Chips”');
    await page.locator('.toast .toast-action').last().click();
    await drawn(page);
    t.equal([await shown(page), await other()], [START, ':AMD,NVDA'], 'taken back by the button');
    await run(page, 'watchlist.selectNone');
  });

  await t.step('the menu moves a row to another list', async () => {
    const open = async () => {
      await page.click(row('MSFT'), { button: 'right' });
      await page.waitForSelector('.menu-pop');
    };
    const item = (await readMenu(page, open)).find((x) => x.id === 'watchlist.moveTo' && x.label === 'Energy');
    t.ok(item, 'no entry');
    await clickItem(page, open, item);
    await drawn(page);
    t.equal([await shown(page), await other('l3')], ['A:AAPL,NVDA B:TSLA,AMZN C:GOOG', ':MSFT'], 'moved');
    await undo();
    t.equal([await shown(page), await other('l3')], [START, ':'], 'undone');
  });

  await t.step('Ctrl+C and Ctrl+V: symbols go through the clipboard, below the row', async () => {
    await page.click(row('AAPL'));
    await page.click(row('TSLA'), { modifiers: ['Shift'] });
    await page.keyboard.press('Control+c');
    await toast('copied');
    t.equal(await page.evaluate(() => navigator.clipboard.readText()), 'NASDAQ:AAPL,NASDAQ:NVDA,NASDAQ:TSLA', 'with their exchanges');
    await page.keyboard.press('Escape');
    await page.evaluate(() => navigator.clipboard.writeText('NYSE:F\nAAPL\nNOSUCH:THING\nNYSE:GM\ntest\n'));
    await page.click(row('AAPL'));
    await page.locator(row('AAPL')).focus();
    await page.keyboard.press('Control+v');
    await toast('3 symbols added');
    t.ok((await page.locator('.toast', { hasText: '3 symbols added' }).textContent()).includes('Not known: NOSUCH:THING'), 'only what is not known is named');
    t.equal(await shown(page), 'A:MSFT,AAPL,F,GM,TEST,NVDA B:TSLA,AMZN C:GOOG', 'below the row');
    await undo();
    t.equal(await shown(page), START, 'one step');
  });

  await t.step('the search takes several with commas between them', async () => {
    await run(page, 'watchlist.addSymbol', { section: 2 });
    await page.fill('.search-dialog .search-input', 'NYSE:F, NYSE:GM');
    await page.waitForSelector('.search-dialog [data-several="2"]');
    await t.shot(page, 'search-several');
    await page.keyboard.press('Shift+Enter');
    await page.waitForSelector('.search-dialog', { state: 'detached' });
    await toast('2 symbols added');
    t.equal(await shown(page), 'A:MSFT,AAPL,NVDA B:TSLA,AMZN C:F,GM,GOOG', 'into the section');
    await undo();
  });

  await t.step('an order for good says so and is taken back with a click', async () => {
    await run(page, 'watchlist.sort', { key: 'symbol' });
    await toast('new order');
    t.equal(await shown(page), 'A:AAPL,MSFT,NVDA B:AMZN,TSLA C:GOOG', 'sorted');
    await page.locator('.toast .toast-action').last().click();
    await drawn(page);
    t.equal(await shown(page), START, 'as it was');
  });
  await t.step('all notes in one list: search, menu, delete', async () => {
    for (const [symbol, text] of [['US:NVDA', 'Bought after the split\nStop below 100'], ['US:TSLA', 'Too expensive']]) {
      await run(page, 'note.edit', { symbol });
      await page.fill('.note-dialog textarea', text);
      await page.click('.note-dialog .btn.primary');
      await page.waitForSelector('.note-dialog', { state: 'detached' });
    }
    await run(page, 'note.all');
    const items = () => page.locator('.note-item').evaluateAll((l) => l.map((e) => e.dataset.symbol));
    await page.locator('.note-item').nth(1).waitFor();
    t.equal((await items()).sort(), ['US:NVDA', 'US:TSLA'], 'both');
    await t.shot(page, 'notes');
    await page.fill('.note-all input', 'stop split');
    t.equal(await items(), ['US:NVDA'], 'all words, in any order');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.note-dialog');
    t.ok((await page.inputValue('.note-dialog textarea')).startsWith('Bought'), 'Enter goes on writing');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.note-dialog', { state: 'detached' });
    await page.fill('.note-all input', '');
    const open = async () => {
      await page.locator('.note-item[data-symbol="US:TSLA"]').click({ button: 'right' });
      await page.waitForSelector('.menu-pop');
    };
    await open();
    await t.shot(page, 'notes-menu');
    await closeMenus(page);
    const seen = { clicked: [], disabled: [], failures: [] };
    const again = async (p) => { await run(p, 'note.all'); await p.waitForSelector('.note-item'); };
    await clickEvery(t, page, 'note.item', open, {
      'note.edit': { after: async (p) => { await p.waitForSelector('.note-dialog'); await p.keyboard.press('Escape'); await p.waitForSelector('.note-dialog', { state: 'detached' }); } },
      'note.open': plain(() => window.__chartwick.chart().symbol, { after: again }),
      'watchlist.addTo': plain(lists, { radio: true, undo: false }),
      'watchlist.new': plain(lists, { click: async (p, o, item) => { await clickItem(p, o, item); await p.fill('.dialog-form input', 'From a note'); await p.keyboard.press('Enter'); } }),
      'watchlist.flag': plain(() => window.__chartwick.store.get().prefs['watch.flags'] ?? {}),
      'note.copy': copies((text) => text === 'Too expensive'),
      'symbol.copy': copies((text) => text === 'US:TSLA'),
      'note.delete': { click: async (p, o, item) => { await clickItem(p, o, item); await p.locator('.dialog .btn.danger').last().click(); await p.waitForFunction(() => !document.querySelector('.note-item[data-symbol="US:TSLA"]')); } },
    }, seen);
    t.equal(seen.failures, [], 'failures');
    t.equal(await items(), ['US:NVDA'], 'the other one stays');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.note-all', { state: 'detached' });
  });
  await page.context().close();

  await t.step('on a phone, in Chinese: no shelf, the menu has it', async () => {
    const zh = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await zh.evaluate(() => window.__chartwick.panels.open('watchlist'));
    await zh.waitForSelector('.wl-row');
    await zh.evaluate(() => {
      const el = document.querySelector('.wl-row');
      const r = el.getBoundingClientRect();
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 40, clientY: r.top + 10 }));
    });
    await zh.locator('.menu-item', { hasText: '移到别的列表' }).first().waitFor();
    await t.shot(zh, 'phone-menu');
  });
}

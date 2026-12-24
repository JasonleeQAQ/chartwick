import { checks, isBelow, plain, run, serverHelpers } from '../checks-panels.mjs';
import { PHONE, ready, until } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, copies, dialog, drawn, longPress } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const hidden = () => window.__chartwick.store.get().prefs['details.view']?.hidden ?? [];

const order = () => window.__chartwick.store.get().prefs['details.view']?.order?.join() ?? '';
const usual = (page) => page.evaluate(() => window.__chartwick.store.update((s) => { const { order: _, ...rest } = s.prefs['details.view'] ?? {}; s.prefs['details.view'] = rest; }));

export const detailChecks = {
  ...checks,
  'details.copy': copies((text) => text.length > 0 && !text.includes('\t')),
  'details.copyBlock': copies((text) => text.split('\n').length > 1 && text.split('\n').every((l) => l.split('\t').length === 2 && l.split('\t')[1] !== '')),
  'details.goTo': plain(() => JSON.stringify(window.__chartwick.chart().visibleTimeRange()), { before: (page) => run(page, 'chart.first'), after: (page) => run(page, 'chart.latest') }),
  'details.refresh': {
    click: async (page, open, item) => {
      
      await Promise.all([page.waitForResponse((r) => new URL(r.url()).pathname === '/api/stats'), clickItem(page, open, item)]);
    },
  },
  'details.enlarge': dialog('.dt-dialog'),
  'details.plot': { read: () => window.__chartwick.chart().plugin('indicators').list().map((i) => i.id), want: (_i, before, now) => now.length === before.length + 1 },
  'note.edit': dialog('.note-dialog'),
  'symbol.copy': copies((text) => /^[A-Z]+:[A-Z.-]+$/.test(text)),
  'details.toggle': plain(hidden, { after: (page) => page.evaluate(() => window.__chartwick.store.update((s) => { s.prefs['details.view'] = { ...s.prefs['details.view'], hidden: [] }; })) }),
  'details.move': plain(order, { after: usual }),
  'details.order.reset': plain(order),
  'details.hide': plain(hidden, { after: (page) => page.evaluate(() => window.__chartwick.store.update((s) => { s.prefs['details.view'] = { ...s.prefs['details.view'], hidden: [] }; })) }),
  'details.below': plain(isBelow, { after: async (page) => { await run(page, 'details.below'); await page.evaluate(() => window.__chartwick.panels.open('details')); } }),
  'chart.interval': plain(() => window.__chartwick.chart().tf, { before: (page) => page.evaluate(() => window.__chartwick.workspace.setInterval('5m')), after: async (page) => { await page.evaluate(() => window.__chartwick.workspace.setInterval('1D')); await ready(page); } }),
  'indicator.add': { read: () => window.__chartwick.chart().plugin('indicators').list().map((i) => i.id), want: (_i, before, now) => now.length === before.length + 1 },
};

/** The details of a symbol: figures from its bars, below the watchlist and as a panel. */
export default async function (t) {
  t.expected.push(/status of 502/, /status of 404/); // US:NONE
  const page = await t.open();
  const block = (id, root = '[data-panel="details"]') => `${root} .dt-block[data-block="${id}"]`;
  const api = (path) => page.evaluate(async (p) => (await fetch(p)).json(), path);
  const show = async (symbol, tf = '1D') => {
    await page.evaluate(([s, i]) => { window.__chartwick.workspace.setSymbol(s); window.__chartwick.workspace.setInterval(i); }, [symbol, tf]);
    await ready(page);
  };
  await show('US:AAPL');

  await t.step('below the watchlist, from the start', async () => {
    await page.waitForSelector(block('performance', '.dt-below') + ' .dt-tile');
    await page.waitForTimeout(300);
    await t.shot(page, 'below');
    const b = await page.locator('.dt-edge').boundingBox();
    const height = () => page.locator('.dt-below').evaluate((e) => e.clientHeight);
    const before = await height();
    await page.mouse.move(b.x + 80, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + 80, b.y + b.height / 2 - 60, { steps: 5 });
    await page.mouse.up();
    t.ok(Math.abs((await height()) - before - 60) < 3, `dragged from ${before} to ${await height()}`);
    await page.reload();
    await ready(page);
    await page.waitForSelector('.dt-below .dt-tile');
    t.ok(Math.abs((await height()) - before - 60) < 3, 'the height is kept');
    await page.locator('.dt-edge').dblclick({ position: { x: 80, y: 2 } });
    t.ok(Math.abs((await height()) - before) < 3, 'a double click sets it back');
  });

  await t.step('the menu of the list takes it away and brings it back', async () => {
    const open = async () => {
      await page.click('.wl-cols', { button: 'right', position: { x: 60, y: 8 } });
      await page.waitForSelector('.menu-pop');
    };
    for (const want of [false, true]) {
      await open();
      await page.click('.menu-item[data-item="details.below"]');
      await closeMenus(page);
      t.equal(await page.evaluate(isBelow), want, 'shown');
    }
  });

  await page.evaluate(() => window.__chartwick.panels.setSize('right', 340));
  await t.step('the panel of its own: price, state of the market, ranges', async () => {
    await page.click('[data-panel-button="details"]');
    await page.waitForSelector(`${block('risk')} .dt-line`);
    await page.waitForSelector(`${block('rating')} .dt-gauge`);
    await page.waitForSelector(`${block('seasons')} .dt-year`);
    await page.waitForTimeout(300);
    await t.shot(page, 'panel');
    const s = await api('/api/stats?symbol=US:AAPL');
    const number = async (sel) => Number((await page.locator(sel).first().textContent()).replace(/[^\d.-]/g, ''));
    const last = await number(`${block('price')} .dt-last`);
    t.ok(last > 0, 'no price');
    t.ok(/market|hours/i.test(await page.locator(`${block('price')} .dt-state`).textContent()), 'the state of the market');
    const chg = (last - s.day.before) / s.day.before;
    t.ok((await page.locator(`${block('price')} .dt-chg`).textContent()).includes(`${(chg * 100).toFixed(2)}%`), 'the change');
    const texts = await page.locator(`${block('ranges')} .dt-range-text b`).allTextContents();
    t.equal(texts.map((x) => Number(x.replace(/,/g, '')).toFixed(2)), [s.day.low, s.day.high, s.low52.price, s.high52.price].map((x) => x.toFixed(2)), 'ends of the ranges');
    const at = await page.locator(`${block('ranges')} .dt-mark`).nth(1).evaluate((e) => parseFloat(e.style.left));
    t.ok(Math.abs(at - (100 * (last - s.low52.price)) / (s.high52.price - s.low52.price)) < 0.2, `the mark is at ${at} %`);
  });

  await t.step('performance is that of the bars on the chart', async () => {
    const want = await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const { bars } = c.data;
      const last = bars.at(-1);
      const from = new Date(last.time * 1000);
      const year = from.getUTCFullYear();
      let base = null;
      for (const b of bars) if (new Date(b.time * 1000).getUTCFullYear() < year) base = b;
      return base && 100 * (last.close / base.close - 1);
    });
    const text = await page.locator(`${block('performance')} [data-span="YTD"] b`).textContent();
    if (want !== null) t.ok(Math.abs(parseFloat(text) - want) < 0.02, `YTD ${text}, by the chart ${want}`);
    t.equal(await page.locator(`${block('performance')} .dt-tile`).evaluateAll((l) => l.map((e) => e.dataset.span)), ['1W', '1M', '3M', '6M', 'YTD', '1Y', '5Y', 'All'], 'spans');
  });

  await t.step('the rating follows the interval; all votes can be read', async () => {
    const said = (id) => page.locator(`${block('rating')} [data-gauge="${id}"]`).getAttribute('data-grade');
    for (const tf of ['1h', '1W', '1D']) {
      await page.click(`${block('rating')} [data-tf="${tf}"]`);
      const r = await api(`/api/stats/rating?symbol=US:AAPL&tf=${tf}`);
      const grade = (v) => (v < -0.5 ? 'strongSell' : v < -0.1 ? 'sell' : v <= 0.1 ? 'neutral' : v <= 0.5 ? 'buy' : 'strongBuy');
      await until(page, ([sel, g]) => document.querySelector(sel)?.dataset.grade === g, [`${block('rating')} [data-gauge="all"]`, grade(r.rating)]);
      t.equal([await said('averages'), await said('oscillators')], [grade(r.averages), grade(r.oscillators)], `parts at ${tf}`);
      t.equal(await page.locator(`${block('rating')} .dt-chip.on`).textContent(), tf, 'chosen');
    }
    await page.click(`${block('rating')} [data-act="votes"]`);
    await drawn(page);
    t.equal(await page.locator(`${block('rating')} .dt-vote`).count(), 26, 'votes');
    await page.locator(`${block('rating')}`).scrollIntoViewIfNeeded();
    await page.locator(block('rating')).screenshot({ path: `${t.out}/votes.png` });
  });

  await t.step('seasons: years come and go, the pointer reads a day, the table', async () => {
    const lines = () => page.locator(`${block('seasons')} .dt-year`).count();
    t.equal(await lines(), 4, 'years at first');
    const chips = page.locator(`${block('seasons')} [data-year]`);
    await chips.nth(5).click();
    await drawn(page);
    t.equal(await lines(), 5, 'one more');
    await chips.nth(5).click();
    await drawn(page);
    t.equal(await lines(), 4, 'one less');
    await page.locator(`${block('seasons')} svg.dt-seasons`).scrollIntoViewIfNeeded();
    const b = await page.locator(`${block('seasons')} svg.dt-seasons`).boundingBox();
    await page.mouse.move(b.x + b.width * 0.4, b.y + 60);
    await drawn(page);
    t.ok(/^[A-Z][a-z]{2} \d+$/.test(await page.locator(`${block('seasons')} .dt-when`).textContent()), 'no day is named');
    await page.locator(block('seasons')).screenshot({ path: `${t.out}/seasons.png` });
    await page.click(`${block('seasons')} [data-mode="table"]`);
    await drawn(page);
    const s = await api('/api/stats/seasons?symbol=US:AAPL');
    t.equal(await page.locator(`${block('seasons')} tbody tr`).count(), Math.min(10, s.years.filter((y) => y.total !== null || y.months.some((m) => m !== null)).length), 'years in the table');
    const cell = await page.locator(`${block('seasons')} tbody tr`).nth(1).locator('td').first().textContent();
    t.equal(cell, s.years[1].months[0].toFixed(1), 'January of last year');
    await page.locator(block('seasons')).screenshot({ path: `${t.out}/seasons-table.png` });
  });

  await t.step('the blocks are put in another order, by their titles and by the menu', async () => {
    const blocks = () => page.locator('[data-panel="details"] .dt-block:not([hidden])').evaluateAll((l) => l.map((e) => e.dataset.block));
    const before = await blocks();
    const [, first, second, third] = before;
    await page.evaluate(() => { document.querySelector('[data-panel="details"] .dt').scrollTop = 0; });
    const title = async (id) => page.locator(`${block(id)} .dt-title`).boundingBox();
    const drag = async (keep) => {
      const [a, b] = [await title(second), await title(first)];
      await page.mouse.move(a.x + 10, a.y + 6);
      await page.mouse.down();
      await page.mouse.move(a.x + 10, a.y - 10, { steps: 3 });
      await page.mouse.move(b.x + 10, b.y, { steps: 5 });
      t.ok(await page.locator('[data-panel="details"] .dt-drop').isVisible(), 'no line where it goes');
      if (keep) await t.shot(page, 'block-drag');
      else await page.keyboard.press('Escape');
      await page.mouse.up();
      await drawn(page);
    };
    await drag(false);
    t.equal(await blocks(), before, 'Escape leaves them');
    await drag(true);
    t.equal((await blocks()).slice(1, 4), [second, first, third], 'dragged');
    await page.waitForTimeout(700);
    await page.reload();
    await ready(page);
    // The list has to have been there once, or there is nothing below it to switch off later.
    await page.evaluate(() => window.__chartwick.panels.open('watchlist'));
    await page.waitForSelector('.dt-below .dt-title');
    await page.evaluate(() => window.__chartwick.panels.open('details'));
    await page.waitForSelector(`${block(third)} .dt-title`);
    t.equal((await blocks()).slice(1, 4), [second, first, third], 'after a reload');
    const menu = async (text) => {
      await page.locator(`${block(first)} .dt-title`).click({ button: 'right' });
      await page.locator('.menu-item', { hasText: text }).click();
      await drawn(page);
    };
    await menu('Move block down');
    t.equal((await blocks()).slice(1, 4), [second, third, first], 'down by the menu');
    await menu('Blocks in the usual order');
    t.equal(await blocks(), before, 'as they were');
    // Drawn before the blocks around it were known.
    await page.locator(`${block(first)} .dt-range-text b`).first().click({ button: 'right' });
    await page.waitForSelector('.menu-pop');
    const said = await page.locator('.menu-pop .menu-item').allTextContents();
    t.equal(['Move block up', 'Move block down'].map((x) => said.some((s) => s.includes(x))), [false, true], 'the first block goes down only');
    await closeMenus(page);
  });

  await t.step('every entry of the menus', async () => {
    await serverHelpers(page);
    const seen = { clicked: [], disabled: [], failures: [] };
    const on = (sel) => async () => {
      await page.locator(sel).first().click({ button: 'right' });
      await page.waitForSelector('.menu-pop');
    };
    await on(`${block('ranges')} .dt-range-text b`)();
    await t.shot(page, 'menu');
    await closeMenus(page);
    await clickEvery(t, page, 'an end of a range', on(`${block('ranges')} .dt-range-text b`), detailChecks, seen);
    const ids = ['details.copy', 'details.copyBlock', 'details.goTo', 'indicator.add', 'chart.interval', 'alert.create', 'details.hide', 'details.move'];
    await clickEvery(t, page, 'a tile', on(`${block('performance')} .dt-tile`), detailChecks, seen, ids);
    await clickEvery(t, page, 'a gauge', on(`${block('rating')} .dt-gauge.averages`), detailChecks, seen, ids);
    await clickEvery(t, page, 'a vote', on(`${block('rating')} [data-vote="sma50"]`), detailChecks, seen, ids);
    await clickEvery(t, page, 'a month', on(`${block('seasons')} tbody td.total`), detailChecks, seen, ids);
    await clickEvery(t, page, 'a line', on(`${block('risk')} .dt-line`), detailChecks, seen, ids);
    await clickEvery(t, page, 'the price', on(`${block('price')} .dt-last`), detailChecks, seen, ids);
    await clickEvery(t, page, 'a heading', on(`${block('facts')} .dt-title`), detailChecks, seen, ids);
    await page.click(`${block('facts')} .dt-menu`);
    t.ok((await page.locator('.menu-pop .menu-item').count()) > 4, 'the button opens the menu');
    await closeMenus(page);
    t.equal(seen.failures, [], 'failures');
    t.equal(seen.disabled, [], 'greyed out');
  });

  await t.step('it follows the chart; what a market has nothing of is left out', async () => {
    await show('TVC:SPX');
    await until(page, (sel) => document.querySelector(sel)?.textContent.includes('SPX'), block('price'));
    await page.waitForSelector(`${block('risk')} .dt-line`);
    await t.shot(page, 'index');
    t.ok(!(await page.locator(block('risk')).textContent()).includes('Beta'), 'the index has a beta against itself');
    await show('BITSTAMP:BTCUSD');
    await until(page, (sel) => document.querySelector(sel)?.textContent.includes('weekly returns'), block('risk'));
    await page.waitForTimeout(300);
    await t.shot(page, 'coin');
    await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:NONE'));
    await until(page, (sel) => document.querySelector(sel)?.textContent.includes('does not answer'), block('ranges'));
    await page.waitForTimeout(300);
    await t.shot(page, 'refused');
    await show('US:AAPL');
    await until(page, (sel) => document.querySelector(sel)?.textContent.includes('AAPL'), block('price'));
  });

  await t.step('there and back at once: it stays with the chart', async () => {
    await page.evaluate(() => { const w = window.__chartwick.workspace; w.setSymbol('US:MSFT'); w.setSymbol('US:AAPL'); });
    await page.waitForTimeout(600); // longer than it rests before it follows
    const shown = await page.locator(block('price')).textContent();
    t.ok(shown.includes('AAPL') && !shown.includes('MSFT'), `the chart has AAPL, the details: ${shown.slice(0, 40)}`);
  });

  await t.step('the state of the market goes by the clock', async () => {
    const p = await t.open();
    await p.evaluate(() => { window.__chartwick.workspace.setSymbol('US:AAPL'); window.__chartwick.panels.open('details'); });
    const state = p.locator(`${block('price')} .dt-state`).first();
    await state.waitFor();
    for (const [time, words] of [['2026-12-16T15:00:00Z', 'Market open'], ['2026-12-16T22:00:00Z', 'After hours'], ['2026-12-19T15:00:00Z', 'Market closed']]) {
      await p.clock.setFixedTime(new Date(time));
      await state.filter({ hasText: words }).waitFor({ timeout: 65_000 });
    }
    await p.close();
  });

  await t.step('light and Chinese', async () => {
    const p = await t.open({ lang: 'zh-CN', theme: 'light' });
    await p.evaluate(() => { window.__chartwick.panels.setSize('right', 300); window.__chartwick.panels.open('details'); window.__chartwick.store.update((s) => { s.prefs['details.view'] = {}; }); });
    await p.waitForSelector(`${block('seasons')} .dt-year`);
    await p.waitForSelector(`${block('rating')} .dt-gauge`);
    await p.waitForTimeout(400);
    await t.shot(p, 'light');
    await p.locator('.dt').first().evaluate((e) => (e.scrollTop = 520));
    await p.locator('[data-panel="details"] .dt').evaluate((e) => (e.scrollTop = 520));
    await drawn(p);
    await t.shot(p, 'light-more');
    await p.close();
  });

  await t.step('a phone: the panel fills the screen, a long press opens the menu', async () => {
    const p = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN' });
    await p.evaluate(() => window.__chartwick.panels.open('watchlist'));
    await p.waitForSelector('.wl-row');
    t.equal(await p.evaluate(isBelow), false, 'below the list on a phone');
    await p.evaluate(() => window.__chartwick.panels.open('details'));
    await p.waitForSelector(`${block('performance')} .dt-tile`);
    await p.waitForSelector(`${block('rating')} .dt-gauge`);
    await p.waitForTimeout(400);
    await t.shot(p, 'phone');
    const wide = await p.evaluate(() => { const e = document.querySelector('[data-panel="details"] .dt'); return e.scrollWidth - e.clientWidth; });
    t.equal(wide, 0, 'it scrolls sideways');
    await p.locator(`${block('performance')} .dt-tile`).first().scrollIntoViewIfNeeded();
    const b = await p.locator(`${block('performance')} .dt-tile`).first().boundingBox();
    await longPress(p, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
    await t.shot(p, 'phone-menu');
    t.ok((await p.locator('.menu-sheet .menu-item').count()) >= 6, 'entries');
    await closeMenus(p);
    await p.locator('[data-panel="details"] .dt').evaluate((e) => (e.scrollTop = 1100));
    await drawn(p);
    await t.shot(p, 'phone-more');
    await p.close();
  });
}

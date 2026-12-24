import { checks, run } from '../checks-panels.mjs';
import { PHONE, until } from '../lib.mjs';
import { clickEvery, closeMenus, longPress } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const calm = (page) => page.waitForFunction(() => document.querySelector('.mk-grid:not(.busy)') && (document.querySelector('.mk-row') || !document.querySelector('.mk-none').hidden));
const item = (text) => `.menu-item:has(.menu-label:text-is("${text}"))`;
const screenNow = () => window.__chartwick.store.get().prefs['markets.screen'];
/** What the server says to the same question, and the rows of the page */
const api = (page, q) => page.evaluate(async (x) => { const r = await fetch(`/api/markets/stocks?limit=2000&${x}`); return { status: r.status, ...(await r.json()) }; }, q);
const field = (name) => `.mk-cond [name="${name}"]`;

/** Conditions that compare: with a number, with another column, crosses; columns with a length of one's own */
export default async function (t) {
  const page = await t.open();
  await run(page, 'markets.screener');
  await until(page, async () => { const x = (await (await fetch('/api/markets/stocks?limit=1&cols=rsi')).json()).technical; return x?.stocks > 1000 && !x.left; }, undefined, { timeout: 300_000 });
  const fresh = async () => { await closeMenus(page); await run(page, 'markets.newScreen'); await calm(page); };
  const open = async (column) => { await run(page, 'markets.condition', { column }); await page.waitForSelector('.mk-cond'); };
  const apply = async (key, words) => {
    await page.click('.mk-cond button[type="submit"]');
    await page.waitForSelector(`[data-cond="${key}"]:has-text("${words}")`);
    await calm(page);
  };
  /** The page lists as many as the server counts, and each row fits. */
  const same = async (q, fits, what) => {
    const want = await api(page, q);
    t.equal(want.status, 200, `the server takes ${q}`);
    await page.waitForFunction((n) => Number(document.querySelector('.mk-grid').getAttribute('aria-rowcount')) - 1 === n, want.total);
    t.ok(want.total > 0 && want.rows.every(fits), `${what}: ${want.total} rows, ${JSON.stringify(want.rows.find((r) => !fits(r)))?.slice(0, 200)}`);
    return want;
  };
  await fresh();

  await t.step('the price above an average of a length that is typed', async () => {
    await open('price');
    await page.selectOption(field('op'), 'gt');
    await page.selectOption(field('right'), 'ema.');
    await page.fill(field('days'), '50');
    await t.shot(page, 'form-column');
    await apply('price gt ema.50', 'Price > EMA 50');
    await same('f=price:gt:ema.50&cols=ema.50', (r) => r.price > r.tech['ema.50'], 'above the average');
    await t.shot(page, 'above-average');
  });

  await t.step('outside of two numbers, equal to one, beside the range of the same column', async () => {
    await fresh();
    await open('rsi');
    await page.selectOption(field('op'), 'out');
    await page.fill(field('from'), '70');
    await page.fill(field('to'), '30');
    await page.click('.mk-cond button[type="submit"]');
    await page.waitForSelector('.mk-wrong:has-text("smaller one first")');
    await page.fill(field('from'), '30');
    await page.fill(field('to'), '70');
    await apply('rsi out 30,70', 'RSI < 30 or > 70');
    await same('f=rsi:out:30,70&cols=rsi', (r) => r.tech.rsi < 30 || r.tech.rsi > 70, 'outside');
    await fresh();
    await open('rsi');
    await page.selectOption(field('op'), 'eq');
    await page.fill(field('number'), '50');
    await apply('rsi eq 50', 'RSI = 50');
    await same('f=rsi:eq:50&cols=rsi', (r) => r.tech.rsi >= 49.5 && r.tech.rsi < 50.5, 'equal');
    await open('rsi');
    t.equal(await page.inputValue(field('op')), 'range', 'the range of the column is another condition');
    await page.fill(field('from'), '50');
    await apply('rsi', 'RSI ≥ 50');
    await same('f=rsi:eq:50&f=rsi:50:&cols=rsi', (r) => r.tech.rsi >= 50 && r.tech.rsi < 50.5, 'both');
    t.equal(await page.locator('.mk-bar [data-cond]').count(), 2, 'two conditions');
  });

  await t.step('one average crosses another within some days; it is changed and taken away', async () => {
    await fresh();
    await page.click('[data-pill="add"]');
    await page.click(item('Exponential average (EMA)…'));
    await page.waitForSelector('.mk-cond');
    await page.fill(field('own'), '20');
    await page.selectOption(field('op'), 'up');
    await page.selectOption(field('right'), 'ema.');
    await page.fill(field('days'), '50');
    await page.selectOption(field('bars'), '5');
    await t.shot(page, 'form-cross');
    await apply('ema.20 up ema.50', 'EMA 20 crosses above EMA 50 (5 days)');
    const want = await same('f=ema.20:up:ema.50:5&cols=ema.20,ema.50', (r) => r.tech['ema.20'] !== undefined, 'crossed');
    const one = await api(page, 'f=ema.20:up:ema.50');
    t.ok(one.total <= want.total, `${one.total} on the last day, ${want.total} in five`);
    await t.shot(page, 'crossed');
    await page.click('[data-cond="ema.20 up ema.50"] .mk-pill-main');
    await page.waitForSelector('.mk-cond');
    t.equal([await page.inputValue(field('own')), await page.inputValue(field('op')), await page.inputValue(field('days')), await page.inputValue(field('bars'))], ['20', 'up', '50', '5'], 'as it was');
    await page.selectOption(field('op'), 'down');
    await apply('ema.20 down ema.50', 'EMA 20 crosses below EMA 50');
    t.equal(await page.locator('.mk-bar [data-cond]').count(), 1, 'in its place');
    await page.click('[data-cond="ema.20 down ema.50"] .mk-pill-x');
    await page.waitForSelector('.mk-bar [data-cond]', { state: 'detached' });
  });

  await t.step('a length out of bounds and a wrong number are told', async () => {
    await open('price');
    await page.selectOption(field('op'), 'gt');
    await page.fill(field('number'), 'many');
    await page.click('.mk-cond button[type="submit"]');
    await page.waitForSelector('.mk-wrong:has-text("Not a number")');
    await page.selectOption(field('right'), 'sma.');
    await page.fill(field('days'), '500');
    await page.click('.mk-cond button[type="submit"]');
    await page.waitForSelector('.mk-wrong:has-text("Whole days from 2 to 200")');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.mk-cond', { state: 'detached' });
  });

  await t.step('a column of a length, from the menu of the columns; another length from its head', async () => {
    await fresh();
    await page.click('[data-pill="columns"]');
    await page.click(item('Simple average (SMA)…'));
    await page.fill('.dialog input', '300');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.dialog :text("Whole days from 2 to 200")');
    await page.fill('.dialog input', '100');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.mk-head [data-col="sma.100"]:has-text("SMA 100")');
    await calm(page);
    await page.waitForFunction(() => /\d/.test(document.querySelector('.mk-row [data-col="sma.100"]').textContent));
    await run(page, 'markets.sort', { column: 'sma.100' });
    await calm(page);
    await page.click('.mk-head [data-col="sma.100"]', { button: 'right' });
    await page.hover(item('Length'));
    await t.shot(page, 'menu-length');
    await page.click(item('20 days'));
    await page.waitForSelector('.mk-head [data-col="sma.20"][aria-sort]');
    t.equal((await page.evaluate(screenNow)).sort, 'sma.20', 'the order goes with it');
    await t.shot(page, 'column');
  });

  await t.step('not more than the server takes', async () => {
    await run(page, 'markets.newScreen');
    for (const days of [5, 10, 20, 50, 100, 200, 30, 40]) await page.evaluate((n) => { const { store } = window.__chartwick; store.update((s) => { const v = s.prefs['markets.screen']; s.prefs['markets.screen'] = { ...v, cols: [...v.cols, `ema.${n}`] }; }); }, days);
    await run(page, 'markets.columnOwn', { family: 'sma' });
    await page.waitForSelector('.dialog input');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.toast:has-text("8 columns")');
    t.equal((await page.evaluate(screenNow)).cols.filter((c) => c.includes('.')).length, 8, 'eight');
    await fresh();
  });

  const seen = { clicked: [], disabled: [], failures: [] };
  const typed = { after: async (p) => { await p.waitForSelector('.dialog input'); await p.keyboard.press('Escape'); await p.waitForSelector('.dialog', { state: 'detached' }); } };
  const withRsi = async (p) => { await run(p, 'markets.columnSet', { set: 'technical' }); await p.waitForSelector('.mk-head [data-col="rsi"]'); await calm(p); };
  const own = {
    ...checks,
    'markets.columnLength': { read: screenNow, undo: false, radio: true, after: async (p, x) => { if (/Another|其他/.test(x.label)) await typed.after(p); await withRsi(p); } },
    'markets.columnOwn': typed,
  };
  // "Another length…" changes nothing until something is typed.
  const other = { ...own, 'markets.columnLength': typed };
  const isOther = (x) => /Another|其他/.test(x.label);
  const rightHead = async () => { await withRsi(page); await page.click('.mk-head [data-col="rsi"]', { button: 'right' }); await page.waitForSelector('.menu-pop'); };
  await t.step('every entry: the length of a column', async () => {
    await clickEvery(t, page, 'markets.header, RSI', rightHead, own, seen, (x) => /columnLength|columnOwn/.test(x.id) && !isOther(x));
    await clickEvery(t, page, 'markets.header, RSI', rightHead, other, seen, isOther);
  });
  await page.context().close();

  await t.step('on a phone, in Chinese, light', async () => {
    const zh = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await run(zh, 'markets.screener');
    await calm(zh);
    await run(zh, 'markets.condition', { column: 'price' });
    await zh.waitForSelector('.mk-cond');
    await zh.selectOption(field('op'), 'up');
    await zh.selectOption(field('right'), 'sma.');
    await zh.fill(field('days'), '50');
    await t.shot(zh, 'phone-form');
    const box = await zh.locator('.mk-cond').boundingBox();
    t.ok(box.x >= 0 && box.x + box.width <= 390, `the form is at ${box.x}, ${box.width} wide`);
    await zh.tap('.mk-cond button[type="submit"]');
    await zh.waitForSelector('[data-cond="price up sma.50"]:has-text("上穿 SMA 50")');
    await calm(zh);
    await t.shot(zh, 'phone');
    await run(zh, 'markets.newScreen');
    const press = async () => {
      await withRsi(zh);
      const head = zh.locator('.mk-head [data-col="rsi"]');
      await head.scrollIntoViewIfNeeded();
      const b = await head.boundingBox();
      await longPress(zh, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
    };
    await clickEvery(t, zh, 'markets.header, RSI, long press', press, own, seen, (x) => x.id === 'markets.columnLength' && !isOther(x));
  });
  console.log(`    ${seen.clicked.length} entries clicked`);
  t.equal(seen.failures, [], 'entries that failed');
}

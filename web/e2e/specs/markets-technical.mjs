import { readFileSync } from 'node:fs';
import { checks, plain, run, serverHelpers } from '../checks-panels.mjs';
import { PHONE, until } from '../lib.mjs';
import { clickEvery, closeMenus, copies, longPress, readMenu } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const INDICATORS = ['rating', 'ratingAvg', 'ratingOsc', 'rsi', 'stoch', 'cci', 'adx', 'momentum', 'ao', 'macd', 'macdSignal', 'macdHist', 'candles'];
const TREND = ['sma20', 'sma50', 'sma200', 'ema20', 'ema50', 'ema200', 'smaCross', 'bollPos', 'bollWidth', 'keltPos', 'atr', 'atrPct'];
const PERFORMANCE = ['perfW', 'perfM', 'perf3M', 'perf6M', 'perfYtd', 'perfY', 'volatW', 'volatM', 'volatY', 'newHigh', 'newLow'];
const ALL = [...INDICATORS, ...TREND, ...PERFORMANCE];

const screenNow = () => window.__chartwick.store.get().prefs['markets.screen'] ?? null;
const calm = (page) => page.waitForFunction(() => document.querySelector('.mk-grid:not(.busy) .mk-row') && !document.querySelector('.mk-grid.busy'));
const found = (page) => page.waitForTimeout(80).then(() => page.waitForFunction(() => !document.querySelector('.mk-grid.busy')));
const api = (page, query) => page.evaluate(async (q) => (await fetch(`/api/markets/stocks?${q}`)).json(), query);
const reset = (page) => page.evaluate(() => window.__chartwick.store.update((s) => { delete s.prefs['markets.screen']; }));
const cells = (page, col) => page.locator(`.mk-row .mk-cell[data-col="${col}"]`).allTextContents();
const status = (page) => page.textContent('.mk-status');
const item = (label) => `.menu-item:has(.menu-label:text-is("${label}"))`;
const back = { after: (page) => reset(page).then(() => page.waitForTimeout(150)) };

/** The columns, conditions and ready-made screens that come from daily bars. */
export default async function (t) {
  const page = await t.open();
  await serverHelpers(page);
  const seen = { clicked: [], disabled: [], failures: [] };

  await t.step('every column has values, and the page says of how many stocks and of which day', async () => {
    await run(page, 'markets.screener');
    await until(page, async () => { const r = await (await fetch('/api/markets/stocks?limit=1&cols=rsi')).json(); return r.state === 'ok' && r.technical.stocks > 1000 && !r.technical.left; }, undefined, { timeout: 240_000 });
    await run(page, 'markets.columnSet', { set: 'technical' });
    await calm(page);
    await page.waitForFunction(() => /technical values: 1,\d{3} of 1,\d{3}, Dec 16 so far/.test(document.querySelector('.mk-status').textContent));
    await page.waitForTimeout(200);
    await t.shot(page, 'indicators');
    const { rows, technical } = await api(page, `limit=2000&cols=${ALL.join(',')}`);
    for (const id of ALL) {
      const n = rows.filter((r) => r.tech?.[id] !== undefined).length;
      t.ok(n === technical.stocks, `${id}: ${n} values of ${technical.stocks} stocks`);
    }
    t.ok(rows.length > technical.stocks, 'a few stocks have none');
    for (const set of ['trend', 'performance']) {
      await run(page, 'markets.columnSet', { set });
      await calm(page);
      await page.waitForTimeout(200);
      await t.shot(page, set);
    }
    const head = await page.locator('.mk-head [data-col="perfYtd"]').textContent();
    t.ok(head.includes('This year'), head);
  });

  await t.step('conditions: ready-made, typed, and what is left out for want of a value', async () => {
    await reset(page);
    await run(page, 'markets.columnSet', { set: 'technical' });
    await calm(page);
    await page.click('[data-pill="add"]');
    await page.waitForSelector(item('RSI'));
    await t.shot(page, 'condition-menu');
    await page.click(item('RSI'));
    await page.click('.mk-choices .btn:has-text("≤ 30")');
    await page.waitForSelector('[data-cond="rsi"]:has-text("RSI ≤ 30")');
    await found(page);
    const want = await api(page, 'f=rsi::30&limit=2000&cols=rsi');
    t.ok(want.total > 0 && want.unknown > 0, `${want.total} found, ${want.unknown} unknown`);
    t.ok((await cells(page, 'rsi')).every((x) => Number(x) <= 30), 'all are at most 30');
    const left = page.locator('.mk-unknown');
    t.equal([await left.textContent(), await left.getAttribute('data-tip')], [`${want.unknown} without a value`, `${want.unknown} left out: a value of a condition is not known`], 'told beside the conditions');
    await page.click('[data-pill="add"]');
    await page.click(item('Rating'));
    await t.shot(page, 'condition-rating');
    await page.click('.mk-choices .btn:has-text("Sell or worse")');
    await page.waitForSelector('[data-cond="rating"]:has-text("Rating Sell or worse")');
    await found(page);
    t.ok((await cells(page, 'rating')).every((x) => x === 'Sell' || x === 'Strong sell'), 'sell or strong sell');
    await page.click('.mk-head [data-col="rsi"] .mk-sort');
    await found(page);
    const rsi = (await cells(page, 'rsi')).map(Number);
    t.ok(rsi.length > 0, `${rsi.length} rows`);
    await t.shot(page, 'conditions');
  });

  await t.step('candlestick patterns by name', async () => {
    await reset(page);
    await run(page, 'markets.columnSet', { set: 'technical' });
    await calm(page);
    await run(page, 'markets.condition', { column: 'candles' });
    await page.waitForSelector(item('Any bullish'));
    await page.hover(item('Bullish pattern'));
    await page.waitForSelector(item('Hammer'));
    await t.shot(page, 'candles-menu');
    await page.click(item('Any bullish'));
    await page.waitForSelector('[data-cond="candles"]:has-text("Candles Any bullish")');
    await found(page);
    const bullish = await cells(page, 'candles');
    t.ok(bullish.length > 0 && bullish.every((x) => x !== '—'), `${bullish.length} rows with patterns`);
    const one = bullish.flatMap((x) => x.split(/, (?=[A-Z])/)).find((x) => x === 'Rising window' || x === 'Long lower shadow' || x === 'Engulfing, bullish');
    t.ok(one, `a well-known one among ${bullish.slice(0, 5)}`);
    await page.click('[data-cond="candles"] .mk-pill-main');
    await page.hover(item('Bullish pattern'));
    await page.click(item(one));
    await page.waitForSelector(`[data-cond="candles"]:has-text("${one}")`);
    await found(page);
    const rows = await cells(page, 'candles');
    t.ok(rows.length > 0 && rows.every((x) => x.includes(one)), `${rows.length} rows with ${one}`);
    await t.shot(page, 'candles');
    await page.click('[data-cond="candles"] .mk-pill-main');
    await page.click(item('No condition'));
    await page.waitForSelector('[data-cond="candles"]', { state: 'detached' });
  });

  await t.step('ready-made screens', async () => {
    for (const name of ['Rated strong buy', 'Oversold: RSI below 30', 'Overbought: RSI above 70', 'Above rising averages', 'New 20-day high', 'Narrow Bollinger bands']) {
      await page.click('[data-pill="screens"]');
      await page.click(`.menu-item:has-text("${name}")`);
      await found(page);
      t.ok((await page.locator('.mk-row').count()) > 0, `${name} finds something`);
    }
    await t.shot(page, 'quiet');
  });

  await t.step('a file with the columns', async () => {
    await reset(page);
    await run(page, 'markets.columnSet', { set: 'technical' });
    await calm(page);
    const [file] = await Promise.all([page.waitForEvent('download'), run(page, 'markets.export')]);
    await file.saveAs(`${t.out}/technical.csv`);
    const lines = readFileSync(`${t.out}/technical.csv`, 'utf8').trim().split('\r\n');
    t.ok(lines[0].includes('RSI') && lines[0].includes('Candles'), lines[0]);
    t.ok(lines.length > 1000 && lines.some((l) => l.includes('Doji')) && !lines.some((l) => l.includes('undefined')), `${lines.length} lines`);
  });

  const right = (selector) => async () => {
    await page.locator(selector).first().click({ button: 'right', position: { x: 30, y: 10 } });
    await page.waitForSelector('.menu-pop');
  };
  const own = {
    ...checks,
    'markets.sort': plain(screenNow, back),
    'markets.column': plain(screenNow, back),
    'markets.columnMove': plain(screenNow, back),
    'markets.columnSet': plain(screenNow, back),
    'markets.export': { click: async (p, open, entry) => { await open(); await Promise.all([p.waitForEvent('download'), p.click(item(entry.label))]); } },
    'markets.asHeatmap': plain(() => window.__chartwick.store.get().prefs['markets.heat'] ?? {}, {
      want: (_item, _before, now) => now.set === 'screen',
      after: async (p) => { await p.waitForSelector('.heat-canvas'); await reset(p); await run(p, 'markets.view', { tab: 'screener' }); await calm(p); },
    }),
    'markets.bar': plain(() => document.querySelector('.mk-bar').hidden, { after: (p) => run(p, 'markets.bar') }),
    'markets.copyRow': copies((text) => /\t(Strong buy|Buy|Neutral|Sell|Strong sell)\t/.test(text)),
  };
  const withColumns = async (p) => { await run(p, 'markets.columnSet', { set: 'technical' }); await calm(p); };
  const inTheMiddle = async (p) => { await withColumns(p); await run(p, 'markets.columnMove', { column: 'candles', by: -3 }); await calm(p); };
  // The condition opens the menu of patterns here.
  const names = {
    'markets.condition': {
      click: async (p, open, entry) => { await open(); await p.click(item(entry.label)); },
      after: async (p) => { await p.waitForSelector(item('Any bullish')); await closeMenus(p); },
    },
  };
  await t.step('every entry of the column menu', () =>
    clickEvery(t, page, 'markets.header, a technical column', async () => { await inTheMiddle(page); await right('.mk-head [data-col="candles"]')(); }, { ...own, ...names }, seen));
  await t.step('a row is copied in words', () =>
    clickEvery(t, page, 'markets.stock, technical columns', async () => { await withColumns(page); await right('.mk-row[aria-rowindex="3"]')(); }, own, seen, ['markets.copyRow']));
  await run(page, 'markets.close');

  await t.step('light theme', async () => {
    const light = await t.open({ theme: 'light' });
    await run(light, 'markets.screener');
    await withColumns(light);
    await light.waitForTimeout(200);
    await t.shot(light, 'light');
    await reset(light);
    await light.context().close();
  });

  await page.context().close();
  const zh = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN' });
  const finger = (selector) => async () => {
    const b = await zh.locator(selector).first().boundingBox();
    await longPress(zh, { x: b.x + Math.min(40, b.width / 2), y: b.y + b.height / 2 });
  };
  await t.step('on a phone, in Chinese', async () => {
    await run(zh, 'markets.screener');
    await withColumns(zh);
    await zh.waitForTimeout(200);
    await t.shot(zh, 'phone');
    t.ok(await zh.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the page is not wider than the screen');
    t.ok(/技术数值/.test(await status(zh)), await status(zh));
    t.ok(await zh.evaluate(() => { const s = document.querySelector('.mk-status'); return s.scrollWidth <= s.clientWidth && s.scrollHeight <= s.clientHeight; }), 'all of it can be read');
    const labels = (await readMenu(zh, finger('.mk-head [data-col="rating"]'))).map((x) => x.label);
    t.equal(labels.filter((x) => !/[\u4e00-\u9fff]/.test(x) && !/^[A-Z/]+$/.test(x)), [], 'English in the menu of a column');
    await run(zh, 'markets.condition', { column: 'candles' });
    await zh.waitForSelector(item('任一看涨形态'));
    await t.shot(zh, 'phone-candles');
    await zh.tap(item('指定看跌形态'));
    await zh.waitForSelector(item('上吊线'));
    await t.shot(zh, 'phone-patterns');
    await closeMenus(zh);
  });
  const zhNames = { 'markets.condition': { after: async (p) => { await p.waitForSelector('.mk-cond'); await p.keyboard.press('Escape'); await p.waitForSelector('.mk-cond', { state: 'detached' }); } } };
  await t.step('every entry by a long press', () =>
    clickEvery(t, zh, 'markets.header, long press', async () => { await withColumns(zh); await finger('.mk-head [data-col="rating"]')(); }, { ...own, ...zhNames }, seen, ['markets.sort', 'markets.columnMove', 'markets.columnSet', 'markets.condition']));

  console.log(`  ${seen.clicked.length} entries clicked, ${seen.disabled.length} greyed out`);
  t.equal(seen.disabled, [], 'entries greyed out');
  t.equal(seen.failures, [], 'entries that do not work');
}

import { PHONE, ready, until } from '../lib.mjs';
import { drawn } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const run = (page, id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
export const MACD = { id: 'lib:strat_macd', name: 'MACD Strategy' };

/** A chart of one symbol without indicators. */
export async function plainChart(page, tf = '1h') {
  await page.evaluate((x) => { window.__chartwick.workspace.setSymbol('US:TEST'); window.__chartwick.workspace.setInterval(x); }, tf);
  await page.waitForTimeout(300);
  await ready(page);
  await run(page, 'indicator.removeAll');
}
/** The report shown is that of the chart as it is now. */
export async function report(page) {
  await page.waitForSelector('[data-panel="tester"] .st-tabs');
  await page.waitForFunction(() => document.querySelector('[data-panel="tester"] .st-body > :not(.empty)') && !document.querySelector('[data-panel="tester"] .st-body.stale'));
  await drawn(page);
}
export const openTab = (page, id) => page.click(`[data-panel="tester"] .st-tabs [data-tab="${id}"]`);
const number = (text) => Number(text.replace(/−/g, '-').replace(/[^\d.-]/g, ''));
const figure = async (page, id) => number(await page.locator(`[data-figure="${id}"]`).first().evaluate((el) => el.firstChild.textContent));
const tile = async (page, id) => number(await page.locator(`[data-tile="${id}"] dd`).evaluate((el) => el.firstChild.textContent));
const orders = (page) => page.evaluate(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().map((i) => m.result(i.key)?.strategy?.summary); });

async function download(page, click) {
  const [file] = await Promise.all([page.waitForEvent('download'), click()]);
  const chunks = [];
  for await (const c of await file.createReadStream()) chunks.push(c);
  return { name: file.suggestedFilename(), data: Buffer.concat(chunks), text: Buffer.concat(chunks).toString('utf8') };
}

/** A step that fails does not keep the ones after it from being looked at. */
export function steps(t) {
  const failed = [];
  return {
    step: (name, fn) => t.step(name, fn).catch(async (err) => {
      console.log(`    ✗ ${name}: ${String(err.stack ?? err).split('\n').filter((l) => !l.includes('node_modules')).slice(0, 6).join(' | ')}`);
      failed.push(name);
      for (const c of t.pages) for (const p of c.pages()) {
        await t.shot(p, `failed-${name.replace(/\W+/g, '-')}`).catch(() => undefined);
        for (let i = 0; i < 3; i++) await p.keyboard.press('Escape').catch(() => undefined);
      }
    }),
    end: () => { if (failed.length > 0) throw new Error(`failed: ${failed.join(', ')}`); },
  };
}

const TABS = ['overview', 'performance', 'analysis', 'ratios', 'trades', 'properties', 'optimize'];

async function desktop(t, { step }) {
  const page = await t.open();
  await plainChart(page);

  await step('adding a strategy opens the tester', async () => {
    await run(page, 'strategy.add');
    await page.locator('.ind-row[data-id="lib:strat_macd"]').click();
    await page.keyboard.press('Escape');
    await report(page);
    const [s] = await orders(page);
    t.ok(s.trades > 10, `only ${s.trades} trades`);
    t.equal(await tile(page, 'netProfit'), Number(s.netProfit.toFixed(2)), 'net profit in the tile');
    await t.shot(page, 'overview');
  });

  await step('the tester says that prices have the dividends taken out, until they have not', async () => {
    const note = page.locator('[data-panel="tester"] [data-note="adjusted"]');
    t.ok((await note.innerText()).includes('adjusted for dividends'), 'no word of it');
    const of = () => page.evaluate(() => window.__chartwick.chart().data.bars[0].open);
    const adjusted = await of();
    await note.getByRole('button', { name: 'Test at the prices of the time' }).click();
    await note.waitFor({ state: 'detached' });
    await report(page);
    t.ok((await of()) >= adjusted, 'the older prices are not lower');
    await page.keyboard.press('Control+z');
    await note.waitFor();
    await report(page);
  });

  await step('every tab', async () => {
    // Neither a key without its text nor a text without its value.
    const texts = async (where) => {
      const wrong = await page.locator('[data-panel="tester"]').evaluate((el) => el.innerText.match(/strategy\.[a-z]\w*|\{\w+\}/)?.[0] ?? '');
      t.equal(wrong, '', `an unfinished text on ${where}`);
    };
    for (const id of TABS.slice(1)) {
      await openTab(page, id);
      await drawn(page);
      await t.shot(page, id);
      await texts(id);
    }
    await openTab(page, 'analysis');
    for (const part of ['periods', 'distribution', 'streaks', 'times', 'margin']) {
      await page.click(`[data-choice="${part}"]`);
      await drawn(page);
      await t.shot(page, `analysis-${part}`);
      await texts(part);
    }
  });

  await step('the summary adds up', async () => {
    await openTab(page, 'performance');
    const [all, long, short] = [await figure(page, 'all.netProfit'), await figure(page, 'long.netProfit'), await figure(page, 'short.netProfit')];
    t.ok(Math.abs(all - long - short) < 0.02, `${long} + ${short} is not ${all}`);
    t.ok(Math.abs(all - (await figure(page, 'all.grossProfit')) + Math.abs(await figure(page, 'all.grossLoss'))) < 0.02, 'gross profit less gross loss is not the net profit');
  });

  await step('the unit, the axis and the curves', async () => {
    await openTab(page, 'overview');
    await page.click('[data-choice="percent"]');
    await page.click('[data-choice="trade"]');
    await page.locator('[data-toggle="excursions"]').check();
    await drawn(page);
    const plot = await page.locator('[data-panel="tester"] canvas').boundingBox();
    await page.mouse.move(plot.x + plot.width / 2, plot.y + 60);
    await t.shot(page, 'overview-trades');
    await page.mouse.click(plot.x + plot.width / 2, plot.y + 60);
    await page.waitForTimeout(400);
    await t.shot(page, 'trade-from-curve');
    await page.click('[data-choice="money"]');
    await page.click('[data-choice="time"]');
  });

  await step('a trade is found on the chart', async () => {
    await openTab(page, 'trades');
    const first = page.locator('.st-row').first();
    const n = (await orders(page))[0].trades;
    t.ok((await first.textContent()).includes(`#${n}`) || (await first.textContent()).includes(`#${n + 1}`), 'the newest trade is not on top');
    const was = await page.evaluate(() => window.__chartwick.chart().visibleBars());
    await page.click('.th-btn:text("Trade")');
    await page.locator('.st-row').first().click();
    await page.waitForTimeout(500);
    const now = await page.evaluate(() => window.__chartwick.chart().visibleBars());
    t.ok(now.from < was.from, 'the chart did not move to the first trade');
    await t.shot(page, 'trade-located');
    t.equal(await page.locator('.st-row.selected').count(), 1, 'rows marked');
    await page.click('[data-choice="win"]');
    t.ok(!(await page.locator('.st-row [data-column="pnl"]').allTextContents()).some((x) => x.includes('−')), 'a loser among the winners');
    await page.click('[data-choice="all"]');
    await page.fill('.st-trades input[type="search"]', '7');
    await page.waitForFunction(() => document.querySelectorAll('.st-row').length === 1);
    await page.fill('.st-trades input[type="search"]', '');
  });

  await step('a property changes the numbers, and comes back', async () => {
    await openTab(page, 'performance');
    const before = await figure(page, 'all.netProfit');
    await openTab(page, 'properties');
    await page.fill('[data-key="commissionValue"] input', '0.5');
    await page.waitForFunction((b) => window.__chartwick.chart().plugin('indicators').list()[0].strategy?.commissionValue === 0.5 && window.__chartwick.chart().plugin('indicators').result(window.__chartwick.chart().plugin('indicators').list()[0].key)?.strategy.config.commissionValue === 0.5, before);
    await report(page);
    await t.shot(page, 'properties-changed');
    // The trade picked before was one of the old test.
    await openTab(page, 'trades');
    t.ok((await page.locator('.st-row.selected').count()) === 0, 'a trade of the test before is still marked');
    await openTab(page, 'performance');
    await page.waitForFunction((b) => document.querySelector('[data-figure="all.netProfit"]').firstChild.textContent !== b, String(before));
    const dearer = await figure(page, 'all.netProfit');
    t.ok(dearer < before, `net profit ${before} → ${dearer} with a higher commission`);
    await openTab(page, 'properties');
    await page.click('.st-form-foot .btn:text("Reset to the script")');
    await page.waitForFunction(() => window.__chartwick.chart().plugin('indicators').list()[0].strategy === undefined);
    await openTab(page, 'performance');
    await page.waitForFunction((b) => Number(document.querySelector('[data-figure="all.netProfit"]').firstChild.textContent.replace(/−/g, '-').replace(/[^\d.-]/g, '')) === b, before);
  });

  await step('the bar magnifier says how far it reached, and properties are kept for the next time', async () => {
    await openTab(page, 'properties');
    await page.locator('[data-key="barMagnifier"] input').check();
    await page.waitForSelector('[data-panel="tester"] :text("Bar magnifier: bars of 10m")');
    await report(page);
    await t.shot(page, 'magnifier');
    await page.click('.st-form-foot .btn:nth-child(2)');
    await page.waitForSelector('.st-form-foot .btn:nth-child(2):disabled');
    await page.evaluate((x) => window.__chartwick.commands.run('indicator.add', x), MACD);
    await page.waitForFunction(() => { const l = window.__chartwick.chart().plugin('indicators').list(); return l.length === 2 && l[1].strategy?.barMagnifier === true; });
    await run(page, 'edit.undo');
    await page.waitForFunction(() => window.__chartwick.chart().plugin('indicators').list().length === 1);
    await ready(page);
    await openTab(page, 'properties');
    await page.click('.st-form-foot .btn:nth-child(1)');
    await page.waitForFunction(() => window.__chartwick.chart().plugin('indicators').list()[0].strategy === undefined);
    t.equal(await page.locator('[data-key="barMagnifier"] input').isChecked(), false, 'the form still shows the value before the reset');
    t.ok(await page.locator('.st-form-foot .btn:nth-child(1)').isDisabled(), 'there is still something to reset');
    await page.click('.st-form-foot .btn:nth-child(2)');
    // The kept properties go a moment after the click.
    await page.waitForFunction(() => !Object.keys(window.__chartwick.store.get().prefs.strategyDefaults ?? {}).length);
    await report(page);
  });

  await step('a long range is tested as a job', async () => {
    // Hours of the made-up market begin where the chart begins; there are more five-minute bars than it loads.
    await page.evaluate(() => window.__chartwick.workspace.setInterval('5m'));
    await page.waitForFunction(() => document.querySelector('.st-range')?.textContent.includes('5m'));
    await ready(page);
    await openTab(page, 'analysis');
    await report(page);
    const chart = await figure(page, 'all.trades');
    await page.click('[data-open="range"]');
    await t.shot(page, 'ranges');
    await page.click('.menu-item[data-item="range.all"]');
    await page.waitForSelector('[data-note="deep"]');
    await report(page);
    t.ok((await figure(page, 'all.trades')) > chart, 'no more trades than on the chart');
    await openTab(page, 'overview');
    await drawn(page);
    await t.shot(page, 'deep');
    await openTab(page, 'trades');
    t.ok((await page.locator('.st-row').count()) < 60, 'the list puts all its rows into the page');
    // The first trade of the range lies before the bars of the chart.
    await page.click('.th-btn:text("Trade")');
    if ((await page.locator('.st-row').first().getAttribute('data-row')) !== '0') await page.click('.th-btn:text("Trade")');
    await page.locator('.st-row').first().click();
    await page.waitForTimeout(1500);
    await t.shot(page, 'deep-trade');
    await page.click('[data-open="range"]');
    await page.click('.menu-item[data-item="range.custom"]');
    await page.waitForSelector('.dialog input[type="date"]');
    await t.shot(page, 'range-dialog');
    await page.keyboard.press('Escape');
    await page.click('[data-open="range"]');
    await page.click('.menu-item[data-item="range.chart"]');
    await page.waitForSelector('[data-note="deep"]', { state: 'detached' });
    await page.evaluate(() => window.__chartwick.workspace.setInterval('1h'));
    await ready(page);
    await report(page);
  });

  await step('an alert on the fills of the strategy, from its menu', async () => {
    const alerts = () => page.evaluate(() => fetch('/api/alerts').then((r) => r.json()).then((r) => r.alerts));
    await page.click('.st-name', { button: 'right' });
    await page.click('.menu-item[data-item="alert.create"]');
    await page.waitForFunction(() => document.querySelector('.alert-dialog [data-f="c0.left.plot"]')?.value === 'order');
    await t.shot(page, 'alert');
    const before = new Set((await alerts()).map((a) => a.id));
    await page.click('.alert-dialog button[type="submit"]');
    await page.waitForSelector('.alert-dialog', { state: 'detached' });
    const made = (await alerts()).find((a) => !before.has(a.id));
    t.equal([made?.type, made?.symbol, made?.conditions[0].left.type], ['strategy', 'US:TEST', 'order'], 'the alert');
    await page.evaluate((id) => fetch(`/api/alerts/${id}`, { method: 'DELETE' }), made.id);
  });

  await step('files', async () => {
    const all = await download(page, () => run(page, 'strategy.export'));
    t.ok(all.name.endsWith('.csv') && all.text.includes('Net profit') && all.text.includes('US:TEST'), `a poor report: ${all.name}`);
    const trades = await download(page, () => run(page, 'strategy.exportTrades'));
    const n = (await orders(page))[0].trades;
    const lines = trades.text.trim().split('\r\n').length - 1;
    t.ok(lines === n || lines === n + 1, `${lines} lines for ${n} trades`);
    t.save('trades.csv', trades.text);
    t.save('report.csv', all.text);
    // The parts of the workbook are stored, not packed, so its text can be read as it is.
    const book = await download(page, () => page.click('[data-panel="tester"] [data-command="strategy.exportWorkbook"]'));
    t.save('report.xlsx', book.data);
    t.ok(book.name.endsWith('.xlsx') && book.text.startsWith('PK'), `no workbook: ${book.name}`);
    for (const name of ['Overview', 'Performance', 'Trades analysis', 'Ratios', 'List of trades', 'Properties']) t.ok(book.text.includes(`<sheet name="${name}"`), `no sheet ${name}`);
    t.ok(book.text.includes('US:TEST') && book.text.includes('Net profit') && !/<f[ >]/.test(book.text), 'a poor workbook');
    // The fifth sheet has a head and a row for each trade.
    t.equal(book.text.split('<sheetData>')[5].split('</sheetData>')[0].match(/<row /g).length - 1, lines, 'trades in the workbook');
  });

  await step('the optimiser', async () => {
    await openTab(page, 'optimize');
    const boxes = page.locator('[data-vary]');
    t.ok((await boxes.count()) > 2, 'too few inputs to vary');
    await boxes.nth(0).check();
    await boxes.nth(1).check();
    const runs = number(await page.locator('[data-count="runs"]').textContent());
    t.ok(runs > 10, `${runs} runs`);
    await page.click('.st-optimize .btn.primary');
    await page.waitForSelector('.st-optimize .st-row', { timeout: 60_000 });
    await t.shot(page, 'optimised');
    const apply = page.locator('.st-optimize [data-apply]').first();
    await apply.click();
    await page.waitForFunction(() => Object.keys(window.__chartwick.chart().plugin('indicators').list()[0].inputs ?? {}).length > 0);
    await run(page, 'edit.undo');
  });

  await step('two strategies: the tester shows the one that is picked', async () => {
    await run(page, 'indicator.add', { id: 'lib:strat_supertrend', name: 'Supertrend Strategy' });
    await page.waitForFunction(() => document.querySelector('.st-name span')?.textContent.includes('Supertrend'));
    await openTab(page, 'overview');
    await report(page);
    await page.click('[data-open="strategies"]');
    await t.shot(page, 'strategies');
    await page.locator('.menu-item:has-text("MACD")').click();
    await page.waitForFunction(() => document.querySelector('.st-name span')?.textContent.includes('MACD'));
  });

  await step('two charts: the tester follows the active one', async () => {
    await run(page, 'layout.openInNewCell', { symbol: 'US:AAPL' });
    await page.waitForFunction(() => window.__chartwick.workspace.count === 2);
    await ready(page);
    await page.waitForTimeout(500);
    await t.shot(page, 'two-charts');
    await run(page, 'layout.single');
    // The next step closes this page the hard way, which stores nothing: wait until the one chart is on the server.
    await until(page, async () => (await (await fetch(`/api/docs/layout/${window.__chartwick.workspace.id}`)).json()).data.grid === '1', undefined, { timeout: 10_000 });
  });
}

async function looks(t) {
  const page = await t.open();
  await run(page, 'app.lang.zh');
  await page.waitForTimeout(600);
  await ready(page);
  if (!(await page.evaluate(() => document.documentElement.dataset.theme === 'light'))) await run(page, 'app.theme');
  await plainChart(page);
  await run(page, 'indicator.add', MACD);
  await report(page);
  await t.shot(page, 'light-zh');
  for (const id of ['analysis', 'trades', 'optimize']) {
    await openTab(page, id);
    await drawn(page);
    await t.shot(page, `light-zh-${id}`);
  }
}

async function phone(t) {
  const page = await t.open({ viewport: PHONE, touch: true });
  await plainChart(page);
  await run(page, 'indicator.add', MACD);
  await page.waitForFunction(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().some((i) => m.result(i.key)?.strategy); });
  await page.waitForTimeout(400);
  await t.shot(page, 'phone-chart');
  await run(page, 'strategy.open');
  await report(page);
  for (const id of TABS) {
    await openTab(page, id);
    await drawn(page);
    await t.shot(page, `phone-${id}`);
    t.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `the page is wider than the screen on ${id}`);
  }
  await openTab(page, 'overview');
  await page.locator('[data-note="adjusted"] button').tap();
  await page.waitForSelector('[data-note="adjusted"]', { state: 'detached' });
  t.equal(await page.evaluate(() => window.__chartwick.chart().adj), 'splits', 'the prices of the chart');
}

/** The strategy tester: its tabs, a changed property, a long range, the optimiser, files. */
/** The tester is loaded after the first bars: what was there before a reload is there after it, and no more. */
async function reloaded(t) {
  const page = await t.open();
  await plainChart(page);
  await run(page, 'indicator.add', MACD);
  await report(page);
  await openTab(page, 'performance');
  const profit = await figure(page, 'all.netProfit');
  const again = async () => {
    await page.reload();
    await ready(page);
    await page.waitForFunction(() => window.__chartwick.chart().plugin('strategy-marks').list().length > 0);
    await page.waitForSelector('.legend-row [data-action="report"]', { state: 'attached' });
    t.ok(/20/.test(await page.locator('.legend-row:has([data-action="report"])').innerText()), 'the legend does not tell the number of trades');
  };
  await again();
  await report(page);
  await openTab(page, 'performance');
  t.equal(await figure(page, 'all.netProfit'), profit, 'the report after a reload');
  await page.evaluate(() => window.__chartwick.panels.toggle('tester'));
  await page.waitForFunction(() => document.querySelector('.dock-bottom').hidden);
  await again();
  await page.waitForTimeout(500);
  t.ok(await page.evaluate(() => document.querySelector('.dock-bottom').hidden), 'a stored strategy opened the tester');
  t.equal(await page.locator('[data-panel="tester"].panel').count(), 0, 'the panel was built');
  await t.shot(page, 'reloaded-marks');
}

export default async function (t) {
  const all = steps(t);
  // One page at a time: two that save the same layout would have to settle whose it is.
  const alone = async () => { for (const c of t.pages.splice(0)) await c.close(); };
  await desktop(t, all);
  await alone();
  await all.step('light and Chinese', () => looks(t));
  await alone();
  await all.step('after a reload', () => reloaded(t));
  await alone();
  await all.step('phone', () => phone(t));
  all.end();
}

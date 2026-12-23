import { readFileSync } from 'node:fs';
import { serverHelpers } from '../checks-panels.mjs';
import { openPage, PHONE, ready, startServer, until } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, copies, drawn, longPress, readMenu } from '../menus.mjs';
import { detailChecks } from './details.mjs';

export const serverArgs = ['-tick', '0'];

const BIG = '.dt-dialog .dt-block[data-block="financials"]';
const PANEL = '[data-panel="details"] .dt-block[data-block="segments"]';
const isTable = (text) => { const l = text.split('\n').map((x) => x.split('\t')); return l.length > 3 && l.every((x) => x.length === l[0].length); };
const chosen = () => document.querySelector('.dt-dialog .dt-segments [aria-pressed="true"][data-row]')?.dataset.row ?? '';
const savedFile = (want) => ({
  click: async (page, open, item) => {
    const [file] = await Promise.all([page.waitForEvent('download'), clickItem(page, open, item)]);
    want(file.suggestedFilename(), readFileSync(await file.path()));
  },
});
const checks = {
  ...detailChecks,
  'details.pickPart': { read: chosen, undo: false, after: async (page) => { if (await page.evaluate(chosen)) await page.locator(`${BIG} [data-row][aria-pressed="true"]`).click(); } },
  'details.copyRow': copies((text) => text.split('\n').length === 2 && /^Revenue, USD\t\d{4}-/.test(text)),
  'details.copyTable': copies(isTable),
  'details.saveTable': savedFile((name, bytes) => { if (name !== 'AAPL-segment-revenue-FQ.csv' || !/Whole company,\d+/.test(bytes.toString())) throw new Error(`${name}: ${bytes.toString().slice(0, 200)}`); }),
  'details.savePicture': savedFile((name, bytes) => { if (name !== 'AAPL-segment-revenue-FQ.png' || bytes.subarray(1, 4).toString() !== 'PNG' || bytes.length < 8000) throw new Error(`${name}, ${bytes.length} bytes`); }),
  'details.openLink': {
    click: async (page, open, item) => {
      const [popup] = await Promise.all([page.waitForEvent('popup'), clickItem(page, open, item)]);
      await popup.waitForURL(/^https:\/\/www\.sec\.gov\/Archives/);
      await popup.close();
    },
  },
  'details.copyLink': copies((text) => text.startsWith('https://www.sec.gov/Archives/')),
};

/** Revenue and profit of a company by segment, product and region. */
export default async function (t) {
  t.expected.push(/status of 502/);
  const start = async (options) => {
    const page = await t.open(options);
    await page.context().route('https://www.sec.gov/**', (r) => r.fulfill({ contentType: 'text/html', body: '<title>x</title>' }));
    await page.evaluate(() => { window.__chartwick.panels.setSize('right', 340); window.__chartwick.panels.open('details'); });
    return page;
  };
  const show = async (page, symbol) => {
    await page.evaluate((s) => { window.__chartwick.workspace.setSymbol(s); window.__chartwick.workspace.setInterval('1D'); }, symbol);
    await ready(page);
  };
  const enlarge = (page, symbol) => page.evaluate((s) => window.__chartwick.commands.run('details.enlarge', { symbol: s, block: 'financials', sheet: 'segments' }), symbol);
  const says = (page, text) => until(page, ([b, x]) => document.querySelector(b)?.textContent.includes(x), [BIG, text]);
  const api = (page, symbol) => page.evaluate(async (s) => (await (await fetch(`/api/company/segments?symbol=${s}&all=1`)).json()).data, symbol);
  /** All reports are read, and the page shows them. */
  const whole = async (page, symbol) => {
    await until(page, async (s) => (await (await fetch(`/api/company/segments?symbol=${s}&all=1`)).json()).data?.left === 0, symbol, { timeout: 30_000 });
    await until(page, (b) => { const e = document.querySelector(`${b} .dt-segments`); return e && !e.textContent.includes('Reading the reports') && !e.textContent.includes('正在读取'); }, BIG, { timeout: 15_000 });
    await drawn(page);
  };
  const press = async (page, of, mode) => {
    await page.locator(`${BIG} [data-of="${of}"] [data-mode="${mode}"]`).click();
    await drawn(page);
  };
  const cells = (page, id) => page.locator(`${BIG} tr:has([data-row="${id}"]) td`).evaluateAll((l) => l.map((e) => e.firstChild.textContent));
  const short = (v) => (v === null ? '—' : `${v < 0 ? '-' : ''}${(Math.abs(v) / (Math.abs(v) >= 1e9 ? 1e9 : 1e6)).toFixed(2)}${Math.abs(v) >= 1e9 ? 'B' : 'M'}`);

  const page = await start();
  await show(page, 'US:AAPL');

  await t.step('the panel: the newest period, part by part, and the large view', async () => {
    await page.waitForSelector(`${PANEL} .dt-part`);
    await page.locator(PANEL).scrollIntoViewIfNeeded();
    const s = await page.evaluate(async () => (await (await fetch('/api/company/segments?symbol=US:AAPL')).json()).data);
    const text = await page.locator(PANEL).textContent();
    t.ok(text.includes('Cloud <i>& more</i>') && text.includes(short(s.views.find((v) => v.axis === 'segment' && v.measure === 'revenue' && v.period === 'FQ').total.at(-1))), text);
    t.equal(await page.locator(`${PANEL} .dt-part-name i`).count(), 0, 'markup from outside');
    await t.shot(page, 'panel');
    await page.locator(`${PANEL} [data-mode="region"]`).click();
    await until(page, (b) => document.querySelector(b)?.textContent.includes('United States'), PANEL);
    await page.locator(`${PANEL} [data-mode="segment"]`).click();
    await until(page, (b) => document.querySelector(b)?.textContent.includes('Devices'), PANEL);
  });

  await t.step('the figures of the server, each period adding up', async () => {
    await enlarge(page, 'US:AAPL');
    await page.waitForSelector(`${BIG} .dt-segments`);
    await press(page, 'reports', 'quarters');
    await whole(page, 'US:AAPL');
    const s = await api(page, 'US:AAPL');
    for (const axis of ['segment', 'product', 'region']) {
      await press(page, 'axis', axis);
      for (const [mode, period] of [['years', 'FY'], ['quarters', 'FQ']]) {
        await press(page, 'reports', mode);
        const v = s.views.find((x) => x.axis === axis && x.measure === 'revenue' && x.period === period);
        for (const r of v.rows) t.equal(await cells(page, r.id), r.values.map(short), `${axis} ${period} ${r.id}`);
        t.equal(await cells(page, 'total'), v.total.map(short), 'the whole');
        v.ends.forEach((end, i) => {
          if (v.from[i] < 0) return;
          const sum = v.rows.reduce((n, r) => n + (r.values[i] ?? 0), v.rest?.[i] ?? 0);
          t.ok(Math.abs(sum - v.total[i]) < 0.005 * v.total[i], `${axis} ${end}: ${sum} of ${v.total[i]}`);
        });
        t.equal(await page.locator(`${BIG} [data-row="rest"]`).count(), v.rest ? 1 : 0, 'the difference is a row');
        await t.shot(page, `${axis}-${period}`);
      }
    }
    const statements = await page.evaluate(async () => (await (await fetch('/api/company/statements?symbol=US:AAPL&period=FY')).json()).data);
    const years = s.views.find((x) => x.axis === 'segment' && x.measure === 'revenue' && x.period === 'FY');
    years.ends.forEach((end, i) => t.equal(Math.round(years.total[i]), Math.round(statements.rows.TOTAL_REVENUE[statements.ends.indexOf(end)]), `the revenue of ${end} in the statements`));
  });

  await t.step('divided anew: a dashed line, two rows of one name, the same colour', async () => {
    await press(page, 'axis', 'segment');
    const s = await api(page, 'US:AAPL');
    const v = s.views.find((x) => x.axis === 'segment' && x.measure === 'revenue' && x.period === 'FQ');
    t.ok(v.breaks?.length > 0, 'no break');
    t.equal(await page.locator(`${BIG} .dt-fresh`).count(), v.breaks.filter((b) => b.at > 0).length, 'lines');
    await says(page, 'Divided anew from');
    await says(page, 'as it was until');
  });

  await t.step('profit, share, growth, one part alone', async () => {
    await press(page, 'measure', 'profit');
    await says(page, 'Operating profit');
    t.equal(await page.locator(`${BIG} [data-of="look"] [data-mode="share"]`).count(), 0, 'a share of a loss');
    await t.shot(page, 'profit');
    await press(page, 'measure', 'revenue');
    await press(page, 'look', 'share');
    t.ok((await cells(page, 'S:DevicesMember')).at(-1).endsWith('%'), 'percent');
    await press(page, 'look', 'growth');
    t.ok(/%$/.test(await page.locator(`${BIG} tr:has([data-row="total"]) td small`).last().textContent()), 'growth');
    await t.shot(page, 'share-growth');
    await page.locator(`${BIG} [data-row="S:DevicesMember"]`).click();
    await until(page, (b) => document.querySelector(`${b} .dt-read`)?.textContent.includes('Devices'), BIG);
    await t.shot(page, 'alone');
    await page.locator(`${BIG} [data-row="S:DevicesMember"]`).click();
    await press(page, 'look', 'share');
    await press(page, 'look', 'growth');
    const slot = page.locator(`${BIG} .dt-stacks .dt-hit`).nth(1);
    await slot.hover({ position: { x: 3, y: 3 } });
    await until(page, (b) => { const e = document.querySelector(`${b} .dt-read`); return e.textContent.startsWith(document.querySelectorAll(`${b} thead th`)[2].textContent); }, BIG);
  });

  await t.step('every entry of the menus on a piece, a column, a name, a figure and the legend', async () => {
    await serverHelpers(page);
    const seen = { clicked: [], disabled: [], failures: [] };
    const on = (sel, root = BIG, position) => async () => {
      if (root === BIG && (await page.locator('.dt-dialog').count()) === 0) {
        await enlarge(page, 'US:AAPL');
        await page.waitForSelector(`${BIG} .dt-segments`);
      }
      await page.locator(`${root} ${sel}`).first().click({ button: 'right', ...(position ? { position } : {}) });
      await page.waitForSelector('.menu-pop');
    };
    // The entries that every block has are the matter of details.mjs.
    const mine = ['details.pickPart', 'details.copy', 'details.copyRow', 'details.copyTable', 'details.saveTable', 'details.savePicture', 'details.openLink', 'details.copyLink', 'details.plot', 'details.refresh', 'graphs.add'];
    await on('tr:has([data-row="total"]) td')();
    await t.shot(page, 'menu');
    await closeMenus(page);
    const items = await readMenu(page, on('.dt-stacks .dt-piece'));
    t.equal(mine.filter((id) => !items.some((x) => x.id === id)), ['details.plot'], 'missing: a part cannot be drawn on the chart');
    await clickEvery(t, page, 'a piece', on('.dt-stacks .dt-piece'), checks, seen, mine);
    await clickEvery(t, page, 'a column', on('.dt-stacks .dt-col .dt-hit', BIG, { x: 4, y: 4 }), checks, seen, mine);
    await clickEvery(t, page, 'a name', on('[data-row="S:DevicesMember"]'), checks, seen, mine);
    await clickEvery(t, page, 'a figure', on('tr:has([data-row="S:DevicesMember"]) td:last-child'), checks, seen, mine);
    await clickEvery(t, page, 'the legend', on('.dt-legend > *'), checks, seen, mine);
    await page.keyboard.press('Escape');
    await until(page, () => !document.querySelector('.dt-dialog'));
    await page.evaluate(() => { window.__chartwick.commands.run('indicator.removeAll'); window.__chartwick.panels.open('details'); });
    await page.waitForSelector(`${PANEL} .dt-part`);
    await clickEvery(t, page, 'a part in the panel', on('.dt-part', PANEL), checks, seen);
    t.equal([seen.failures, seen.disabled], [[], []], 'failures and greyed out');
    t.ok(seen.clicked.length > 40, `${seen.clicked.length} entries`);
    await page.close();
  });

  await t.step('one segment, no division, a fund, and an SEC that refuses', async () => {
    const p = await start();
    for (const [symbol, text] of [['US:TEST', ''], ['US:META', 'does not give its files to this server'], ['US:TSM', 'do not divide the revenue'], ['US:SPY', 'do not divide the revenue']]) {
      await show(p, symbol);
      await enlarge(p, symbol);
      if (text) await says(p, text);
      else {
        await whole(p, symbol);
        t.equal(await p.locator(`${BIG} [data-of="axis"] [data-mode="segment"]`).count(), 0, 'one segment is no division');
      }
      await t.shot(p, `state-${symbol.slice(3)}`);
      await p.keyboard.press('Escape');
      await until(p, () => !document.querySelector('.dt-dialog'));
    }
    await p.close();
  });

  await t.step('a server without a contact for the SEC: no page, no block, no entry', async () => {
    const server = await startServer(['-tick', '0', '-sec-contact', '']);
    try {
      const p = await openPage({ ...t, server });
      await p.evaluate(() => { window.__chartwick.panels.setSize('right', 340); window.__chartwick.panels.open('details'); });
      await show(p, 'US:AAPL');
      t.equal(await p.evaluate(async () => [await (await fetch('/api/company/segments')).json(), (await (await fetch('/api/company/segments?symbol=US:AAPL')).json()).status]), [{ status: 'off' }, 'off'], 'the server');
      // The blocks around it are there, so it would be too.
      for (const id of ['financials', 'dividends']) await p.waitForSelector(`[data-panel="details"] .dt-block[data-block="${id}"] .dt-body svg`);
      t.equal(await p.locator(PANEL).evaluate((e) => [e.hidden, e.childElementCount]), [true, 0], 'the block');
      const of = async (open) => (await readMenu(p, open)).map((x) => x.label);
      const block = await of(async () => { await p.locator('[data-panel="details"] .dt-block[data-block="financials"] .dt-title').click({ button: 'right' }); await p.waitForSelector('.menu-pop'); });
      const symbol = await of(async () => { await p.locator('.legend-main .legend-title').first().click({ button: 'right' }); await p.waitForSelector('.menu-pop'); });
      t.ok(block.includes('Dividends') && symbol.includes('Cash flow'), `${block.join()} | ${symbol.join()}`);
      t.equal([...block, ...symbol].filter((x) => /segment/i.test(x)), [], 'entries');
      // Also where it was the page looked at last, on another server.
      await enlarge(p, 'US:AAPL');
      await p.waitForSelector('.dt-dialog [data-of="sheet"] button');
      t.equal(await p.locator('.dt-dialog [data-of="sheet"] button').evaluateAll((l) => l.map((e) => e.dataset.mode)), ['overview', 'income', 'balance', 'cash', 'ratios', 'filings'], 'the pages');
      t.equal(await p.locator('.dt-dialog [data-of="sheet"] .on').getAttribute('data-mode'), 'overview', 'which is shown');
      await t.shot(p, 'off');
      await p.close();
    } finally {
      await server.stop();
    }
  });

  await t.step('Chinese and light', async () => {
    const p = await start({ lang: 'zh-CN', theme: 'light' });
    await show(p, 'US:AAPL');
    await p.waitForSelector(`${PANEL} .dt-part`);
    await enlarge(p, 'US:AAPL');
    await whole(p, 'US:AAPL');
    await t.shot(p, 'zh-segment');
    await press(p, 'axis', 'region');
    const text = await p.locator(BIG).textContent();
    t.ok(['美国', '中国', '欧洲', '全公司', '按地区'].every((w) => text.includes(w)), text);
    await t.shot(p, 'zh-region');
    await press(p, 'axis', 'segment');
    await p.close();
  });

  await t.step('a phone: nothing sideways, a long press on a piece, a figure and a part of the panel', async () => {
    const p = await start({ viewport: PHONE, touch: true });
    await show(p, 'US:AAPL');
    await enlarge(p, 'US:AAPL');
    await whole(p, 'US:AAPL');
    t.equal(await p.evaluate(() => { const e = document.querySelector('.dt-large'); return e.scrollWidth - e.clientWidth; }), 0, 'it scrolls sideways');
    await t.shot(p, 'phone');
    for (const sel of ['.dt-stacks .dt-col:last-child .dt-piece', 'tr:has([data-row="S:DevicesMember"]) td:last-child']) {
      const el = p.locator(`${BIG} ${sel}`).first();
      await el.scrollIntoViewIfNeeded();
      await drawn(p);
      const b = await el.boundingBox();
      await longPress(p, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
      t.equal(await p.locator('.menu-sheet [data-item="details.saveTable"]').count(), 1, `the menu of ${sel}`);
      await t.shot(p, `phone-menu-${sel.startsWith('tr') ? 'figure' : 'piece'}`);
      await closeMenus(p);
    }
    await p.locator(`${BIG} .dt-statement`).scrollIntoViewIfNeeded();
    await t.shot(p, 'phone-table');
    await p.close();
  });
}

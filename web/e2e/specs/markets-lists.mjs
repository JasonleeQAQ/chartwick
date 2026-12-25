import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, serverHelpers } from '../checks-panels.mjs';
import { PHONE, until } from '../lib.mjs';
import { closeMenus } from '../menus.mjs';

// Lists as somebody may have made them: of Hong Kong with all there can be, of Tokyo with the least, none of China.
const folder = mkdtempSync(join(tmpdir(), 'chartwick-lists-'));
process.once('exit', () => rmSync(folder, { recursive: true, force: true }));
const code = (n) => String(n).padStart(5, '0');
const SECTORS = [['tech', 'Semiconductors'], ['financials', 'Banks'], ['energy', '<img src=x onerror=alert(1)>']];
const HK = Array.from({ length: 130 }, (_, i) => [`HKEX:${code(9101 + i)}`, ...SECTORS[i % 3], i < 20 ? 'top' : ''].join('\t'));
mkdirSync(join(folder, 'lists'));
writeFileSync(join(folder, 'lists/hk.txt'), ['# source: made up for this test', '# date: 2026-01-31', '# covers: 130 that were made up', '# covers-zh: 虚构的 130 只', '# index: top = Top <i>20</i>', ...HK, 'HKEX:09101\ttech', 'HKEX:1\ttech'].join('\n'));
writeFileSync(join(folder, 'lists/jp.txt'), ['# source: made up for this test', '# date: 2026-01-31', ...Array.from({ length: 30 }, (_, i) => `TSE:${9101 + i}`)].join('\r\n'));
writeFileSync(join(folder, 'lists/cn.txt'), 'SSE:600001\ttech\n');
writeFileSync(join(folder, 'names.txt'), '# source: made up\n# date: 2026-01-31\nHKEX:09101\tMADE UP MACHINES\t虚构机器\txu gou ji qi\n');

export const serverArgs = ['-tick', '0', '-extras', folder];

const calm = (page) => page.waitForFunction(() => document.querySelector('.mk-grid:not(.busy) .mk-row, .mk-grid:not(.busy) .mk-tile'));
const api = (page, path) => page.evaluate(async (p) => { const r = await fetch(`/api/markets/${p}`); return { status: r.status, ...(await r.json()) }; }, path);
const item = (text) => `.menu-item:has(.menu-label:text-is("${text}"))`;
const open = async (page, market) => { await page.click(`.mk-market[data-market="${market}"]`); await page.waitForSelector(`.mk-market.active[data-market="${market}"]`); await calm(page); };
const first = (page, symbol) => until(page, (s) => document.querySelector('.mk-row[aria-rowindex="2"]')?.dataset.symbol === s, symbol, { timeout: 15_000 });
const ids = (page) => page.locator('.mk-market[data-market]').evaluateAll((all) => all.map((x) => x.dataset.market));

/** The markets of other countries are there as far as the owner of the server has listed their shares. */
export default async function (t) {
  const page = await t.open();
  await serverHelpers(page);
  for (const m of ['hk', 'jp']) await until(page, async (x) => (await (await fetch(`/api/markets/stocks?market=${x}&limit=1`)).json()).state === 'ok', m, { timeout: 60_000 });
  await run(page, 'markets.screener');
  await calm(page);

  await t.step('the listed markets are offered, and the log names what is wrong', async () => {
    t.equal(await ids(page), ['stocks', 'hk', 'jp', 'funds', 'coins', 'pairs', 'pools'], 'the markets');
    const log = t.server.log();
    t.ok(/lists\/hk\.txt: 2 lines are left out: line 136: HKEX:09101 is there twice; line 137: not the symbol/.test(log), log);
    t.ok(/lists\/cn\.txt: its head/.test(log), log);
  });

  await t.step('a list with sectors, industries and an index', async () => {
    await open(page, 'hk');
    const all = await api(page, 'stocks?market=hk&limit=200&sort=cap&dir=desc');
    t.equal([all.count, all.total], [130, 130], 'the shares of the list');
    await first(page, all.rows[0].symbol);
    t.equal(await page.locator('.mk-count').textContent(), '130 large stocks of Hong Kong');
    t.equal(await page.locator('.mk-count').getAttribute('data-tip'), 'Hong Kong: 130 that were made up; Tokyo: 30 stocks');
    await t.shot(page, 'hk');
    await page.click('[data-pill="index"]');
    await t.shot(page, 'index-menu');
    await page.click(item('Top <i>20</i>'));
    await closeMenus(page);
    const top = await api(page, 'stocks?market=hk&index=top&limit=200&sort=cap&dir=desc');
    t.equal(top.total, 20, 'in the index');
    await first(page, top.rows[0].symbol);
    t.equal(await page.locator('.mk-count').textContent(), '20 of 130 stocks of Hong Kong');
    await run(page, 'markets.reset');
    await page.click('[data-pill="add"]');
    await page.click(item('Industry'));
    await page.waitForSelector(item('Banks'));
    t.equal(await page.locator('.menu-pop .menu-label').allTextContents().then((l) => l.filter((x) => x !== 'All industries')), ['<img src=x onerror=alert(1)>', 'Banks', 'Semiconductors'], 'the industries of the list, as text');
    await page.click(item('<img src=x onerror=alert(1)>'));
    await closeMenus(page);
    await until(page, () => document.querySelector('.mk-count')?.textContent.startsWith('43 of 130'));
    await t.shot(page, 'industry');
    t.equal(await page.locator('.mk-page img[src="x"], .menu-pop img[src="x"]').count(), 0, 'no element out of a name');
    await run(page, 'markets.reset');
    await calm(page);
  });

  await t.step('the heatmap of the index, and the movers', async () => {
    await run(page, 'markets.view', { tab: 'heatmap' });
    await page.waitForSelector('.heat-canvas');
    const [asked] = await Promise.all([page.waitForResponse((r) => r.url().includes('index=top')), run(page, 'markets.heat', { set: 'top' })]);
    t.equal([asked.status(), (await asked.json()).total], [200, 20], 'the shares of the index');
    await page.waitForFunction(() => !document.querySelector('.busy .heat-canvas, .heat-canvas.busy'));
    await t.shot(page, 'heatmap');
    await run(page, 'markets.view', { tab: 'movers' });
    await page.waitForSelector('.mv-tr[data-group]');
    t.equal((await page.locator('.mv-tr[data-group]').evaluateAll((l) => l.map((x) => x.dataset.group))).sort(), ['energy', 'financials', 'tech'], 'the sectors');
    await run(page, 'markets.groupBy', { by: 'industry' });
    await page.waitForSelector('.mv-tr[data-group="Banks"]');
    await t.shot(page, 'movers');
    await run(page, 'markets.groupBy', { by: 'sector' });
    await run(page, 'markets.view', { tab: 'screener' });
    await calm(page);
  });

  await t.step('a list of symbols alone', async () => {
    await open(page, 'jp');
    t.equal(await page.locator('.mk-count').textContent(), '30 large stocks of Tokyo');
    t.equal(await page.locator('.mk-head [data-col="sector"], .mk-head [data-col="industry"], [data-pill="index"], [data-pill="sector"]').count(), 0, 'nothing to choose from that is not known');
    // Not from the page, where a refusal counts as an error.
    t.equal((await page.context().request.get(`${t.server.url}/api/markets/stocks?market=jp&index=top`)).status(), 400, 'no index');
    await t.shot(page, 'jp');
  });

  await t.step('beside the chart, and after a new start', async () => {
    await open(page, 'hk');
    await run(page, 'markets.close');
    await run(page, 'panel.screen');
    await page.waitForSelector('.screen-side .mk-row[data-symbol^="HKEX:"]');
    await page.click('.screen-side [data-side="market"]');
    t.equal(await page.locator('.menu-pop .menu-label').allTextContents(), ['US stocks', 'Hong Kong', 'Japan', 'ETFs', 'Crypto', 'Pairs', 'Pools'], 'the same choice');
    await t.shot(page, 'side');
    await closeMenus(page);
    await page.reload();
    await page.waitForSelector('.screen-side .mk-row[data-symbol^="HKEX:"]', { timeout: 20_000 });
  });

  await t.step('on a phone, in Chinese', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await run(phone, 'markets.view', { tab: 'screener', market: 'hk' });
    await calm(phone);
    t.ok((await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 0, 'nothing is too wide');
    t.equal(await phone.locator('.mk-count').getAttribute('data-tip'), '香港：虚构的 130 只；东京：30 只股票');
    await t.shot(phone, 'phone');
  });
}

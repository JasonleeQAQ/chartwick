/** The page of the yields: the curve on three days, the difference of long and short ones, and two countries beside each other. */
import { readFileSync } from 'node:fs';
import { plain, run } from '../checks-panels.mjs';
import { PHONE, until } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, copies, drawn, longPress } from '../menus.mjs';

const NOW = Date.UTC(2026, 11, 16, 23, 30) / 1000;
export const serverArgs = ['-tick', '0', '-now', String(NOW)];

export default async function yields(t) {
  const start = async (options) => {
    const page = await t.open(options);
    await page.clock.setFixedTime(new Date(NOW * 1000));
    await run(page, 'markets.yields');
    await page.waitForSelector('.yld-table tbody tr');
    await until(page, () => document.querySelector('.yld-head [data-is="reading"]')?.textContent === '', null, { timeout: 90_000 });
    await drawn(page);
    return page;
  };
  const api = (page, path) => page.evaluate(async (p) => (await fetch(p)).json(), path);
  const page = await start();

  await t.step('the curve today, a month and a year ago, as the server has them', async () => {
    const r = await api(page, '/api/yields?date=2026-11-16&date=2025-12-16');
    const table = await page.locator('.yld-table tbody tr').evaluateAll((l) => l.map((x) => Array.from(x.querySelectorAll('td'), (c) => c.textContent)));
    t.equal(table.slice(0, 3), r.curves.map((c) => c.values.map((v) => (v === null ? '—' : v.toFixed(2)))), 'the table');
    const i = r.terms.indexOf('10Y');
    const by = Math.round((r.curves[0].values[i] - r.curves[1].values[i]) * 100) / 100;
    t.equal(table[3][i], `${by > 0 ? '+' : by < 0 ? '−' : ''}${Math.abs(by).toFixed(2)}`, 'the change in a month');
    await t.shot(page, 'yields');
  });

  await t.step('pointer over the curve and over the difference; dates chosen; period and pair', async () => {
    const over = async (chart, part) => {
      const box = await page.locator(`[data-chart="${chart}"] .st-plot`).boundingBox();
      await page.mouse.move(box.x + box.width * part, box.y + 60);
      return page.locator(`[data-chart="${chart}"] .st-plot-tip`).innerText();
    };
    const r = await api(page, '/api/yields?date=2026-11-16&date=2025-12-16');
    t.ok((await over('curve', 0.05)).includes(`${r.curves[0].values[0].toFixed(2)}%`), 'the first term');
    await page.locator('[data-chart="spread"]').scrollIntoViewIfNeeded();
    const s = await api(page, '/api/yields/spread?a=10Y&b=2Y');
    const last = Math.round((s.a.at(-1) - s.b.at(-1)) * 100) / 100;
    t.ok((await page.locator('.yld-now').textContent()).includes(`${last < 0 ? '−' : '+'}${Math.abs(last).toFixed(2)} pp`), 'the last difference');
    t.equal(s.dates[0].slice(0, 4), '1990', 'since 1990');
    t.ok(/199\d/.test(await over('spread', 0.02)), 'the first years');
    await t.shot(page, 'spread');
    await page.click('[data-years="5"]');
    await drawn(page);
    t.ok(/202[12]/.test(await over('spread', 0.02)), 'five years');
    await t.shot(page, 'spread-5');
    await Promise.all([page.waitForResponse((x) => x.url().includes('a=10Y&b=3M')), page.click('[data-pair="1"]')]);
    await page.waitForFunction(() => /^10Y less 3M: /.test(document.querySelector('.yld-now').textContent));
    await page.click('[data-pair="0"]');
    await page.click('[data-years="0"]');
    await page.waitForFunction(() => /^10Y less 2Y: /.test(document.querySelector('.yld-now').textContent));
    await page.fill('[data-chart="curve"] [data-act="date"]', '2023-07-03'); await page.press('[data-chart="curve"] [data-act="date"]', 'Enter');
    await page.locator('.yld-table tbody tr th', { hasText: 'Jul 3, 2023' }).waitFor();
    await t.shot(page, 'own-date');
    await page.click('[data-act="clear"]');
    await page.waitForFunction(() => document.querySelectorAll('.yld-table tbody tr').length === 5);
  });

  const files = (name, want) => ({
    click: async (p, open, item) => {
      const [f] = await Promise.all([p.waitForEvent('download'), clickItem(p, open, item)]);
      t.ok(name.test(f.suggestedFilename()), f.suggestedFilename());
      await f.saveAs(`${t.out}/${f.suggestedFilename()}`);
      t.ok(want(readFileSync(`${t.out}/${f.suggestedFilename()}`)), 'what is in the file');
    },
  });
  const pressedPills = () => Array.from(document.querySelectorAll('.yld-chips .on'), (b) => b.textContent);
  const chosen = () => window.__chartwick.store.get().prefs['yields.view'] ?? null;
  const settled = (p, n) => until(p, (k) => document.querySelectorAll('.yld-table tbody tr:not(.yld-diff)').length === k && document.querySelector('.yld-head [data-is="reading"]').textContent === '', n, { timeout: 90_000 });
  const home = async (p) => {
    await p.evaluate(() => window.__chartwick.store.update((x) => { x.prefs['yields.view'] = { country: 'US', with: '' }; }));
    await until(p, () => document.querySelector('[data-country="US"].active') && document.querySelectorAll('.yld-table tbody tr').length >= 5 && document.querySelector('.yld-head [data-is="reading"]').textContent === '', null, { timeout: 90_000 });
    await drawn(p);
  };
  const menuChecks = {
    'yields.clear': plain(() => document.querySelectorAll('.yld-table tbody tr').length, { before: async (p) => { await p.fill('[data-chart="curve"] [data-act="date"]', '2023-07-03'); await p.press('[data-chart="curve"] [data-act="date"]', 'Enter'); await p.waitForFunction(() => document.querySelectorAll('.yld-table tbody tr').length === 6); } }),
    'yields.pair': plain(pressedPills, { radio: true, after: (p) => run(p, 'yields.pair', { pair: 0 }) }),
    'yields.range': plain(pressedPills, { radio: true, after: (p) => run(p, 'yields.range', { years: 0 }) }),
    'yields.of': plain(chosen, { radio: true, after: home }),
    'yields.with': plain(chosen, { radio: true, after: home }),
    'economy.country': { after: async (p) => { await p.waitForSelector('.ec-figures tr[data-id]'); await run(p, 'markets.yields'); await p.waitForSelector('.yld-table tbody tr'); await drawn(p); } },
    'yields.copy': copies((text) => text.split('\n').length >= 4 && !/undefined|NaN/.test(text)),
    'yields.export': files(/^(yields-2026-12-16|spread-10Y-2Y)\.csv$/, (b) => b.toString().trim().split('\r\n').length >= 4 && !/undefined|NaN/.test(b.toString())),
    'yields.picture': files(/^(yields-2026-12-16|spread-10Y-2Y)\.png$/, (b) => b.length > 5000 && b.subarray(1, 4).toString() === 'PNG'),
    'markets.refresh': { click: (p, open, item) => Promise.all([p.waitForResponse((r) => r.url().includes('/api/yields')), clickItem(p, open, item)]) },
  };
  const middle = async (p, sel) => {
    const el = p.locator(sel).first();
    await el.scrollIntoViewIfNeeded();
    const b = await el.boundingBox();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };

  await t.step('menus of both pictures: every entry', async () => {
    const seen = { clicked: [], disabled: [], failures: [] };
    const at = (chart) => async () => {
      const p = await middle(page, `[data-chart="${chart}"] .st-plot`);
      await page.mouse.click(p.x, p.y, { button: 'right' });
    };
    await page.fill('[data-chart="curve"] [data-act="date"]', '2023-07-03'); await page.press('[data-chart="curve"] [data-act="date"]', 'Enter');
    await page.waitForFunction(() => document.querySelectorAll('.yld-table tbody tr').length === 6);
    await clickEvery(t, page, 'curve', at('curve'), menuChecks, seen);
    await run(page, 'yields.clear');
    await clickEvery(t, page, 'difference', at('spread'), menuChecks, seen);
    t.equal(seen.failures, [], 'entries of the menus');
    t.ok(seen.clicked.length >= 14, seen.clicked.join());
  });

  await t.step('another country, and two beside each other: the curves, the difference of each, and between them', async () => {
    const cells = () => page.locator('.yld-table tbody tr').evaluateAll((l) => l.map((x) => Array.from(x.querySelectorAll('td'), (c) => c.textContent)));
    const de = await api(page, '/api/yields?country=DE');
    await page.click('[data-country="DE"]');
    await page.waitForSelector('[data-country="DE"].active');
    await settled(page, 3);
    t.equal((await cells())[0], de.curves[0].values.map((v) => (v === null ? '—' : v.toFixed(2))), 'the German curve');
    t.equal(await page.locator('[data-pair]:visible').allInnerTexts(), ['10Y − 2Y', '30Y − 5Y'], 'there is no German bill of three months');
    t.ok((await page.locator('[data-years="0"]').innerText()) === 'Since 1998' && (await page.locator('.yld-notes').innerText()).includes('Bundesbank'), 'its own first year and source');
    await t.shot(page, 'germany');
    await page.selectOption('[data-act="with"]', 'US');
    await settled(page, 4);
    const us = await api(page, '/api/yields');
    const terms = await page.locator('.yld-table thead th').allInnerTexts();
    const two = await cells();
    const ten = (r) => r.curves[0].values[r.terms.indexOf('10Y')];
    const i = terms.indexOf('10Y') - 1;
    const by = Math.round((ten(de) - ten(us)) * 100) / 100;
    t.equal([two[0][i], two[2][i], two[4][i]], [ten(de).toFixed(2), ten(us).toFixed(2), `${by > 0 ? '+' : by < 0 ? '−' : ''}${Math.abs(by).toFixed(2)}`], 'ten years of both, and the difference');
    await t.shot(page, 'two');
    await page.click('[data-pair="3"]');
    await page.waitForFunction(() => /^10Y: Germany less United States: /.test(document.querySelector('.yld-now').textContent));
    await page.locator('[data-chart="spread"]').scrollIntoViewIfNeeded();
    await t.shot(page, 'between');
    await page.click('[data-pair="0"]');
    await home(page);
  });

  await t.step('the source is silent', async () => {
    const p = await t.open();
    await p.clock.setFixedTime(new Date(NOW * 1000));
    let change = (r) => ({ ...r, state: 'unavailable', next: NOW + 900 });
    await p.route('**/api/yields?*', async (route) => {
      const got = await route.fetch();
      await route.fulfill({ response: got, json: change(await got.json()) });
    });
    await run(p, 'markets.yields');
    await p.locator('.yld .mk-notice', { hasText: 'What is shown is from Dec 16, 2026' }).waitFor();
    change = (r) => ({ ...r, state: 'unavailable', curves: [], latest: undefined });
    await run(p, 'markets.refresh');
    await p.locator('.yld .mk-notice', { hasText: 'nothing to show yet' }).waitFor();
    await t.shot(p, 'silent');
    await p.context().close();
  });

  await t.step('phone in Chinese, light: as wide as the screen, menu by long press', async () => {
    const phone = await start({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    t.equal(await phone.evaluate(() => [document.documentElement.scrollWidth, document.querySelector('.yld-scroll').scrollWidth - document.querySelector('.yld-scroll').clientWidth]), [390, 0], 'the width');
    await t.shot(phone, 'phone');
    await longPress(phone, await middle(phone, '[data-chart="spread"] .st-plot'));
    await phone.waitForSelector('.menu-item[data-item="yields.copy"]');
    await t.shot(phone, 'phone-menu');
    const seen = { clicked: [], disabled: [], failures: [] };
    await closeMenus(phone);
    await clickEvery(t, phone, 'by long press', async () => longPress(phone, await middle(phone, '[data-chart="spread"] .st-plot')), menuChecks, seen);
    t.equal(seen.failures, [], 'entries of the menu');
  });
}

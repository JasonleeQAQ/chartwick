/** The economies of the world: the map, the table with its picture over time, the page of a country, and all their menus. */
import { readFileSync } from 'node:fs';
import { plain, run } from '../checks-panels.mjs';
import { PHONE, until } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, copies, drawn, longPress, rightClick } from '../menus.mjs';

const NOW = Date.UTC(2026, 11, 16, 23, 30) / 1000;
export const serverArgs = ['-tick', '0', '-now', String(NOW)];

const view = () => window.__chartwick.store.get().prefs['economy.view'] ?? null;
const START = { view: 'map', id: 'gdp', region: '', picks: ['US', 'CN', 'DE'].map((id, slot) => ({ id, slot })), code: 'DE', years: 25, scale: 'normal', sort: { by: 'value', up: false } };
const GROUPS = ['1W', 'EU', 'EA', 'G7', 'G20', 'OECD'];
const period = () => document.querySelector('.ec-period').textContent;

export default async function economy(t) {
  const start = async (options) => {
    const page = await t.open(options);
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.clock.setFixedTime(new Date(NOW * 1000));
    return page;
  };
  const api = (page, path) => page.evaluate(async (p) => (await fetch(p)).json(), path);
  /** The page as it is at first, with a part of the state changed */
  const fresh = async (page, part = {}) => {
    const v = { ...START, ...part };
    await page.evaluate((x) => window.__chartwick.store.update((s) => { s.prefs['economy.view'] = x; }), v);
    await run(page, 'markets.economy');
    await page.waitForFunction((x) => document.querySelector('.ec [data-view].active')?.dataset.view === x, v.view);
    await page.waitForSelector({ map: '.ec-list .ec-row', table: '.ec-table tr[data-code]', country: '.ec-figures tr[data-id]' }[v.view]);
    if (v.view === 'map') await page.waitForSelector('.ec-map[data-drawn="yes"]');
    await run(page, 'economy.steps');
    await run(page, 'economy.latest');
    await run(page, 'economy.whole');
    await drawn(page);
  };
  const valueAt = (r, code, name) => r.areas[code]?.v[Number(name) - Number(r.first) - r.areas[code].at] ?? null;
  const ranked = (r, name) => Object.keys(r.areas).filter((c) => !GROUPS.includes(c) && valueAt(r, c, name) !== null).sort((a, b) => valueAt(r, b, name) - valueAt(r, a, name));
  const short = (v) => (v >= 1e12 ? `${(v / 1e12).toFixed(2)}T` : v >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : v.toLocaleString('en-US', { maximumFractionDigits: 0 }));
  const tip = (page) => page.evaluate(() => { const el = document.querySelector('.ec-tip'); return el.hidden ? null : Array.from(el.children, (c) => c.textContent); });
  /** Moves over the map until the tip names the country; null for the sea */
  const find = async (page, name) => {
    const b = await page.locator('.ec-map').boundingBox();
    for (let y = b.y + b.height * 0.2; y < b.y + b.height * 0.95; y += 9) {
      for (let x = b.x + 12; x < b.x + b.width - 60; x += 14) {
        await page.mouse.move(x, y);
        const said = await tip(page);
        if ((said?.[0] ?? null) === name) return { x, y, said };
      }
    }
    throw new Error(`${name} is not on the map`);
  };
  const page = await start();
  const gdp = await api(page, '/api/economy/indicator?id=gdp');

  await t.step('a page of "World": the map, its list and its legend say what the server says', async () => {
    await run(page, 'markets.world');
    await page.click('.wd-switch [data-page="economy"]');
    await page.waitForSelector('.ec-map[data-drawn="yes"]');
    await page.waitForSelector('.ec-list .ec-row');
    t.equal(await page.locator('.mk-top .tab.active').getAttribute('data-tab'), 'world', 'the name in the bar');
    await fresh(page);
    const now = await page.evaluate(period);
    const order = ranked(gdp, now);
    const rows = await page.locator('.ec-row:not(.group)').evaluateAll((l) => l.map((x) => [x.dataset.code, x.querySelector('.ec-rank').textContent, x.querySelector('.ec-value').textContent]));
    t.equal(rows.length, order.length, 'as many as have a figure');
    t.equal(rows.slice(0, 10), order.slice(0, 10).map((c, i) => [c, String(i + 1), short(valueAt(gdp, c, now))]), 'the first ten');
    const us = await find(page, 'United States');
    t.equal(us.said.slice(1), [`${short(valueAt(gdp, 'US', now))} USD`, `Rank ${order.indexOf('US') + 1} of ${order.length}`], 'the tip');
    await t.shot(page, 'map');
    t.equal(await page.locator('.ec-legend .ec-step').count(), 8, 'seven steps and "no figure"');
    t.ok((await page.locator('.ec-source').innerText()).includes('World Bank') && (await page.locator('.ec-source a').getAttribute('href')).startsWith('https://'), 'the source');
  });

  await t.step('the slider, its buttons and playing go through the years; a year nobody published is empty', async () => {
    const newest = Number(await page.evaluate(period));
    await page.click('[data-act="prev"]');
    await page.waitForFunction((x) => document.querySelector('.ec-period').textContent === x, String(newest - 1));
    t.equal(await page.locator('.ec-row:not(.group)').first().getAttribute('data-code'), ranked(gdp, String(newest - 1))[0], 'the list follows');
    await page.locator('.ec-slider').focus();
    await page.keyboard.press('Home');
    await page.waitForFunction((x) => document.querySelector('.ec-period').textContent === x, gdp.first);
    await page.click('[data-act="play"]');
    await page.waitForFunction((x) => Number(document.querySelector('.ec-period').textContent) > Number(x) + 2, gdp.first);
    await page.click('[data-act="play"]');
    const stopped = await page.evaluate(period);
    t.ok(Number(stopped) < newest, stopped);
    const [code, gap] = Object.entries(gdp.areas).find(([c, s]) => !GROUPS.includes(c) && s.v.at(-2) === null && s.v.at(-1) !== null);
    const hole = gap.at + gap.v.length - 2;
    await page.evaluate((n) => { const s = document.querySelector('.ec-slider'); s.value = String(n); s.dispatchEvent(new Event('input', { bubbles: true })); }, hole);
    await page.waitForFunction((x) => document.querySelector('.ec-period').textContent === x, String(Number(gdp.first) + hole));
    t.equal(await page.locator(`.ec-row[data-code="${code}"]`).count(), 0, `${code} has no figure for that year`);
    await run(page, 'economy.latest');
  });

  await t.step('zoom with the wheel and the buttons, drag; a step of the legend, a region, a country marked', async () => {
    const b = await page.locator('.ec-map').boundingBox();
    const middle = { x: b.x + b.width * 0.52, y: b.y + b.height * 0.3 };
    await page.mouse.move(middle.x, middle.y);
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -200);
    await page.waitForSelector('.ec-map.zoomed');
    await page.mouse.move(middle.x + 1, middle.y);
    const before = (await tip(page))?.[0];
    await page.mouse.down();
    await page.mouse.move(middle.x - 250, middle.y + 40, { steps: 5 });
    await page.mouse.up();
    await page.mouse.move(middle.x + 2, middle.y);
    t.ok((await tip(page))?.[0] !== before, `still ${before}`);
    await t.shot(page, 'zoomed');
    await page.click('[data-zoom="all"]');
    await page.waitForFunction(() => !document.querySelector('.ec-map').classList.contains('zoomed'));
    const step = page.locator('.ec-step[data-step="6"]');
    const n = Number((await step.getAttribute('data-tip')).match(/\d+/)[0]);
    await step.click();
    await page.waitForFunction((x) => document.querySelectorAll('.ec-row').length === x, n);
    await t.shot(page, 'one-step');
    await step.click();
    await page.click('[data-pill="region"]');
    await page.locator('.menu-item', { hasText: 'Europe' }).click();
    await page.waitForSelector('.ec-map.zoomed');
    t.equal(await page.locator('.ec-row[data-code="US"]').count(), 0, 'only Europe');
    await page.locator('.ec-row[data-code="DE"]').click();
    await page.waitForSelector('.ec-row.on[data-code="DE"]');
    await drawn(page);
    await t.shot(page, 'europe');
    await fresh(page);
  });

  await t.step('another indicator from the list: growth in two colours, a policy rate that lacks a bank, a rate whose source is silent', async () => {
    const choose = async (topic, name) => {
      await page.click('[data-pill="indicator"]');
      await page.locator('.menu-item', { hasText: topic }).click();
      await page.locator('.menu-item[data-item="economy.indicator"]', { hasText: name }).first().click();
      await closeMenus(page);
    };
    await choose('Output', 'Real GDP growth');
    await page.waitForFunction(() => document.querySelector('.ec h2').textContent === 'Real GDP growth' && document.querySelector('.ec-row'));
    t.equal(await page.locator('.ec-step').count(), 7, 'three steps on each side and "no figure"');
    await drawn(page);
    await t.shot(page, 'growth');
    await choose('Interest rates', 'Policy rate');
    await page.locator('.ec .mk-notice', { hasText: 'No answer lately for: Sweden' }).waitFor();
    const words = await page.locator('.ec-source').innerText();
    for (const x of ['is subject to the Terms of Use posted at newyorkfed.org', 'This service uses the API provided by the "Bank of Japan', 'Hong Kong Monetary Authority, www.hkma.gov.hk', 'Open Database License', 'Source: the CNB'])
      t.ok(words.includes(x), `the words a bank asks for: ${x}`);
    t.ok(!words.includes('Riksbank'), 'none of the bank that lacks');
    t.equal(await page.locator('.ec-row').count() > 5, true, 'the banks that answer');
    t.ok(await page.locator('.ec-source').evaluate((el) => el.scrollHeight <= el.clientHeight + 1), 'all the words are in sight');
    await t.shot(page, 'policy');
    await page.setViewportSize({ width: 390, height: 844 });
    await drawn(page);
    t.ok(await page.locator('.ec-source').evaluate((el) => el.clientHeight <= 140 && el.getBoundingClientRect().bottom <= innerHeight), 'the words leave room on a phone');
    await t.shot(page, 'policy-phone');
    await page.setViewportSize({ width: 1440, height: 900 });
    await drawn(page);
    await choose('Interest rates', 'Overnight');
    await page.locator('.ec .mk-notice', { hasText: 'No answer from OECD, so there is nothing to show yet' }).waitFor();
    await t.shot(page, 'silent');
    await fresh(page, { id: 'inflation-m' });
    t.ok(/^[A-Z][a-z]{2} 2026$/.test(await page.evaluate(period)), 'a month');
    t.ok((await page.locator('.ec-source').innerText()).includes('Eurostat'), 'both sources');
  });

  await t.step('the table: sorted by its headings; nine countries over time, from their start as well', async () => {
    await fresh(page, { view: 'table' });
    const order = ranked(gdp, await page.evaluate(period));
    t.equal(await page.locator('.ec-table tr[data-code]:not(.group)').first().getAttribute('data-code'), order[0], 'the highest first');
    await page.click('[data-sort="value"]');
    await page.waitForFunction((c) => document.querySelector('.ec-table tr[data-code]:not(.group)').dataset.code === c, order.at(-1));
    await page.click('[data-sort="name"]');
    await page.waitForFunction(() => document.querySelector('.ec-table [data-col="name"]').getAttribute('aria-sort') === 'ascending');
    await page.click('[data-sort="value"]');
    for (const c of ['JP', 'IN', 'GB', 'FR', 'BR', 'CA']) {
      await page.selectOption('.ec-pick', c);
      await page.waitForSelector(`[data-pick="${c}"]`);
    }
    t.ok(await page.locator('.ec-pick').isDisabled(), 'nine are all there is room for');
    const box = await page.locator('.gr-box .st-plot').boundingBox();
    await page.mouse.move(box.x + box.width - 62, box.y + 80);
    const said = await page.locator('.gr-box .st-plot-tip').innerText();
    t.ok(said.includes(short(valueAt(gdp, 'US', gdp.last))) && said.includes('United States'), said);
    await t.shot(page, 'table');
    await page.click('[data-scale="indexed"]');
    await page.click('[data-years="10"]');
    await drawn(page);
    await t.shot(page, 'indexed');
    await page.locator('[data-pick="JP"] .mk-pill-x').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-pick]').length === 8);
    await page.locator('.ec-table tr[data-code="JP"]').click();
    await page.waitForFunction(() => document.querySelectorAll('[data-pick]').length === 9);
  });

  await t.step('the page of a country: every figure with its date, the one before and the rank', async () => {
    await fresh(page, { view: 'country' });
    await until(page, () => document.querySelector('.ec-scroll [role="status"]').hidden, null, { timeout: 60_000 });
    const r = await api(page, '/api/economy/country?code=DE');
    const rows = await page.locator('.ec-figures tr[data-id]').evaluateAll((l) => Object.fromEntries(l.map((x) => [x.dataset.id, Array.from(x.querySelectorAll('td'), (c) => c.textContent)])));
    t.equal(Object.keys(rows).length, r.rows.length, 'all indicators');
    const own = r.rows.find((x) => x.id === 'gdp');
    t.equal([rows.gdp[0], rows.gdp[1], rows.gdp[2], rows.gdp[4]], [short(own.value), own.date, short(own.prev), `${own.rank} / ${own.of}`], 'the GDP');
    t.equal(rows.overnight[0], 'does not answer', 'the silent source');
    await t.shot(page, 'country');
    t.equal(await page.locator('.ec-words').innerText(), 'Source: European Central Bank.', 'the bank of Germany asks for its name');
    await page.selectOption('.ec-pick', 'US');
    await page.locator('.ec-words', { hasText: 'is subject to the Terms of Use posted at newyorkfed.org' }).waitFor();
    await page.selectOption('.ec-pick', 'FR');
    await page.waitForFunction(() => document.querySelector('.ec-country-head h2').textContent === 'France');
    t.equal(await page.locator('[data-act="yields"]').count(), 0, 'France has no curve here');
    await page.locator('.ec-figures tr[data-id="inflation"]').click();
    await page.waitForSelector('[data-pick="FR"]');
    t.equal(await page.locator('.ec h2').first().innerText(), 'Inflation', 'a figure opens its table');
  });

  const files = (name, want) => ({
    click: async (p, open, item) => {
      const [f] = await Promise.all([p.waitForEvent('download'), clickItem(p, open, item)]);
      t.ok(name.test(f.suggestedFilename()), f.suggestedFilename());
      await f.saveAs(`${t.out}/${f.suggestedFilename()}`);
      t.ok(want(readFileSync(`${t.out}/${f.suggestedFilename()}`)), 'what is in the file');
    },
  });
  /** Every entry leaves the page as this menu wants it. */
  const checksFor = (part) => {
    const back = (p) => fresh(p, part);
    const set = (o = {}) => plain(view, { after: back, ...o });
    const legend = () => document.querySelectorAll('.ec-step.on').length;
    return {
      'economy.country': set({ after: async (p) => { await p.waitForSelector('.ec-figures tr[data-id]'); await back(p); } }),
      'economy.open': set({ after: async (p) => { await p.waitForSelector('.ec [data-view="table"].active, .ec [data-view="map"].active'); await back(p); } }),
      'economy.view': set(),
      'economy.indicator': set({ radio: true }),
      'economy.region': set({ radio: true }),
      'economy.compare': set(),
      'economy.only': set(),
      'economy.years': set({ radio: true }),
      'economy.scale': set({ radio: true }),
      'economy.clear': set({ after: async (p) => { await p.locator('.gr-empty', { hasText: 'Add a country' }).waitFor(); await p.locator('.toast button', { hasText: 'Undo' }).click(); await p.waitForSelector('[data-pick="US"]'); await back(p); } }),
      'economy.latest': plain(period, { before: (p) => p.click('[data-act="prev"]') }),
      'economy.goTo': plain(() => [document.querySelector('.ec-map').classList.contains('zoomed'), document.querySelector('.ec-row.on')?.dataset.code], { after: back }),
      'economy.whole': plain(() => document.querySelector('.ec-map').classList.contains('zoomed'), { before: (p) => run(p, 'economy.zoom', 1.3), want: (_i, _b, now) => now === false }),
      'economy.step': plain(legend, { after: back }),
      'economy.steps': plain(legend, { before: (p) => run(p, 'economy.step', 3), after: back }),
      'economy.copyText': copies((text) => text.length > 2 && !/undefined|NaN|null/.test(text)),
      'economy.copy': copies((text) => text.split('\n').length > 5 && !/undefined|NaN|null/.test(text)),
      'economy.export': files(/^[a-zA-Z0-9-]+\.csv$/, (b) => b.toString().trim().split('\r\n').length > 5 && !/undefined|NaN|null/.test(b.toString())),
      'economy.image': files(/^[a-zA-Z0-9-]+\.png$/, (b) => b.length > 5000 && b.subarray(1, 4).toString() === 'PNG'),
      'markets.refresh': { click: (p, open, item) => Promise.all([p.waitForResponse((r) => r.url().includes('/api/economy')), clickItem(p, open, item)]) },
      'economy.chart': plain(() => window.__chartwick.chart().plugin('indicators').list().map((x) => x.name ?? x.id), { after: async (p) => { await p.locator('.toast', { hasText: 'is on the chart' }).last().waitFor(); await run(p, 'indicator.removeAll'); } }),
      'yields.country': plain(() => window.__chartwick.store.get().prefs['yields.view'] ?? null, { after: async (p) => { await p.waitForSelector('.yld-table tbody tr'); await p.evaluate(() => window.__chartwick.store.update((s) => { delete s.prefs['yields.view']; })); await back(p); } }),
    };
  };
  const every = async (p, name, part, open, only) => {
    const seen = { clicked: [], disabled: [], failures: [] };
    await fresh(p, part);
    await clickEvery(t, p, name, open, checksFor(part), seen, only);
    t.equal(seen.failures, [], `entries of the menu: ${name}`);
  };
  const right = (p, sel) => async () => {
    await p.locator(sel).first().click({ button: 'right' });
    await p.waitForSelector('.menu-pop');
  };

  await t.step('menus of the map: a country, the sea, a step of the legend, a row of the list; every entry', async () => {
    await fresh(page);
    const germany = await find(page, 'Germany');
    await rightClick(page, germany);
    await t.shot(page, 'menu-country');
    await closeMenus(page);
    await every(page, 'a country on the map', {}, () => rightClick(page, germany));
    const sea = await find(page, null);
    // Of 37 indicators and seven regions a few are enough: they are all the same entry.
    const some = (x) => !['economy.indicator', 'economy.region'].includes(x.id) || ['GDP per head', 'Inflation', 'Africa', 'Whole world'].includes(x.label);
    await every(page, 'the sea', {}, () => rightClick(page, sea), some);
    await every(page, 'a step', {}, right(page, '.ec-step[data-step="5"]'));
    await every(page, 'a row of the list', {}, right(page, '.ec-row[data-code="US"]'));
    await every(page, 'a group of countries', {}, right(page, '.ec-row[data-code="1W"]'));
    // What is grey while there is nothing to go back from
    await fresh(page);
    await page.click('[data-act="prev"]');
    await run(page, 'economy.step', 3);
    await run(page, 'economy.zoom', 1.3);
    for (const [id, now] of [['economy.steps', () => document.querySelectorAll('.ec-step.on').length === 0], ['economy.whole', () => !document.querySelector('.ec-map.zoomed')], ['economy.latest', () => document.querySelector('.ec-slider').value !== '0']]) {
      await right(page, '.ec-legend .none')();
      await page.click(`.menu-item[data-item="${id}"]`);
      await page.waitForFunction(now);
    }
  });

  await t.step('menus of the table: the picture, a country in it, a row; and of a figure of a country', async () => {
    const table = { view: 'table' };
    await every(page, 'the picture', table, right(page, '.gr-box .st-plot'), (x) => x.id !== 'economy.indicator' || x.label === 'Population');
    await every(page, 'a country of the picture', table, right(page, '[data-pick="DE"]'));
    await every(page, 'a row', table, right(page, '.ec-table tr[data-code="JP"] th'));
    await every(page, 'the headings', table, right(page, '.ec-table thead [data-col="rank"]'), ['economy.view', 'economy.copy', 'economy.export', 'economy.image']);
    await every(page, 'a figure', { view: 'country' }, right(page, '.ec-figures tr[data-id="life"] th'));
  });

  await t.step('from the calendar to the country and to its figure; from there to the yields', async () => {
    await run(page, 'markets.calendar');
    await page.locator('.cal-row[data-id]', { hasText: 'CPI YoY' }).first().click({ button: 'right' });
    await page.click('.menu-item[data-item="economy.open"]');
    await page.waitForFunction(() => document.querySelector('.ec h2')?.textContent === 'Inflation, by month');
    await fresh(page, { view: 'country' });
    await page.click('[data-act="yields"]');
    await page.waitForSelector('.yld [data-country="DE"].active');
    await page.waitForSelector('.yld-table tbody tr');
  });

  await t.step('a figure on the chart: each value counts from the time it was out', async () => {
    await run(page, 'indicator.removeAll');
    await fresh(page, { view: 'country' });
    await right(page, '.ec-figures tr[data-id="inflation-m"] th')();
    await page.click('.menu-item[data-item="economy.chart"]');
    await page.locator('.toast button', { hasText: 'Go to the chart' }).last().click();
    const r = await api(page, '/api/economy/indicator?id=inflation-m');
    const got = await until(page, () => {
      const c = window.__chartwick.chart();
      const m = c.plugin('indicators');
      const [i] = m.list();
      const v = i && m.result(i.key)?.plots?.[0]?.values;
      if (!v || v.at(-1) === null) return null;
      const bars = c.data.bars.slice(-v.length);
      return { last: v.at(-1), days: bars.filter((_, k) => k > 0 && v[k] !== v[k - 1]).map((b) => new Date(b.srcFrom * 1000).getUTCDate()) };
    }, null, { timeout: 30_000 });
    // The newest was read after the last bar had ended, which therefore has the one before.
    const before = r.areas.DE.v.slice(0, -1).findLast((v) => v !== null);
    t.ok(Math.abs(got.last - before) < 1e-6, `${got.last} is not ${before}`);
    // The first of a month, or the first day of trading after it
    t.ok(got.days.length > 5 && got.days.every((d) => d <= 5), `new values on the days ${got.days}`);
    await t.shot(page, 'chart');
    await run(page, 'indicator.removeAll');
  });

  await t.step('light: the map and the table', async () => {
    const light = await start({ theme: 'light', viewport: { width: 1920, height: 1000 } });
    await fresh(light);
    await t.shot(light, 'light');
    await fresh(light, { id: 'account' });
    await t.shot(light, 'light-account');
    await fresh(light, { view: 'table' });
    await t.shot(light, 'light-table');
    await light.context().close();
  });

  await t.step('phone in Chinese: as wide as the screen, a tap, menus by long press', async () => {
    const phone = await start({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    const width = (sel) => phone.evaluate((s) => [document.documentElement.scrollWidth, document.querySelector(s).scrollWidth - document.querySelector(s).clientWidth], sel);
    await fresh(phone);
    t.equal(await width('.ec-map-part'), [390, 0], 'the map is no wider than the screen');
    await t.shot(phone, 'phone');
    const b = await phone.locator('.ec-map').boundingBox();
    const china = { x: b.x + b.width * 0.76, y: b.y + b.height * 0.36 };
    await phone.touchscreen.tap(china.x, china.y);
    await phone.waitForFunction(() => !document.querySelector('.ec-tip').hidden);
    t.equal((await tip(phone))[0], '中国', 'a tap says what it is');
    t.equal(await phone.evaluate(() => document.querySelector('.ec-map-part').scrollTop), 0, 'the map stays in sight');
    await t.shot(phone, 'phone-tap');
    const hold = (sel) => async () => {
      const el = phone.locator(sel).first();
      await el.scrollIntoViewIfNeeded();
      const r = await el.boundingBox();
      await longPress(phone, { x: r.x + Math.min(r.width / 2, 120), y: r.y + r.height / 2 });
    };
    await every(phone, 'a country, long press', {}, () => longPress(phone, china), ['economy.goTo', 'economy.copyText', 'economy.compare', 'economy.country']);
    await every(phone, 'a step, long press', {}, hold('.ec-step[data-step="5"]'));
    await fresh(phone, { view: 'table' });
    t.equal(await width('.ec-scroll'), [390, 0], 'the table is no wider than the screen');
    await t.shot(phone, 'phone-table');
    await every(phone, 'the picture, long press', { view: 'table' }, hold('.gr-box .st-plot'), ['economy.years', 'economy.scale', 'economy.export']);
    await fresh(phone, { view: 'country' });
    t.equal(await width('.ec-scroll'), [390, 0], 'the country is no wider than the screen');
    await t.shot(phone, 'phone-country');
    await every(phone, 'a figure, long press', { view: 'country' }, hold('.ec-figures tr[data-id="gdp"] th'), ['economy.copyText', 'economy.open']);
    await phone.context().close();
  });
}

import { join } from 'node:path';
import { openPine, run } from '../checks-panels.mjs';
import { start } from '../chart.mjs';
import { DESKTOP, PHONE, ROOT, until } from '../lib.mjs';
import { closeMenus } from '../menus.mjs';

/** A folder of extras with pictures, scripts and a first list; some of its files are broken on purpose. */
export const serverArgs = ['-extras', join(ROOT, 'server/internal/extras/testdata/sample')];

const row = (symbol) => `.wl-row[data-symbol="${symbol}"]`;
const painted = (page, scope) => page.waitForSelector(`${scope} .logo.painted`, { state: 'attached' });
const picture = (page, scope) => page.locator(`${scope} .logo > img`).first().evaluate((e) => [decodeURIComponent(e.getAttribute('src')).replace(/\?v=[0-9a-f]{16}$/, ' added'), e.naturalWidth > 0]);
const inds = () => window.__chartwick.chart().plugin('indicators').list().map((i) => i.id);
/** Every indicator on the chart has its result */
const settled = (page, n) =>
  page.waitForFunction((n) => {
    const m = window.__chartwick.chart().plugin('indicators');
    return m.list().length === n && m.list().every((i) => m.result(i.key) || m.problem(i.key));
  }, n);

export default async function (t) {
  const page = await t.open({ viewport: DESKTOP });

  await t.step('the first list and the first alert are those of the folder', async () => {
    const list = await page.evaluate(() => window.__chartwick.store.get().watchlists.map((w) => [w.name, w.sections.map((s) => [s.name, s.symbols.map((x) => x.symbol)])]));
    t.equal(list, [['Sample list', [['SHARES', ['US:AAPL', 'US:MSFT', 'US:NVDA', 'US:AMZN']], ['OTHERS', ['BITSTAMP:BTCUSD', 'CME:NQ']]]]], 'the list');
    t.equal(await page.evaluate(async () => (await (await fetch('/api/alerts')).json()).alerts.map((a) => a.symbol)), ['US:AAPL'], 'alerts');
  });

  await t.step('pictures of the folder are in the list, and broken ones are left out', async () => {
    for (const s of ['US:AAPL', 'US:MSFT', 'US:NVDA', 'BITSTAMP:BTCUSD', 'CME:NQ']) await painted(page, row(s));
    await page.waitForFunction(() => /\?v=/.test(document.querySelector('.wl-row[data-symbol="US:AAPL"] .logo.painted > img')?.getAttribute('src') ?? ''));
    const got = {};
    for (const s of ['US:AAPL', 'US:MSFT', 'US:NVDA', 'BITSTAMP:BTCUSD', 'CME:NQ']) got[s] = await picture(page, row(s));
    t.equal(got, {
      'US:AAPL': ['/api/logo/US:AAPL added', true],
      'US:MSFT': ['/api/logo/US:MSFT added', true],
      'US:NVDA': ['/api/logo/US:NVDA', true],
      'BITSTAMP:BTCUSD': ['/api/logo/BTC added', true],
      'CME:NQ': ['/api/logo/CME:NQ added', true],
    }, 'where the pictures are from');
    t.ok((await page.title()) !== 'it ran', 'a script in a picture ran');
    await t.shot(page, 'list');
  });

  await t.step('a drawing cannot be opened as a page', async () => {
    const tab = await page.context().newPage();
    const r = await tab.goto(`${t.server.url}/api/logo/BTC`);
    t.equal([r.status(), (await r.text()).includes('<svg')], [403, false], 'opened in a tab');
    await tab.close();
  });

  await t.step('the same pictures in the search, the details and the legend', async () => {
    await start(page, 'US:AAPL', '1D');
    await painted(page, '.legend-main');
    t.equal((await picture(page, '.legend-main'))[0], '/api/logo/US:AAPL added', 'legend');
    await run(page, 'symbol.search', {});
    await page.fill('.search-dialog input', 'btc');
    await painted(page, '.search-row[data-symbol="BITSTAMP:BTCUSD"]');
    t.equal((await picture(page, '.search-row[data-symbol="BITSTAMP:BTCUSD"]'))[0], '/api/logo/BTC added', 'search');
    await t.shot(page, 'search');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.search-dialog', { state: 'detached' });
    await page.evaluate(() => window.__chartwick.panels.open('details'));
    await page.waitForFunction(() => document.querySelector('.dt-price')?.closest(':has(.logo)')?.querySelector('.logo.painted'));
    await t.shot(page, 'details');
    await page.evaluate(() => window.__chartwick.panels.open('watchlist'));
    await start(page, 'BTCUSDT', '1D');
    await page.waitForFunction(() => /\/BTC\?v=/.test(document.querySelector('.legend-main .logo.painted > img')?.getAttribute('src') ?? ''));
    await start(page, 'US:AAPL', '1D');
  });

  await t.step('scripts of the folder are a group of the list, one with its error, and none that is not to be offered', async () => {
    await run(page, 'indicator.add');
    await page.waitForSelector('.ind-dialog .ind-row');
    const cats = await page.locator('.ind-dialog .ind-cat').allTextContents();
    t.ok(cats.includes('Scripts of this server'), `groups: ${cats}`);
    await page.click('.ind-cats .chip:text-is("Scripts of this server")');
    const rows = await page.locator('.ind-dialog .ind-row').evaluateAll((els) => els.map((e) => [e.dataset.id, e.querySelector('.ind-row-name').textContent, Boolean(e.querySelector('.kind-error'))]));
    t.equal(rows.sort(), [['extra:broken', 'broken', true], ['extra:midline', 'Midline of the sample', false], ['extra:two-averages', 'Two averages of the sample', false]], 'the group');
    t.equal(await page.locator('.ind-dialog [aria-label*="Delete"], .ind-dialog .ind-row .danger').count(), 0, 'buttons to delete one');
    await t.shot(page, 'group');
    await page.fill('.ind-dialog .search-input', 'old range');
    t.equal(await page.locator('.ind-dialog .ind-row[data-id="extra:old-range"]').count(), 0, 'one that is not to be offered');
    await page.fill('.ind-dialog .search-input', 'midline');
    await page.click('.ind-dialog .ind-row[data-id="extra:midline"]');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.ind-dialog', { state: 'detached' });
    await settled(page, 1);
    const plots = await page.evaluate(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.result(m.list()[0].key).plots.map((p) => [p.title, p.values.some((v) => v !== null)]); });
    t.equal(plots, [['Middle', true]], 'what it draws');
  });

  await t.step('a chart that names one that is not offered has it, with its settings', async () => {
    await run(page, 'indicator.add', { id: 'extra:old-range', name: 'Old range' });
    await settled(page, 2);
    t.equal(await page.evaluate(inds), ['extra:midline', 'extra:old-range'], 'on the chart');
    t.ok((await page.locator('.legend-row').allTextContents()).some((x) => x.includes('Old range')), 'its name in the legend');
    await page.evaluate(() => window.__chartwick.commands.run('indicator.settings', { ids: [window.__chartwick.chart().plugin('indicators').list()[1].key] }));
    await page.waitForSelector('.settings-dialog');
    const field = page.locator('.settings-dialog input[type=number]').first();
    t.equal(await field.inputValue(), '10', 'the input of the script');
    await field.fill('30');
    await t.shot(page, 'settings');
    await page.locator('.dialog .dialog-foot').getByRole('button', { name: 'OK', exact: true }).click();
    await page.waitForSelector('.dialog', { state: 'detached' });
    await page.waitForFunction(() => Object.values(window.__chartwick.chart().plugin('indicators').list()[1].inputs ?? {}).includes(30));
    await settled(page, 2);
    await page.waitForTimeout(700);
    await t.shot(page, 'chart');
  });

  await t.step('alerts on both', async () => {
    await run(page, 'alert.create', {});
    await page.waitForSelector('.alert-dialog');
    const left = page.locator('.alert-dialog [data-f="c0.left"]').first();
    await page.waitForFunction(() => document.querySelector('.alert-dialog optgroup[label="Scripts of this server"]'));
    const options = await left.locator('option').evaluateAll((els) => els.map((e) => e.textContent));
    t.ok(options.some((x) => x.includes('Midline')) && options.some((x) => x.includes('Old range')), `sources: ${options.slice(0, 40)}`);
    t.ok(!options.some((x) => x === 'broken'), 'one that does not compile is offered');
    await t.shot(page, 'alert');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.alert-dialog', { state: 'detached' });
    for (const indicatorId of ['extra:midline', 'extra:old-range']) {
      const status = await page.evaluate(async (indicatorId) => {
        const body = { symbol: 'US:AAPL', tf: '1D', trigger: 'once', name: indicatorId, conditions: [{ left: { type: 'plot', indicatorId, plot: 0 }, op: 'crossing', right: { type: 'value', value: 1e6 } }] };
        return (await fetch('/api/alerts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status;
      }, indicatorId);
      t.ok(status === 200 || status === 201, `${indicatorId}: ${status}`);
    }
    // The server judges them: no trouble with either of them.
    await until(page, async () => { const l = (await (await fetch('/api/alerts')).json()).alerts.filter((a) => a.name.startsWith('extra:')); return l.length === 2 && l.every((a) => a.enabled && !a.error && a.now?.length > 0); }, undefined, { timeout: 30_000 });
  });

  await t.step('its text is read only, and a copy can be changed and saved', async () => {
    await openPine(page);
    await run(page, 'pine.open', { id: 'extra:midline', name: 'Midline' });
    await page.waitForFunction(() => window.__chartwick.pine().script.name.includes('Midline of the sample'));
    t.equal(await page.evaluate(() => window.__chartwick.pine().script.readOnly), true, 'read only');
    await run(page, 'pine.open', { id: 'extra:midline', name: 'Midline', copy: true });
    await page.waitForFunction(() => !window.__chartwick.pine().script.readOnly);
    t.ok(await page.evaluate(() => window.__chartwick.pine().script.source.includes('ta.highest(high, length)')), 'the text of the copy');
    await t.shot(page, 'copy');
    await run(page, 'pine.save');
    await page.fill('.dialog input', 'My midline');
    await page.click('.dialog .btn.primary');
    await page.waitForFunction(() => /^user:/.test(window.__chartwick.pine().script.id ?? ''));
    const ids = await page.evaluate(async () => (await (await fetch('/api/indicators')).json()).indicators.map((i) => i.id).filter((x) => /^(extra|user):/.test(x)));
    t.ok(ids.includes('extra:midline') && ids.some((x) => x.startsWith('user:my-midline')), `scripts: ${ids}`);
    await page.evaluate(() => window.__chartwick.panels.toggle('pine'));
  });

  await t.step('a strategy of the folder is tested', async () => {
    await run(page, 'indicator.removeAll');
    await run(page, 'indicator.add', { id: 'extra:two-averages', name: 'Two averages' });
    await settled(page, 1);
    const trades = await page.evaluate(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.result(m.list()[0].key).strategy !== undefined; });
    t.ok(trades, 'no report of the strategy');
    await page.evaluate(() => window.__chartwick.panels.open('tester'));
    await page.waitForTimeout(1000);
    await t.shot(page, 'strategy');
    await page.evaluate(() => window.__chartwick.panels.toggle('tester'));
    await run(page, 'indicator.removeAll');
  });

  await t.step('the log names every file that is left out, once', async () => {
    const lines = t.server.log().split('\n').filter((l) => l.includes(' extras: '));
    const names = ['logos/US_NVDA.svg', 'logos/US_AMZN.png', 'logos/no name for a symbol.svg', 'indicators/a name with spaces.pine', 'indicators/broken.pine', 'seed/watchlist.txt', 'seed/alerts.json'];
    for (const name of names) t.equal(lines.filter((l) => l.includes(` extras: ${name}: `)).length, 1, `lines about ${name} in\n${lines.join('\n')}\n`);
    t.ok(lines.some((l) => /extras: files read: \d+, problems: \d+$/.test(l)), 'the line at the end of the start');
    t.save('log.txt', lines.join('\n'));
  });

  await t.step('in Chinese, and on a phone', async () => {
    const zh = await t.open({ lang: 'zh-CN', theme: 'light' });
    await run(zh, 'indicator.add');
    await zh.click('.ind-cats .chip:text-is("本服务器自带的脚本")');
    t.equal(await zh.locator('.ind-dialog .ind-row').count(), 3, 'scripts');
    await zh.locator('.ind-row[data-id="extra:broken"] .kind-error').hover();
    await t.shot(zh, 'group-zh');
    await zh.keyboard.press('Escape');
    await closeMenus(zh);
    const phone = await t.open({ viewport: PHONE, touch: true });
    await run(phone, 'panel.watchlist');
    await painted(phone, row('BITSTAMP:BTCUSD'));
    await phone.waitForFunction(() => /\?v=/.test(document.querySelector('.wl-row[data-symbol="US:AAPL"] .logo.painted > img')?.getAttribute('src') ?? ''));
    await t.shot(phone, 'phone');
  });
}

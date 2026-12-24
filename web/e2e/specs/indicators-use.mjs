import { run, start, zoomTo } from '../chart.mjs';
import { PHONE, ready, until } from '../lib.mjs';
import { drawn } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

/** Runs `fn(chart, manager, arg)` in the page. */
const on = (page, fn, arg) => page.evaluate(`(${fn})(window.__chartwick.chart(), window.__chartwick.chart().plugin('indicators'), ${JSON.stringify(arg ?? null)})`);
const settled = (page, n) => until(page, (k) => { const l = window.__chartwick.chart().plugin('indicators').entries; return l.length === k && l.every((e) => e.error || (e.view && !e.loading)); }, n, { timeout: 30_000 });
const names = (page) => page.locator('.ind-dialog .ind-row-name').evaluateAll((els) => els.map((e) => e.firstChild.textContent));
const labels = (page) => on(page, (_c, m) => m.list().map((i) => m.label(i.key)));
const colours = (page) => on(page, (_c, m) => m.entries.map((e) => e.view.plots[0].series.options().color));
/** Times and values of a plot of the n-th indicator */
const plot = (page, n, title) => on(page, (_c, m, [k, name]) => { const r = m.result(m.list()[k].key); return r.t.map((t, i) => [t, r.plots.find((p) => p.title === name).values[i]]); }, [n, title]);
const add = async (page, id) => {
  const n = await on(page, (_c, m) => m.list().length);
  await run(page, 'indicator.add', { id, name: id });
  await settled(page, n + 1);
  const error = await on(page, (_c, m) => m.problem(m.list().at(-1).key));
  if (error) throw new Error(`${id}: ${error}`);
};
const NEW = ['gmma', 'std_error_bands', 'high_low_52w', 'accelerator', 'linreg_slope', 'stdev', 'chaikin_volatility', 'asi', 'ma_channel', 'psy'];

export default async function (t) {
  const page = await t.open();
  await start(page, 'US:AAPL', '1D');

  await t.step('three averages out of the dialog, by abbreviation, by Chinese name and with a length', async () => {
    await page.click('.topbar [data-command="indicator.add"]');
    const input = page.locator('.ind-dialog .search-input');
    await page.waitForSelector('.ind-row');
    for (const [text, first] of [['ema', 'Exponential Moving Average'], ['均线', 'Simple Moving Average'], ['hma 20', 'Hull Moving Average'], ['筹码', 'Visible range volume profile'], ['布林带指标', 'Bollinger Bands']]) {
      await input.fill(text);
      await until(page, ([q, want]) => document.querySelector('.ind-dialog .search-input').value === q && document.querySelector('.ind-dialog .ind-row-name')?.firstChild.textContent === want, [text, first]);
      if (/Moving/.test(first)) await page.keyboard.press('Enter');
      if (text === '均线') await t.shot(page, 'search');
    }
    await settled(page, 3);
    await page.keyboard.press('Escape');
    t.equal(await labels(page), ['EMA 9', 'SMA 9', 'HMA 9'], 'names');
    const c = await colours(page);
    t.equal(new Set(c).size, 3, `colours ${c}`);
    await drawn(page);
    await t.shot(page, 'averages');
  });

  await t.step('favourites and recent ones stand first', async () => {
    await run(page, 'indicator.add');
    await page.waitForSelector('.ind-row');
    t.equal((await names(page)).slice(0, 3), ['Hull Moving Average', 'Simple Moving Average', 'Exponential Moving Average'], 'recent ones');
    await page.fill('.ind-dialog .search-input', 'macd');
    await page.locator('.ind-row[data-id="lib:macd"] .icon-btn').first().click();
    await page.fill('.ind-dialog .search-input', '');
    await until(page, () => document.querySelector('.ind-cat')?.textContent === 'Favorites');
    t.equal((await names(page))[0], 'Moving Average Convergence Divergence', 'the favourite');
    await t.shot(page, 'favourite');
    await page.keyboard.press('Escape');
  });

  await t.step('defaults: saved, used by the next one, back to those of the script', async () => {
    await run(page, 'indicator.removeAll');
    const dialog = async (n) => { await on(page, (_c, m, k) => window.__chartwick.commands.run('indicator.settings', { ids: [m.list()[k].key] }), n); await page.waitForSelector('.settings-dialog'); };
    const menu = async (id) => { await page.locator('.settings-dialog .dialog-foot').getByRole('button', { name: 'Defaults' }).click(); await page.click(`.menu-pop [data-item="${id}"]`); };
    const ok = async () => { await page.locator('.dialog .dialog-foot').getByRole('button', { name: 'OK', exact: true }).click(); await page.waitForSelector('.dialog', { state: 'detached' }); };
    const length = page.locator('.settings-dialog input[type=number]').first();
    await add(page, 'lib:rsi');
    await dialog(0);
    await t.shot(page, 'settings');
    await length.fill('21');
    await page.locator('.settings-tabs [data-tab="style"]').click();
    await t.shot(page, 'style');
    await page.locator('.form-row[data-key="precision"] select').selectOption('4');
    await menu('save');
    await ok();
    await add(page, 'lib:rsi');
    t.equal(await labels(page), ['RSI 21', 'RSI 21'], 'the next one');
    const text = await page.locator('.legend-row:not(.legend-main) .legend-values').last().textContent();
    t.ok(/\d\.\d{4}(\D|$)/.test(text), `four decimals in the legend: ${text}`);
    await dialog(1);
    await menu('script');
    t.equal(await length.inputValue(), '14', 'the length of the script');
    await menu('drop');
    await ok();
    await settled(page, 2);
    await add(page, 'lib:rsi');
    t.equal(await labels(page), ['RSI 21', 'RSI 14', 'RSI 14'], 'after the defaults were forgotten');
    await run(page, 'indicator.removeAll');
  });

  await t.step('the new ones, on a year of days', async () => {
    for (let i = 0; i < NEW.length; i += 4) {
      for (const id of NEW.slice(i, i + 4)) await add(page, `lib:${id}`);
      await zoomTo(page, 250);
      await t.shot(page, `new-${i / 4 + 1}`);
      await run(page, 'indicator.removeAll');
    }
  });

  await t.step('the high and low of 52 weeks are the same on every interval', async () => {
    await add(page, 'lib:high_low_52w');
    const day = new Map((await plot(page, 0, 'High')).filter(([, v]) => v !== null).map(([x, v]) => [new Date(x * 1000).toISOString().slice(0, 10), v]));
    t.ok(day.size > 100, `${day.size} days have one`);
    await start(page, 'US:AAPL', '1h');
    await settled(page, 1);
    const ends = new Map((await plot(page, 0, 'High')).map(([x, v]) => [new Date(x * 1000).toISOString().slice(0, 10), v]));
    const both = [...ends].filter(([d, v]) => v !== null && day.has(d));
    const off = both.filter(([d, v]) => Math.abs(v - day.get(d)) > 0.011);
    t.ok(both.length > 20 && off.length === 0, `${both.length} days compared, others: ${JSON.stringify(off.slice(0, 5).map(([d, v]) => [d, v, day.get(d)]))}`);
    await run(page, 'indicator.removeAll');
  });

  await t.step('ten indicators on 5,000 bars', async () => {
    await start(page, 'US:TEST', '1m');
    for (const id of ['ema', 'sma', 'vwap', 'bollinger', 'supertrend', 'rsi', 'macd', 'volume', 'atr', 'stochastic']) await run(page, 'indicator.add', { id: `lib:${id}`, name: id });
    await settled(page, 10);
    for (let i = 0; i < 40; i++) {
      const n = await on(page, (c) => c.data.length);
      if (n >= 5000) break;
      await on(page, (c) => c.lwc.timeScale().setVisibleLogicalRange({ from: -50, to: 200 }));
      await until(page, (was) => window.__chartwick.chart().data.length > was, n, { timeout: 15_000 });
    }
    await until(page, () => { const c = window.__chartwick.chart(); const m = c.plugin('indicators'); return m.entries.every((e) => !e.loading && e.result && e.result.t.length >= 4900); }, null, { timeout: 30_000 });
    const change = await on(page, async (_c, m) => {
      const { key } = m.list()[0];
      const at = performance.now();
      window.__chartwick.indicatorEdits().setInputs(m, key, { [m.raw(key).inputs.find((i) => i.kind === 'int').id]: 34 });
      while (!m.label(key).includes('34') || m.entries[0].loading) await new Promise((r) => setTimeout(r, 5));
      return performance.now() - at;
    });
    await zoomTo(page, 300);
    const frames = await on(page, async (c) => {
      const s = c.lwc.timeScale();
      const { from, to } = s.getVisibleLogicalRange();
      const spent = [];
      for (let i = 0; i < 60; i++) {
        const at = performance.now();
        s.setVisibleLogicalRange({ from: from - i * 5, to: to - i * 5 });
        await new Promise((r) => requestAnimationFrame(r));
        spent.push(performance.now() - at);
      }
      return spent.sort((a, b) => a - b);
    });
    console.log(`    another length after ${Math.round(change)} ms; a step of the view takes ${frames[30].toFixed(1)} ms, the slowest but two ${frames[57].toFixed(1)}`);
    await t.shot(page, 'ten');
    const c = await colours(page);
    t.ok(c[0] !== c[1] && c[1] !== c[2] && c[0] !== c[2], `averages and VWAP: ${c.slice(0, 3)}`);
    t.ok(change < 3000 && frames[30] < 100, 'too slow');
    await run(page, 'indicator.removeAll');
  });

  await t.step('on a phone, in Chinese and light', async () => {
    const p = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await start(p, 'US:AAPL', '1D');
    await run(p, 'indicator.add');
    await p.waitForSelector('.ind-row');
    await p.fill('.ind-dialog .search-input', '标准差');
    await until(p, () => document.querySelector('.ind-row')?.dataset.id === 'lib:stdev');
    await t.shot(p, 'phone-search');
    await p.locator('.ind-row[data-id="lib:gmma"]').count();
    await p.fill('.ind-dialog .search-input', '顾比');
    await p.locator('.ind-row[data-id="lib:gmma"] .ind-row-text').tap();
    await settled(p, 1);
    await ready(p);
    await run(p, 'chart.latest');
    await drawn(p);
    await t.shot(p, 'phone-gmma');
    await on(p, (_c, m) => window.__chartwick.commands.run('indicator.settings', { ids: [m.list()[0].key] }));
    await p.waitForSelector('.settings-dialog');
    await t.shot(p, 'phone-settings');
  });
}

import { chartChecks } from '../checks.mjs';
import { PHONE, ready } from '../lib.mjs';
import { clickEvery, closeMenus, spot } from '../menus.mjs';

// Wednesday, 17:10 in New York: regular trading is over, late trading goes on.
const NOW = Date.UTC(2026, 11, 16, 22, 10);
export const serverArgs = ['-tick', '0', '-now', String(NOW / 1000)];

const run = (page, id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
const set = (page, patch) => page.evaluate((p) => window.__chartwick.chart().settings.update(p), patch);
/** Titles and prices of the lines the labels plugin drew. */
const lines = (page) =>
  page.evaluate(() => window.__chartwick.chart().mainSeries().priceLines().map((l) => l.options()).map((o) => ({ title: o.title, price: o.price, line: o.lineVisible, label: o.axisLabelVisible })));
const line = async (page, title) => (await lines(page)).find((l) => l.title === title);

async function start(page, symbol, tf) {
  await page.clock.setFixedTime(new Date(NOW));
  await page.evaluate(([s, x]) => { window.__chartwick.workspace.setSymbol(s); window.__chartwick.workspace.setInterval(x); }, [symbol, tf]);
  await page.waitForTimeout(400);
  await ready(page);
  await page.waitForFunction(() => window.__chartwick.chart().info);
}

export default async function (t) {
  const page = await t.open();
  await start(page, 'US:TEST', '1h');

  await t.step('previous close, high, low and average', async () => {
    await set(page, { scales: { prevCloseLabel: true, prevCloseLine: true, highLowLabel: true, highLowLine: true, averageLabel: true } });
    await page.waitForFunction(() => window.__chartwick.chart().mainSeries().priceLines().length >= 4);
    const want = await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const { from, to } = c.visibleBars();
      const seen = c.data.bars.slice(from, to + 1);
      const day = (b) => new Date(b.srcFrom * 1000).toISOString().slice(0, 10);
      const today = day(c.data.last);
      return { high: Math.max(...seen.map((b) => b.high)), low: Math.min(...seen.map((b) => b.low)), prev: c.data.bars.filter((b) => day(b) < today).at(-1).close };
    });
    t.equal((await line(page, 'High')).price, want.high, 'high on screen');
    t.equal((await line(page, 'Low')).price, want.low, 'low on screen');
    t.equal((await line(page, 'Prev')).price, want.prev, 'close of the day before');
    t.equal((await line(page, 'Avg')).line, false, 'the average has a label only');
    await run(page, 'chart.pageLeft');
    await page.waitForFunction((h) => window.__chartwick.chart().mainSeries().priceLines().find((l) => l.options().title === 'High').options().price !== h, want.high);
    await run(page, 'chart.reset');
    await page.waitForFunction((h) => window.__chartwick.chart().mainSeries().priceLines().find((l) => l.options().title === 'High').options().price === h, want.high);
  });

  await t.step('price after hours beside a regular chart', async () => {
    await page.waitForFunction(() => window.__chartwick.chart().mainSeries().priceLines().some((l) => l.options().title === 'Post'));
    await t.shot(page, 'labels');
    await run(page, 'chart.session', { session: 'eth' });
    await page.waitForFunction(() => !window.__chartwick.chart().mainSeries().priceLines().some((l) => l.options().title === 'Post'));
    await ready(page);
  });

  await t.step('countdown and shading of extended hours', async () => {
    const left = () => page.evaluate(() => {
      const c = window.__chartwick.chart();
      return [c.data.last.srcTo, c.session];
    });
    t.equal(await left(), [NOW / 1000 - 600, 'eth'], 'the newest bar opened at 17:00');
    await page.waitForTimeout(1200);
    await t.shot(page, 'extended-dark');
    await run(page, 'chart.session', { session: 'rth' });
    await page.waitForTimeout(300);
    await ready(page);
  });

  await t.step('the + button', async () => {
    const p = await spot(page, 'chart.empty');
    await page.mouse.move(p.x, p.y);
    await page.waitForSelector('.plus-btn:not([hidden])');
    const seen = { clicked: [], disabled: [], failures: [] };
    const open = async () => {
      await page.mouse.move(p.x, p.y + 3);
      await page.mouse.move(p.x, p.y);
      await page.locator('.plus-btn').click();
      await page.waitForSelector('.menu-pop');
    };
    await open();
    await t.shot(page, 'plus-menu');
    await closeMenus(page);
    await clickEvery(t, page, 'chart.plus', open, { ...chartChecks, 'alert.create': { after: async (pg) => { await pg.waitForSelector('.dialog'); await pg.keyboard.press('Escape'); await pg.waitForSelector('.dialog', { state: 'detached' }); } } }, seen);
    t.equal(seen.failures, [], 'entries of the + menu');
  });

  await t.step('market state, change of the day, folding', async () => {
    t.equal(await page.locator('.legend-layer .market-dot').getAttribute('data-phase'), 'post', 'phase');
    await set(page, { status: { dayChange: true } });
    await page.waitForFunction(() => document.querySelector('.legend-main').textContent.includes('Day'));
    for (const [id, name] of [['lib:ema', 'EMA'], ['lib:sma', 'SMA']]) await run(page, 'indicator.add', { id, name });
    await page.waitForSelector('.legend-summary:not([hidden])');
    await page.click('.legend-summary');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.legend-row[data-row]')).every((r) => r.hidden));
    await t.shot(page, 'folded');
    await page.click('.legend-summary');
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.legend-row[data-row]')).every((r) => !r.hidden));
  });

  await t.step('light', async () => {
    const light = await t.open({ theme: 'light' });
    await start(light, 'US:TEST', '15m');
    await run(light, 'chart.session', { session: 'eth' });
    await light.waitForTimeout(500);
    await ready(light);
    await light.waitForTimeout(1200);
    await t.shot(light, 'extended-light');
  });

  await t.step('phone', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true });
    await start(phone, 'US:TEST', '1h');
    await set(phone, { scales: { prevCloseLabel: true, highLowLabel: true } });
    await phone.waitForTimeout(500);
    await t.shot(phone, 'phone');
  });
}

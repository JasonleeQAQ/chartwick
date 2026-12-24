import { closeDialog, colours, near, openSettings, over, run, setField, start, view, zoomTo } from '../chart.mjs';
import { ready } from '../lib.mjs';

export const serverArgs = ['-tick', '0'];

/** Every interval of the menu with the one its bars are put together from here. */
const MADE_OF = { '1m': '1m', '2m': '1m', '3m': '1m', '5m': '1m', '10m': '1m', '15m': '1m', '30m': '1m', '45m': '1m', '1h': '5m', '2h': '5m', '3h': '5m', '4h': '5m', '1D': '1D', '1W': '1D', '1M': '1D', '3M': '1D', '6M': '1D', '12M': '1D' };

const shows = (page, tf) => page.waitForFunction((x) => window.__chartwick.chart().tf === x, tf);
const shot = (page) => page.evaluate(() => window.__chartwick.chart().data.allSourceBars().map(({ time, open, high, low, close, volume }) => ({ time, open, high, low, close, volume })));
/** The day in New York. */
const dayOf = (sec) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(sec * 1000);
const minuteOf = (sec) => {
  const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit' }).format(sec * 1000).split(':');
  return Number(h) * 60 + Number(m);
};

/** Choosing, typing and keeping intervals; the lines between days. */
export default async function (t) {
  const page = await t.open();
  await start(page, 'US:TEST', '1D');
  const bars = async (tf, limit) => {
    const r = await page.evaluate(async ([x, n]) => (await fetch(`/api/bars?symbol=US:TEST&tf=${x}&limit=${n}`)).json(), [tf, limit]);
    return r.t.map((time, i) => ({ time, open: r.o[i], high: r.h[i], low: r.l[i], close: r.c[i], volume: r.v[i] }));
  };
  const pick = async (tf) => {
    await page.click('[data-open="intervals"]');
    await page.locator('.menu-pop [data-item="chart.interval"]').filter({ has: page.locator(`.menu-label:text-is("${tf}")`) }).click();
    await shows(page, tf);
    await ready(page);
  };

  await t.step('every interval of the menu, its bars put together once more here', async () => {
    const small = { '1m': await bars('1m', 4000), '5m': await bars('5m', 4000), '1D': await bars('1D', 4000) };
    for (const [tf, of] of Object.entries(MADE_OF)) {
      await pick(tf);
      const got = await shot(page);
      const src = small[of];
      const list = got.filter((b) => b.time >= src[0].time).slice(1);
      t.ok(list.length > 1, `${tf}: ${list.length} bars to compare`);
      list.forEach((b, i) => {
        const end = list[i + 1]?.time ?? Infinity;
        const part = src.filter((s) => s.time >= b.time && s.time < end);
        const want = { open: part[0].open, high: Math.max(...part.map((p) => p.high)), low: Math.min(...part.map((p) => p.low)), close: part.at(-1).close, volume: part.reduce((s, p) => s + p.volume, 0) };
        for (const [k, v] of Object.entries(want)) t.ok(Math.abs(b[k] - v) <= Math.abs(v) * 1e-6 + 1e-6, `${tf}: ${k} of ${new Date(b.time * 1000).toISOString()} is ${b[k]}, not ${v}`);
        // Days begin anew: no bar holds a part of two of them.
        const length = /m$/.test(tf) ? parseInt(tf, 10) : /h$/.test(tf) ? parseInt(tf, 10) * 60 : 0;
        if (length) t.equal([(minuteOf(b.time) - 570) % length, dayOf(b.time) === dayOf(part.at(-1).time)], [0, true], `${tf}: start ${new Date(b.time * 1000).toISOString()}`);
      });
      t.equal(await page.locator('.intervals .tf-btn.active').textContent(), tf, 'the interval in the top bar');
    }
  });

  await t.step('seconds of a coin from the menu and typed; a stock has none', async () => {
    await start(page, 'BTCUSDT', '1m');
    await pick('5s');
    const five = await shot(page);
    t.ok(five.length > 100 && five.slice(1).every((b, i) => b.time - five[i].time === 5), 'not five seconds apart');
    // Twelve of them end where the minute ends.
    const minutes = await page.evaluate(async () => { const r = await (await fetch('/api/bars?symbol=BTCUSDT&tf=1m&limit=6')).json(); return r.t.map((x, i) => [x, r.o[i], r.c[i]]); });
    for (const [at, open, close] of minutes.slice(1, -1)) {
      const own = five.filter((b) => b.time >= at && b.time < at + 60);
      t.equal([own.length, own[0]?.open, own.at(-1)?.close], [12, open, close], `the minute of ${new Date(at * 1000).toISOString()}`);
    }
    await t.shot(page, 'seconds');
    await page.keyboard.type('20s', { delay: 30 });
    await page.waitForFunction(() => document.querySelector('.interval-hint')?.textContent === '20s');
    await page.keyboard.press('Enter');
    await shows(page, '20s');
    await ready(page);
    t.equal([...new Set((await shot(page)).slice(1).map((b, i, l) => (i ? b.time - l[i - 1].time : 20)))], [20], 'typed: twenty seconds apart');
    // A share has none: its shortest interval stands in for them, until a coin comes that has them.
    const chart = () => page.evaluate(() => { const c = window.__chartwick.chart(); return [c.symbol, c.tf, c.data.length > 100]; });
    const asked = [];
    page.on('request', (r) => /tf=\d+s/.test(r.url()) && asked.push(r.url()));
    const show = async (symbol, tf) => {
      await page.evaluate((s) => window.__chartwick.workspace.setSymbol(s), symbol);
      await page.waitForFunction(([s, x]) => { const c = window.__chartwick.chart(); return c.symbol === s && c.tf === x && c.info?.symbol === s && !c.loading; }, [symbol, tf]);
      await ready(page);
    };
    await show('US:TEST', '1m');
    await page.waitForSelector('.toast:has-text("TEST has no bars of 20 seconds: now showing 1 minute")');
    t.equal(await chart(), ['US:TEST', '1m', true], 'the share');
    t.equal(await page.locator('.chart-error-card:visible').count(), 0, 'no error');
    await t.shot(page, 'seconds-share');
    await page.locator('.toast .icon-btn, .toast button').first().click();
    await show('US:NVDA', '1m');
    t.equal(await page.locator('.toast').count(), 0, 'said once, not with every share');
    t.equal(asked.filter((u) => /US(:|%3A)/.test(u)), [], 'nobody asks for seconds of a share');
    await page.waitForTimeout(1300);
    await page.reload();
    await ready(page);
    await show('BTCUSDT', '20s');
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => window.__chartwick.chart().symbol === 'US:NVDA' && window.__chartwick.chart().tf === '1m');
    // An interval he chose himself on the share stays.
    await start(page, 'US:NVDA', '5m');
    await show('BTCUSDT', '5m');
    await start(page, 'US:TEST', '1D');
    await page.evaluate(() => window.__chartwick.workspace.setInterval('5s'));
    await page.waitForFunction(() => window.__chartwick.chart().tf === '1m');
    await start(page, 'US:TEST', '1m');
    await page.click('[data-open="intervals"]');
    await page.waitForSelector('.menu-pop [data-item="chart.interval"]');
    const seconds = await page.locator('.menu-pop [data-item="chart.interval"]').evaluateAll((l) => l.filter((e) => /^\d+s$/.test(e.querySelector('.menu-label').textContent) && !e.disabled && e.getAttribute('aria-disabled') !== 'true').length);
    t.equal(seconds, 0, 'intervals of seconds offered for a stock');
    await page.keyboard.press('Escape');
    await start(page, 'US:TEST', '1D');
  });

  await t.step('typed on the chart: digits, letters, a comma, what is no interval', async () => {
    const type = async (text, tf) => {
      await page.keyboard.type(text, { delay: 30 });
      await page.waitForSelector('.interval-box');
      await page.waitForFunction((x) => document.querySelector('.interval-box input')?.value === x, text.replace(/^,/, ''));
      if (tf) {
        await page.waitForFunction((x) => document.querySelector('.interval-hint').textContent === x, tf);
        await page.keyboard.press('Enter');
        await shows(page, tf);
        await ready(page);
      }
    };
    for (const [text, tf] of [['45', '45m'], ['2h', '2h'], ['150', '150m'], ['3d', '3D'], ['2W', '2W'], ['1M', '1M'], ['7m', '7m'], [',90', '90m']]) await type(text, tf);
    await type('999h');
    await page.waitForSelector('.interval-box input.bad');
    await t.shot(page, 'typed-wrong');
    await page.keyboard.press('Enter');
    t.equal(await page.locator('.interval-box').count(), 1, 'the box stays open');
    await page.keyboard.press('Escape');
    t.equal((await view(page)).tf, '90m', 'interval after Escape');
    // Range bars are counted in ticks.
    await type('50R');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__chartwick.chart().type === 'range');
    // The last one of a day may end short, for each day begins a new bar.
    const heights = await page.evaluate(() => {
      const { bars } = window.__chartwick.chart().data;
      const day = (s) => Math.floor(s / 86400);
      return bars.slice(0, -1).map((b, i) => [Math.round((b.high - b.low) * 100), day(b.srcTo) !== day(bars[i + 1].srcTo)]);
    });
    const full = heights.filter(([x]) => x === 50).length;
    t.ok(full > 20 && heights.every(([x, last]) => x === 50 || (x < 50 && last)), `${full} of ${heights.length} full; wrong: ${heights.filter(([x, last]) => x > 50 || (x < 50 && !last)).slice(0, 5).join(' | ')}`);
    await run(page, 'edit.undo');
    await page.waitForFunction(() => window.__chartwick.chart().type === 'candles');
  });

  await t.step('favourites: a star puts it into the top bar, also one of my own', async () => {
    const star = async (tf) => {
      await page.click('[data-open="intervals"]');
      await page.locator('.menu-pop .menu-row').filter({ has: page.locator(`.menu-label:text-is("${tf}")`) }).locator('.icon-btn').click();
    };
    await pick('1D');
    const row = () => page.locator('.intervals .tf-btn').allTextContents();
    t.equal(await row(), ['1m', '5m', '15m', '1h', '4h', '1D', '1W'], 'at first');
    await star('45m');
    await star('4h');
    await star('6M');
    t.equal(await row(), ['1m', '5m', '15m', '45m', '1h', '1D', '1W', '6M'], 'after three stars');
    // The box that the menu opens takes any number; what it made is listed while it is shown.
    await page.click('[data-open="intervals"]');
    await page.locator('.menu-pop .menu-item').first().click();
    await page.fill('.interval-box input', '90');
    await page.keyboard.press('Enter');
    await shows(page, '90m');
    await star('90m');
    await page.click('.intervals [data-tf="1W"]');
    await shows(page, '1W');
    t.equal(await row(), ['1m', '5m', '15m', '45m', '1h', '90m', '1D', '1W', '6M'], 'with one of my own');
    await page.click('[data-open="intervals"]');
    await t.shot(page, 'intervals-menu');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(1200);
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('.intervals .tf-btn').length === 9);
    await ready(page);
    await page.click('.intervals [data-tf="90m"]');
    await shows(page, '90m');
    await ready(page);
  });

  await t.step('lines between trading days: where, colour and style', async () => {
    await pick('30m');
    await zoomTo(page, 60);
    const first = await page.evaluate(() => window.__chartwick.chart().data.length - 60);
    const all = await shot(page);
    const starts = all.flatMap((b, i) => (i > first && dayOf(b.time) !== dayOf(all[i - 1].time) ? [i] : []));
    t.ok(starts.length >= 3, `${starts.length} days on screen`);
    const { spacing } = await view(page);
    /** Share of the height of the line before a bar that has the colour. */
    const share = async (bar, colour) => {
      const got = await colours(page, Array.from({ length: 120 }, (_, k) => ({ bar, dx: -spacing / 2, y: 60 + k * 3 })));
      return got.filter((c) => near(c, over(colour), 40)).length / got.length;
    };
    await openSettings(page, 'events');
    await setField(page, 'events.sessionBreaks', true);
    await setField(page, 'events.sessionBreaks', '#ff00ff', 1);
    await setField(page, 'events.sessionBreaks', 0, 2);
    await closeDialog(page);
    for (const i of starts) t.ok((await share(i, '#ff00ff')) > 0.8, `no line before bar ${i}`);
    t.ok((await share(starts[0] + 3, '#ff00ff')) < 0.05, 'a line within a day');
    await t.shot(page, 'session-breaks');
    await openSettings(page, 'events');
    await setField(page, 'events.sessionBreaks', 1, 2);
    await closeDialog(page);
    const dashed = await share(starts[0], '#ff00ff');
    t.ok(dashed > 0.3 && dashed < 0.8, `dashed: ${dashed}`);
    await openSettings(page, 'events');
    await setField(page, 'events.sessionBreaks', false);
    await closeDialog(page);
    t.ok((await share(starts[0], '#ff00ff')) < 0.05, 'the lines stay');
  });
}

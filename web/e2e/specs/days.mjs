import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../chart.mjs';
import { count } from '../count.mjs';
import { ready, ROOT, startServer, until } from '../lib.mjs';
import { openLine } from '../line.mjs';
import { click, pick, plot, still } from './drawing.mjs';

// Thursday, the last day of the year, ten minutes before the close in New York; Friday is a holiday.
const START = Date.UTC(2026, 11, 31, 20, 50);
export const serverArgs = ['-tick', '0', '-now', String(START / 1000)];
export const serverEnv = { GOMEMLIMIT: '512MiB', GOGC: '50' };

const LONG = { timeout: 45_000 };
const CHARTS = [['BITSTAMP:BTCUSD', '1m'], ['US:SPY', '5m'], ['BITSTAMP:ETHUSD', '1M'], ['US:TEST', '1D']];

/** The clock of the page is that of the markets, and goes on from there; timers go as ever, so a leap is what a sleep is. */
function clock(start) {
  const Real = Date;
  let [from, at] = [start, Real.now()];
  const now = () => from + Real.now() - at;
  window.__leap = (to) => ([from, at] = [to, Real.now()]);
  window.Date = class extends Real {
    constructor(...a) {
      if (a.length === 0) super(now());
      else super(...a);
    }
    static now() {
      return now();
    }
  };
}

/** `__frames(false)`: nothing is drawn any more, as in a tab that is not looked at, until `__frames(true)`. */
function frames() {
  const draw = window.requestAnimationFrame.bind(window);
  const cancel = window.cancelAnimationFrame.bind(window);
  let held = null;
  let id = 0;
  window.requestAnimationFrame = (f) => (held ? (held.set(--id, f), id) : draw(f));
  window.cancelAnimationFrame = (n) => (n < 0 ? held?.delete(n) : cancel(n));
  window.__frames = (on) => {
    if (!on) return void (held ??= new Map());
    const l = held;
    held = null;
    draw((now) => l?.forEach((f) => f(now)));
  };
}

/**
 * A page that stays open for days: the hours of the exchange, midnight, a new month, a night's sleep, a lost connection,
 * another server. The measure is a page that is opened then: what it shows, the old one has to show too.
 */
export default async function days(t) {
  t.expected.push(/net::ERR_/, /WebSocket connection to/, /status of (401|404|500|502)/, /Failed to fetch dynamically/);
  let server = t.server;
  let at = START;
  let since = Date.now();
  const dist = mkdtempSync(join(tmpdir(), 'chartwick-dist-'));
  const line = await openLine(server.url);
  const direct = await openLine(server.url);
  t.server = { ...server, url: line.url };
  const page = await t.open();
  await page.addInitScript(count);
  await page.addInitScript(clock, START);
  await page.addInitScript(frames);
  const asked = [];
  const open = new Set();
  page.on('request', (r) => (open.add(r), asked.push({ at: Date.now(), path: new URL(r.url()).pathname })));
  for (const end of ['requestfinished', 'requestfailed']) page.on(end, (r) => open.delete(r));
  /** Nothing is on its way for a moment: an answer from before a leap would count as one from after it, or draw the page anew by chance. */
  const idle = async () => {
    for (let calm = 0, i = 0; calm < 5; i++) {
      if (i > 300) throw new Error(`no answer yet: ${[...open].map((r) => r.url()).join(', ')}`);
      calm = open.size === 0 ? calm + 1 : 0;
      await page.waitForTimeout(100);
    }
  };

  /** The clock of the markets goes on, and with it that of the page, up to a moment in which all that is on its way arrives. */
  const go = async (to) => {
    await fetch(`${server.url}/__fixture/clock`, { method: 'POST', body: JSON.stringify({ advance: (to - at) / 1000 }) });
    at = to;
    since = Date.now();
    await page.evaluate((x) => void window.__leap(x), at);
  };
  /** The watchlist, and the details of the symbol under it */
  const beside = async (p) => {
    if (!(await p.locator('.dock-right .wl-row').count())) await run(p, 'panel.watchlist');
    await p.locator('.dock-right .wl-row').first().waitFor();
    if (!(await p.locator('.dock-right .dt-block').count())) await run(p, 'panel.below', { ids: ['details'] });
    await p.locator('.dock-right .dt-block[data-block="price"]').waitFor();
  };
  /** What there is to read on the page, without what is of the moment. */
  const read = (p) =>
    p.evaluate(() => {
      const w = window.__chartwick.workspace;
      const lines = (sel) => [...document.querySelectorAll(sel)].flatMap((e) => e.innerText.split('\n')).map((s) => s.trim()).filter(Boolean);
      return {
        bars: w.all().map((c) => {
          const b = c.data.allSourceBars().slice(-300);
          return [c.symbol, c.tf, b[0]?.time, b.at(-1)?.time, b.reduce((s, x) => s + x.close + x.volume, 0)].join();
        }),
        holes: w.all().filter((c) => c.tf === '1m').map((c) => c.data.allSourceBars().filter((b, i, l) => i > 0 && b.time - l[i - 1].time !== 60).length),
        values: w.all().map((c) => { const m = c.plugin('indicators'); return m.list().map((i) => `${i.id} ${m.values(i.key, null).map((v) => v.text)}`); }),
        legend: lines('.legend-layer'),
        // A picture is asked for once its row was in view, and which of them the details have covered since is a matter of moments: no letters.
        // The rest of the details is as old as the server says it may be: figures of an hour ago, news of ten minutes ago.
        side: lines('.dock-right .wl-row, .dock-right .dt-block[data-block="price"]').filter((s) => !/^[A-Z]$/.test(s)).map((s) => s.replace(/( in) \d.*/, '$1 …')),
        status: lines('.statusbar').map((s) => s.replace(/\d\d:\d\d:\d\d/, 'CLOCK')),
        // The calendar says when it was read, and reads again by a timer of some minutes, which does not leap here.
        page: lines('.mk-page').map((s) => s.replace(/(· Wallstreetcn ·) .*/, '$1 …')),
      };
    });
  /** The page comes to show what one that is opened now does. */
  const right = async (what, limit = LONG.timeout) => {
    t.server = { ...server, url: direct.url };
    const fresh = await t.open();
    await fresh.addInitScript(clock, at + Date.now() - since);
    await fresh.reload();
    await ready(fresh);
    await beside(fresh);
    const tab = await page.evaluate(() => (document.querySelector('.mk-page') ? window.__tab : null));
    if (tab) await run(fresh, 'markets.view', { tab });
    const start = Date.now();
    let diff;
    for (;;) {
      const [a, b] = [await read(page), await read(fresh)];
      diff = Object.keys(b).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])).map((k) => {
        const only = (x, y) => x[k].flat().filter((s) => !y[k].flat().includes(s)).slice(0, 12);
        return `${k}: the old page has ${JSON.stringify(only(a, b))}, the new one ${JSON.stringify(only(b, a))}`;
      });
      if (diff.length === 0 || Date.now() - start > limit) break;
      await page.waitForTimeout(250);
    }
    if (diff.length > 0) {
      await t.shot(page, 'old');
      await t.shot(fresh, 'new');
    } else console.log(`    ${what}: right after ${Date.now() - start} ms`);
    await fresh.context().close();
    t.ok(diff.length === 0, `${what}\n      ${diff.join('\n      ')}`);
  };
  /** The most requests in any second since `from`, and of one kind in all. */
  const most = (from) => {
    const l = asked.filter((x) => x.at >= from);
    const kinds = Map.groupBy(l, (x) => x.path);
    return { all: l.length, second: Math.max(0, ...l.map((x) => l.filter((y) => y.at >= x.at && y.at < x.at + 1000).length)), kind: Math.max(0, ...[...kinds.values()].map((x) => x.length)), of: [...kinds].map(([k, x]) => `${k} ${x.length}`).join(', ') };
  };
  const quiet = (from, what) => {
    const m = most(from);
    console.log(`    ${what}: ${m.all} requests, ${m.second} in a second (${m.of})`);
    t.ok(m.second < 100 && m.kind < 40, `asked too often, ${what}: ${m.of}`);
  };
  const live = () => page.locator('.connection.connected').waitFor(LONG);

  try {
    await page.reload();
    await ready(page);
    await run(page, 'layout.grid', { id: '4' });
    await page.waitForFunction(() => window.__chartwick.workspace.all().length === 4);
    for (const [i, [symbol, tf]] of CHARTS.entries()) {
      await page.evaluate(([k, s, f]) => { const w = window.__chartwick.workspace; w.setActive(k); w.setSymbol(s); w.setInterval(f); }, [i, symbol, tf]);
      await ready(page);
      // Whose values do not depend on how many bars are there
      if (i < 2) for (const id of ['lib:sma', 'lib:bollinger']) await run(page, 'indicator.add', { id, name: id });
    }
    await page.evaluate(() => window.__chartwick.workspace.setActive(1));
    await beside(page);
    await page.waitForFunction(() => window.__chartwick.workspace.all().slice(0, 2).every((c) => { const m = c.plugin('indicators'); return m.list().length === 2 && m.list().every((i) => m.result(i.key)); }));
    await page.evaluate(() => window.__chartwick.workspace.store());
    await right('at the start');

    await t.step('the exchange closes', async () => {
      await go(Date.UTC(2026, 11, 31, 21, 5));
      await right('after the close');
    });
    await t.step('midnight in New York, a new month and a new year, and a holiday', async () => {
      const from = Date.now();
      await go(Date.UTC(2027, 0, 1, 0, 0, 30));
      await right('a new day, month and year for the coins');
      await go(Date.UTC(2027, 0, 1, 5, 1));
      await right('a new day in New York');
      quiet(from, 'over midnight');
    });
    await t.step('a session begins', async () => {
      await go(Date.UTC(2027, 0, 4, 14, 20));
      await right('before the open');
      await go(Date.UTC(2027, 0, 4, 14, 31));
      await right('after the open');
    });
    await t.step('a laptop that slept eight hours', async () => {
      line.set('hole');
      await go(at + 8 * 3_600_000 + 25 * 60_000);
      line.set('open');
      const from = Date.now();
      await live();
      await right('after the sleep');
      quiet(from, 'after the sleep');
    });
    await t.step('an hour without a connection', async () => {
      line.set('cut');
      await page.locator('.connection.connected').waitFor({ state: 'detached', ...LONG });
      const from = Date.now();
      for (let i = 0; i < 6; i++) {
        await go(at + 600_000);
        await page.waitForTimeout(1500);
      }
      await t.shot(page, 'cut');
      quiet(from, 'while it is gone');
      const back = Date.now();
      line.set('open');
      await live();
      await right('back again');
      quiet(back, 'after it');
    });
    /** The place in time that is stored with the first chart; none is at the newest bar. */
    const stored = () => page.evaluate(async () => (await (await fetch(`/api/docs/layout/${window.__chartwick.workspace.id}`)).json()).data.charts[0].range ?? null);
    await t.step('hours in a tab that is not looked at', async () => {
      const chart = (fn, arg) => page.evaluate(`(${fn})(window.__chartwick.workspace.all()[0], ${JSON.stringify(arg)})`);
      const scroll = (c) => { const n = c.data.length; c.lwc.timeScale().setVisibleLogicalRange({ from: n - 330, to: n - 250 }); };
      const place = () => chart((c) => { const r = c.lwc.timeScale().getVisibleLogicalRange(); return { latest: c.atLatest, right: Math.round(r.to - c.data.length), bars: Math.round(r.to - r.from) }; });
      const later = async (hours) => {
        await go(at + hours * 3_600_000);
        await page.waitForFunction((to) => window.__chartwick.workspace.all()[0].data.allSourceBars().at(-1).time >= to - 60, at / 1000, { polling: 100, ...LONG });
      };
      // Brought to the newest bar as the last thing before nothing is drawn
      await chart(scroll);
      await still(page);
      await page.evaluate(() => { window.__frames(false); void window.__chartwick.workspace.all()[0].resetView(); });
      await later(2);
      await page.evaluate(() => window.__frames(true));
      await still(page);
      const home = await place();
      t.ok(home.latest && home.right >= 0, `not at the newest bar: ${JSON.stringify(home)}`);
      await page.waitForTimeout(1500);
      t.equal(await stored(), null, 'stored at the newest bar');
      // Brought to older ones it stays there.
      const from = await page.evaluate((f) => { window.__frames(false); const c = window.__chartwick.workspace.all()[0]; eval(f)(c); return c.data.allSourceBars().at(-250).time; }, `(${scroll})`);
      await later(2);
      await page.evaluate(() => window.__frames(true));
      await still(page);
      const seen = await chart((c) => c.visibleTimeRange());
      t.ok(Math.abs(seen.to - from) <= 60, `it was brought to ${from} and stands at ${seen.to}`);
      await page.waitForTimeout(1500);
      t.ok(Math.abs((await stored())?.to - from) <= 60, 'and that is stored');
      // Older bars that come before it is drawn
      await page.evaluate(() => { window.__frames(false); const c = window.__chartwick.workspace.all()[0]; void c.resetView(); window.__reached = c.reach(c.data.bars[0].time - 1500 * 60); return window.__reached.then(() => undefined); });
      await page.evaluate(() => window.__frames(true));
      await still(page);
      t.equal(await place(), home, 'at the newest bar as before');
      // What was done without a frame between must not end the storing.
      await chart((c) => { c.quietly(() => undefined); c.quietly(() => undefined); });
      await still(page);
      await chart(scroll);
      await page.waitForTimeout(1500);
      t.ok((await stored()) !== null, 'where it is scrolled to is stored');
      await chart((c) => c.resetView());
      await page.waitForTimeout(1500);
      t.equal(await stored(), null, 'stored at the newest bar again');
      await right('after the hours');
    });
    await t.step('half a day without a connection, while a line is drawn in older bars', async () => {
      t.equal(await stored(), null, 'stored at the newest bar');
      line.set('cut');
      await page.locator('.connection.connected').waitFor({ state: 'detached', ...LONG });
      await page.evaluate(() => {
        const w = window.__chartwick.workspace;
        w.setActive(0);
        const n = w.all()[0].data.length;
        w.all()[0].lwc.timeScale().setVisibleLogicalRange({ from: n - 330, to: n - 250 });
      });
      await still(page);
      const r = await plot(page);
      await pick(page, 'trendline');
      await click(page, r, 0.7, 0.65);
      const look = () =>
        page.evaluate(() => {
          const c = window.__chartwick.workspace.all()[0];
          const { from, to } = c.visibleTimeRange();
          return { from, to, points: c.plugin('drawings').interact.creator.points.map((p) => p.t) };
        });
      const before = await look();
      t.equal(before.points.length, 1, 'one point is set');
      t.ok(await page.evaluate((x) => window.__chartwick.chart().held().includes(x), before.points[0]), 'the chart is told not to let its bar go');
      // Where it is looked at now cannot be stored: that is sent again later, and must not stay when one has gone back.
      await page.waitForTimeout(1500);
      await go(at + 12 * 3_600_000);
      line.set('open');
      await live();
      await until(page, (to) => window.__chartwick.workspace.all()[0].data.allSourceBars().at(-1).time >= to - 60, at / 1000);
      await still(page);
      t.equal(await look(), before, 'the view and the line in the making');
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await page.mouse.move(2, 2);
      await page.evaluate(() => window.__chartwick.workspace.all()[0].resetView());
      await right('with all that was missed');
      await page.waitForTimeout(1500);
      t.equal(await stored(), null, 'stored at the newest bar again');
    });
    await t.step('a chart that lets its old bars go', async () => {
      const r = await plot(page);
      await pick(page, 'trendline');
      await click(page, r, 0.6, 0.65);
      await click(page, r, 0.9, 0.7);
      await page.mouse.move(2, 2);
      const look = () =>
        page.evaluate(() => {
          const c = window.__chartwick.chart();
          const m = c.plugin('indicators');
          const [d] = c.plugin('drawings').list();
          return {
            view: c.visibleTimeRange(),
            values: m.list().map((i) => m.values(i.key, null).map((v) => v.text)),
            line: d.points.map((p) => [p.t, p.p, Math.round(c.time.timeToX(p.t))]),
            tail: c.data.allSourceBars().slice(-2000).map((b) => b.time),
          };
        });
      /** After what `fn` does to the bars the indicators run once more. */
      const again = async (fn, arg) => {
        await page.evaluate(() => { const m = window.__chartwick.chart().plugin('indicators'); window.__was = m.list().map((i) => m.result(i.key)); });
        await page.evaluate(fn, arg);
        await page.waitForFunction(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().every((i, k) => { const r = m.result(i.key); return r && r !== window.__was[k]; }); }, undefined, LONG);
        await still(page);
      };
      await again(() => window.__chartwick.chart().reach(window.__chartwick.chart().data.bars[0].time - 7000 * 60));
      const before = await look();
      const n = await page.evaluate(() => window.__chartwick.chart().data.length);
      t.ok(n > 7000, `only ${n} bars`);
      await again(() => window.__chartwick.chart().data.trim(5000));
      t.equal(await look(), before, 'nothing of what is seen has changed');
      t.equal(await page.evaluate(() => window.__chartwick.chart().data.length), n - 5000, 'they are gone');
      await page.evaluate((x) => window.__chartwick.chart().reach(x), before.tail[0] - 6000 * 60);
      t.equal(await page.evaluate(() => window.__chartwick.chart().data.allSourceBars().filter((b, i, l) => i > 0 && b.time - l[i - 1].time !== 60).length), 0, 'they come again without a hole');
      t.ok((await page.evaluate(() => window.__chartwick.chart().data.length)) > 7000, 'they come again');
      await run(page, 'drawing.removeAll');
    });
    // That a market page asks again by itself is in markets-more: how full its table is changes all the time.
    for (const [tab, name] of [['world', 'the page of the world'], ['calendar', 'the calendar']]) {
      await t.step(`${name} over midnight`, async () => {
        await run(page, 'markets.view', { tab });
        await page.evaluate((x) => (window.__tab = x), tab);
        await page.locator('.mk-page').waitFor();
        await idle();
        const from = Date.now();
        await go(at + 24 * 3_600_000);
        await page.waitForTimeout(1000);
        // The calendar asks every ten minutes, and at once when somebody looks again; its timer does not leap here.
        if (tab === 'calendar') await page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')));
        // The table looks once a minute for what is old.
        await right(name, 75_000);
        quiet(from, name);
        await run(page, 'markets.close');
      });
    }
    await t.step('another server, with a newer page', async () => {
      cpSync(process.env.CHARTWICK_DIST ?? join(ROOT, 'web/dist'), dist, { recursive: true });
      const from = Date.now();
      await server.stop(true);
      const assets = join(dist, 'assets');
      const index = readFileSync(join(dist, 'index.html'), 'utf8');
      const entry = /assets\/(index-[\w-]+\.js)/.exec(index)[1];
      writeFileSync(join(assets, 'index-Newer000.js'), readFileSync(join(assets, entry)));
      writeFileSync(join(dist, 'index.html'), index.replaceAll(entry, 'index-Newer000.js'));
      // The parts of the old page are gone.
      for (const f of readdirSync(assets)) if (f.startsWith(entry)) rmSync(join(assets, f));
      for (const f of ['index.html.br', 'index.html.gz']) rmSync(join(dist, f), { force: true });
      server = await startServer(['-tick', '0', '-now', String(at / 1000), '-web', dist], serverEnv, server.data);
      line.to = direct.to = server.url;
      await live();
      quiet(from, 'while the server started');
      await page.locator('.toast:has-text("new version")').waitFor(LONG);
      await t.shot(page, 'newer');
    });
  } finally {
    line.close();
    direct.close();
    await server.stop();
    rmSync(dist, { recursive: true, force: true });
  }
}

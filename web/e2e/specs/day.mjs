import { writeFileSync } from 'node:fs';
import { ready } from '../lib.mjs';

/** As the service runs: see cmd/chartwick/main.go. */
export const serverEnv = { GOMEMLIMIT: '512MiB', GOGC: '50' };

/** CHARTWICK_ROUNDS=30 for a day's worth; CHARTWICK_VERBOSE=1 prints every part, also those that keep nothing. */
const ROUNDS = Number(process.env.CHARTWICK_ROUNDS ?? 6);
const WARM = 3;
/** What a round may leave behind on average. A leak leaves the same with every round; caches and compiled code end. */
const MOST = { nodes: 3, listeners: 1, timers: 0.2, page: 0.2, observers: 0.4 };

/** Counts what the browser does not: timers that repeat, listeners of the window and the document, observers. */
const count = () => {
  const n = (window.__n = { timers: new Set(), page: new Map(), observers: new Set(), fetched: [], sent: 0, got: 0 });
  const { setInterval: set, clearInterval: clear } = window;
  window.setInterval = (fn, ms, ...a) => { const id = set(fn, ms, ...a); n.timers.add(id); return id; };
  window.clearInterval = (id) => { n.timers.delete(id); clear(id); };
  for (const [what, el] of [['window', window], ['document', document]]) {
    const { addEventListener: add, removeEventListener: remove } = el;
    const key = (type, opts) => `${what} ${type} ${Boolean(typeof opts === 'object' ? opts?.capture : opts)}`;
    const of = (k) => n.page.get(k) ?? n.page.set(k, new Set()).get(k);
    el.addEventListener = (type, fn, opts) => {
      add.call(el, type, fn, opts);
      if (typeof opts === 'object' && opts?.once) return;
      of(key(type, opts)).add(fn);
      opts?.signal?.addEventListener('abort', () => of(key(type, opts)).delete(fn));
    };
    el.removeEventListener = (type, fn, opts) => { remove.call(el, type, fn, opts); of(key(type, opts)).delete(fn); };
  }
  for (const name of ['ResizeObserver', 'MutationObserver', 'IntersectionObserver']) {
    const Real = window[name];
    window[name] = class extends Real {
      #me = new WeakRef(this); // the browser drops one whose elements are gone
      observe(...a) { n.observers.add(this.#me); super.observe(...a); }
      disconnect() { n.observers.delete(this.#me); super.disconnect(); }
    };
  }
  const real = window.fetch;
  window.fetch = (...a) => { n.fetched.push(String(a[0]?.url ?? a[0])); return real(...a); };
  const Socket = window.WebSocket;
  window.WebSocket = class extends Socket {
    constructor(...a) { super(...a); this.addEventListener('message', () => n.got++); }
    send(x) { n.sent++; super.send(x); }
  };
};

export default async function (t) {
  const page = await t.open();
  await page.addInitScript(count);
  await page.reload();
  await ready(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const now = async () => {
    // Pictures and answers under way hold on to what is gone.
    await page.waitForTimeout(250);
    for (let i = 0; i < 2; i++) await cdp.send('HeapProfiler.collectGarbage');
    const m = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]));
    const own = await page.evaluate(() => ({ timers: window.__n.timers.size, page: [...window.__n.page.values()].reduce((s, x) => s + x.size, 0), observers: [...window.__n.observers].filter((x) => x.deref()).length }));
    return { nodes: m.Nodes, listeners: m.JSEventListeners, heap: m.JSHeapUsedSize / 1000, ...own };
  };
  const run = (id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
  const gone = (sel) => page.waitForFunction((s) => !document.querySelector(s), sel);
  const settle = () => page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => setTimeout(ok, 30))));
  const grown = [];
  const keeps = async (name, round) => {
    if (process.env.CHARTWICK_ONLY && !name.includes(process.env.CHARTWICK_ONLY)) return;
    for (let i = 0; i < WARM; i++) await round(i);
    let was = await now();
    const lap = async () => {
      for (let i = 0; i < ROUNDS; i++) await round(i);
      const is = await now();
      const d = Object.fromEntries(Object.entries(is).map(([k, v]) => [k, (v - was[k]) / ROUNDS]));
      was = is;
      return d;
    };
    const over = (d) => Object.keys(MOST).filter((k) => d[k] > MOST[k]);
    let d = await lap();
    // What was used last may stay until something else is: that is there once, not with every round.
    let bad = over(d);
    if (bad.length > 0) {
      const then = await lap();
      bad = over(then).filter((k) => bad.includes(k));
      d = then;
    }
    if (bad.length > 0) grown.push(`${name}: ${bad.map((k) => `${d[k].toFixed(1)} ${k}`).join(', ')}`);
    if (bad.length > 0 || process.env.CHARTWICK_VERBOSE) console.log(`    ${name.padEnd(34)} a round: ${Object.entries(d).map(([k, v]) => `${v.toFixed(1)} ${k}${k === 'heap' ? ' kB' : ''}`).join(', ')}`);
  };

  const server = async (when) => {
    const m = await (await fetch(`${t.server.url}/__fixture/profile/memory`)).json();
    console.log(`    server ${when}: heap ${(m.heap / 1e6).toFixed(1)} MB, ${m.objects} objects, ${((m.sys - m.released) / 1e6).toFixed(0)} MB from the system, ${m.goroutines} goroutines`);
    // go tool pprof -top -inuse_space bin/chartwick-fixture <file>
    if (process.env.CHARTWICK_PROFILES) for (const name of ['heap', 'goroutine']) writeFileSync(`${process.env.CHARTWICK_PROFILES}/${name}-${when.replaceAll(' ', '-')}.pb.gz`, Buffer.from(await (await fetch(`${t.server.url}/__fixture/profile/${name}`)).arrayBuffer()));
    return m;
  };

  const before = await server('at the start');
  const start = await now();
  await t.step('panels', async () => {
    const list = await page.evaluate(() => ['right', 'bottom', 'float'].flatMap((a) => window.__chartwick.panels.list(a).map((p) => p.id)));
    for (const id of list) {
      await keeps(`panel ${id}`, async () => {
        const open = () => page.evaluate((p) => window.__chartwick.panels.isOpen(p), id);
        await run(`panel.${id}`);
        await settle();
        if (!(await open())) await run(`panel.${id}`);
        await settle();
        await page.waitForTimeout(80);
        await run(`panel.${id}`);
        await settle();
      });
    }
  });
  await t.step('pages of the markets', async () => {
    for (const tab of ['start', 'world', 'screener', 'heatmap', 'movers', 'pine', 'list', 'calendar', 'yields', 'options', 'graphs', 'portfolio', 'economy']) {
      await keeps(`markets ${tab}`, async (i) => {
        await run('markets.view', { tab });
        await page.locator('.mk-page').waitFor();
        await page.waitForTimeout(i === 0 ? 1200 : 250);
        await run('markets.close');
        await gone('.mk-page');
      });
    }
  });
  await t.step('dialogs and menus', async () => {
    for (const id of ['chart.settings', 'indicator.add', 'symbol.search', 'app.palette', 'alert.create', 'app.keys', 'notices.open', 'chart.goTo', 'account.sessions', 'backup.open', 'watchlist.lists', 'compare.add']) {
      if (!(await page.evaluate((c) => Boolean(window.__chartwick.commands.get(c)), id))) { console.log(`    there is no ${id}`); continue; }
      await keeps(`dialog ${id}`, async (i) => {
        await run(id);
        await page.waitForTimeout(i === 0 ? 400 : 120);
        for (let n = 0; n < 4 && (await page.locator('.dialog, .menu-pop, .popover, .search-box, .backdrop').count()); n++) await page.keyboard.press('Escape');
        await settle();
      });
    }
    const box = await page.locator('.chart-canvas').first().boundingBox();
    await keeps('menu of the chart', async () => {
      await page.mouse.click(box.x + 300, box.y + 200, { button: 'right' });
      await page.locator('.menu-pop').waitFor();
      await page.keyboard.press('Escape');
      await gone('.menu-pop');
    });
  });
  await t.step('charts', async () => {
    const symbols = ['US:TEST', 'US:AAPL'];
    await keeps('another symbol', async (i) => { await page.evaluate((s) => window.__chartwick.workspace.setSymbol(s), symbols[i % 2]); await settle(); await ready(page); });
    await keeps('another interval', async (i) => { await page.evaluate((s) => window.__chartwick.workspace.setInterval(s), ['1D', '1h'][i % 2]); await settle(); await ready(page); });
    await keeps('another type', async (i) => { await run(`chart.type.${['candles', 'line', 'renko'][i % 3]}`); await settle(); });
    await run('chart.type.candles');
    await keeps('an indicator, added and removed', async () => {
      await run('indicator.add', { id: 'lib:rsi', name: 'RSI' });
      await page.waitForFunction(() => { const m = window.__chartwick.chart().plugin('indicators'); const l = m.list().filter((x) => x.id === 'lib:rsi'); return l.length === 1 && m.result(l[0].key); });
      await page.evaluate(() => { const m = window.__chartwick.chart().plugin('indicators'); window.__chartwick.commands.run('indicator.remove', { ids: m.list().filter((x) => x.id === 'lib:rsi').map((x) => x.key) }); });
      await settle();
    });
    await keeps('four charts and one', async () => {
      for (const id of ['4', '1']) {
        await run('layout.grid', { id });
        await page.waitForFunction((n) => { const l = window.__chartwick.workspace.all(); return l.length === n && l.every((c) => c.data.length > 0); }, Number(id));
      }
      await settle();
    });
  });
  const after = await server('after all of it');
  t.ok(after.goroutines - before.goroutines <= 12, `goroutines of the server: ${before.goroutines}, then ${after.goroutines}`);
  const end = await now();
  console.log(`    from the start to the end: ${Object.entries(end).map(([k, v]) => `${k} ${start[k].toFixed(0)} → ${v.toFixed(0)}`).join(', ')}`);

  await t.step('a minute in which nobody touches it', async () => {
    const LONG = Number(process.env.CHARTWICK_IDLE ?? 20);
    const idle = async (name) => {
      // What opening the panel still asks for is not of this minute.
      for (let before = -1, i = 0; i < 10; i++) {
        const n = await page.evaluate(() => window.__n.fetched.length);
        if (n === before) break;
        before = n;
        await page.waitForTimeout(2000);
      }
      await page.evaluate(() => { window.__n.fetched.length = window.__n.sent = window.__n.got = 0; });
      const a = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]));
      await page.waitForTimeout(LONG * 1000);
      const b = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]));
      const n = await page.evaluate(() => ({ asked: window.__n.fetched.map((u) => new URL(u, location.href).pathname), sent: window.__n.sent, got: window.__n.got }));
      console.log(`    ${name}: a minute has ${((n.asked.length * 60) / LONG).toFixed(0)} requests, ${((n.got * 60) / LONG).toFixed(0)} messages, ${(((b.TaskDuration - a.TaskDuration) * 60_000) / LONG).toFixed(0)} ms of work, ${(((b.LayoutCount - a.LayoutCount) * 60) / LONG).toFixed(0)} layouts, ${(((b.RecalcStyleCount - a.RecalcStyleCount) * 60) / LONG).toFixed(0)} styles ${[...new Set(n.asked)].join(' ')}`);
      return { ...n, styles: (b.RecalcStyleCount - a.RecalcStyleCount) / LONG };
    };
    if (!(await page.evaluate(() => window.__chartwick.panels.isOpen('watchlist')))) await run('panel.watchlist');
    await page.waitForTimeout(1500);
    const n = await idle('one chart and the watchlist');
    t.ok(n.styles <= 20, `styles are worked out ${n.styles.toFixed(0)} times a second: something moves that the script has to draw`);
    t.ok(n.asked.length <= 1, `asked while nobody does anything: ${n.asked.join(', ')}`);
    if (process.env.CHARTWICK_VERBOSE) {
      for (const tab of ['start', 'world', 'screener', 'heatmap', 'movers', 'calendar', 'yields', 'options', 'graphs', 'portfolio', 'economy']) {
        await run('markets.view', { tab });
        await page.waitForTimeout(2500);
        await idle(`markets ${tab}`);
      }
      await run('markets.close');
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.waitForTimeout(62_000);
      await idle('a page nobody sees');
    }
  });
  t.equal(grown, [], 'what is kept with every round');
}

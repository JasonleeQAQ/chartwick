import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { count } from '../count.mjs';
import { ready, signIn } from '../lib.mjs';
import { drawn } from '../menus.mjs';

/**
 * What hours do to a page and to the server. Not part of the usual round: `CHARTWICK_MINUTES=60 node web/e2e/run.mjs soak`.
 *
 * The clock of the made-up markets runs CHARTWICK_SPEED times as fast (20): each of its seconds brings the ticks of a second, so an
 * hour has the bars, the closes and the messages of 20. What goes by the real clock (quotes twice a second, frames) does not
 * come more often. CHARTWICK_PARTS names the parts, with commas; the minutes are shared among those that wait.
 */
const MINUTES = Number(process.env.CHARTWICK_MINUTES ?? 10);
const SPEED = Number(process.env.CHARTWICK_SPEED ?? 20);
const PARTS = (process.env.CHARTWICK_PARTS ?? 'one,seconds,four,markets,symbols,closed,alerts').split(',');
const WAITS = ['one', 'seconds', 'four', 'server'];
const SAMPLES = Number(process.env.CHARTWICK_SAMPLES ?? 6);
const COIN = 'BITSTAMP:BTCUSD';
/** Few markets have bars of seconds. */
const SECONDS = 'BTCUSDT';

/** Limits as those of the service: see cmd/chartwick/main.go. The markets begin now, as the page's clock does. */
export const serverArgs = ['-tick', `${1000 / SPEED}ms`, '-now', String(Math.floor(Date.now() / 1000))];
export const serverEnv = { GOMEMLIMIT: '512MiB', GOGC: '50' };

const sizeOf = (dir) =>
  readdirSync(dir, { withFileTypes: true }).reduce((n, e) => {
    const path = join(dir, e.name);
    try {
      return n + (e.isDirectory() ? sizeOf(path) : statSync(path).size);
    } catch {
      return n; // a file that was just replaced
    }
  }, 0);

const filesIn = (dir, at = '') =>
  readdirSync(join(dir, at), { withFileTypes: true }).flatMap((e) => {
    const path = join(at, e.name);
    try {
      return e.isDirectory() ? filesIn(dir, path) : [[path, statSync(join(dir, path)).size]];
    } catch {
      return [];
    }
  });

/** Figures of the server's process; `disk` is what it gave to the disk, `written` that and what it sent. */
export async function serverNow(server) {
  const of = (file, key) => Number(new RegExp(`^${key}:\\s+(\\d+)`, 'm').exec(readFileSync(`/proc/${server.pid}/${file}`, 'utf8'))[1]);
  const m = await (await fetch(`${server.url}/__fixture/profile/memory`)).json();
  return {
    rss: of('status', 'VmRSS') / 1024,
    sheap: m.heap / 1e6,
    routines: m.goroutines,
    files: readdirSync(`/proc/${server.pid}/fd`).length,
    written: of('io', 'wchar') / 1e6,
    disk: of('io', 'write_bytes') / 1e6,
    cache: sizeOf(join(server.data, 'cache')) / 1e6,
    data: sizeOf(server.data) / 1e6,
  };
}

/** What a page holds, after a forced collection. */
export async function pageNow(page, cdp) {
  await page.waitForTimeout(250);
  for (let i = 0; i < 2; i++) await cdp.send('HeapProfiler.collectGarbage');
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]));
  const live = async (name) => {
    const { result } = await cdp.send('Runtime.evaluate', { expression: `${name}.prototype` });
    const { objects } = await cdp.send('Runtime.queryObjects', { prototypeObjectId: result.objectId });
    const { result: n } = await cdp.send('Runtime.callFunctionOn', { objectId: objects.objectId, functionDeclaration: 'function () { return this.length; }', returnByValue: true });
    for (const o of [result, objects]) await cdp.send('Runtime.releaseObject', { objectId: o.objectId });
    return n.value;
  };
  const canvases = await live('HTMLCanvasElement');
  const m = await metrics();
  const own = await page.evaluate(() => ({
    timers: window.__n.timers.size,
    globals: [...window.__n.page.values()].reduce((s, x) => s + x.size, 0),
    observers: [...window.__n.observers].filter((x) => x.deref()).length,
    charts: window.__n.charts.size,
    quotes: window.__n.quotes,
    past: window.__chartwick.workspace.all().filter((c) => c.data.hasNewer || !c.atLatest).length,
    bars: Math.max(...window.__chartwick.workspace.all().map((c) => c.data.length)),
  }));
  // The newest bars to and fro, as a hand does: from the start of a frame to the task after it.
  const frames = await page.evaluate(async () => {
    const c = window.__chartwick.chart();
    const ts = c.lwc.timeScale();
    const was = ts.getVisibleLogicalRange();
    const latest = c.atLatest;
    const work = [];
    for (let k = 0; k < 60; k++) {
      ts.setVisibleLogicalRange({ from: was.from - (k % 30), to: was.to - (k % 30) });
      await new Promise((ok) => requestAnimationFrame(ok));
      const start = performance.now();
      await new Promise((ok) => { const ch = new MessageChannel(); ch.port1.onmessage = ok; ch.port2.postMessage(0); });
      work.push(performance.now() - start);
    }
    ts.setVisibleLogicalRange(was);
    // A bar may have come meanwhile: the view would stay behind, and another interval would show that time.
    if (latest) c.showLatest();
    work.sort((a, b) => a - b);
    return { frame: work[30], slow: work[57] };
  });
  const a = await metrics();
  await page.waitForTimeout(4000);
  const b = await metrics();
  return { heap: m.JSHeapUsedSize / 1e6, nodes: m.Nodes, listeners: m.JSEventListeners, canvases, ...own, ...frames, work: ((b.TaskDuration - a.TaskDuration) * 1000) / 4 };
}

const FORMS = { heap: 1, frame: 1, slow: 1, work: 0, rss: 0, sheap: 1, written: 1, disk: 1, cache: 2, data: 2 };

/** Further devices, without a browser: each follows charts with indicators and the watchlist, and reads all it gets. */
async function devices(t, n) {
  const jar = (await signIn(t.server)).map((c) => `${c.name}=${c.value}`).join('; ');
  const headers = { cookie: jar, origin: t.server.url, 'content-type': 'application/json' };
  const { symbols } = await fetch(`${t.server.url}/api/state`, { headers }).then((r) => r.json()).then((s) => ({ symbols: (s.watchlists ?? []).flatMap((l) => l.symbols ?? l.items ?? []).map((x) => x.symbol ?? x).filter((x) => typeof x === 'string' && x.includes(':')) }));
  const got = { messages: 0, closed: 0 };
  const list = [];
  for (let i = 0; i < n; i++) {
    const ws = new WebSocket(`${t.server.url.replace('http', 'ws')}/ws`, { headers: { cookie: jar, origin: t.server.url } });
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error('a device was refused')); });
    ws.onmessage = () => got.messages++;
    ws.onclose = () => got.closed++;
    const say = (m) => ws.send(JSON.stringify(m));
    for (const [k, [symbol, tf]] of [[COIN, '1m'], ['US:SPY', '5m'], [['US:NVDA', 'CME:ES', 'US:AAPL'][i % 3], '1m']].entries()) {
      await fetch(`${t.server.url}/api/bars?symbol=${encodeURIComponent(symbol)}&tf=${tf}&limit=500`, { headers }).then((r) => r.arrayBuffer());
      say({ type: 'sub_chart', chart: `d${k}`, symbol, tf });
      say({ type: 'sub_indicators', chart: `d${k}`, indicators: ['lib:rsi', 'lib:ema'].map((id) => ({ key: id, id, inputs: {} })) });
    }
    say({ type: 'sub_quotes', symbols: [...new Set(symbols)].slice(0, 200) });
    list.push({ ws, timer: setInterval(() => ws.readyState === 1 && say({ type: 'ping' }), 25_000) });
  }
  return {
    headers,
    got,
    stop() {
      for (const { ws, timer } of list) {
        clearInterval(timer);
        ws.onclose = null;
        ws.close();
      }
    },
  };
}

export default async function soak(t) {
  const page = await t.open();
  await page.addInitScript(count);
  await page.reload();
  await ready(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const run = (id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
  const send = async (path, body, method = 'POST') => {
    const r = await fetch(t.server.url + path, { method, headers: others.headers, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
    return r.json().catch(() => null);
  };
  const others = await devices(t, 3);
  const began = Date.now();
  const rows = [];
  const sample = async (part) => {
    const row = { part, minutes: (Date.now() - began) / 60_000, ...(await pageNow(page, cdp)), ...(await serverNow(t.server)) };
    if (rows.length === 0) console.log(`    ${Object.keys(row).map((k) => k.padStart(k === 'part' ? 8 : 10)).join('')}`);
    console.log(`    ${Object.entries(row).map(([k, v]) => (typeof v === 'string' ? v.padStart(8) : v.toFixed(FORMS[k] ?? (k === 'minutes' ? 1 : 0)).padStart(10))).join('')}`);
    rows.push(row);
    t.equal(row.past, 0, 'charts that do not show the newest bar');
    t.save('soak.csv', [Object.keys(rows[0]).join(), ...rows.map((r) => Object.values(r).join())].join('\n'));
    return row;
  };
  const show = async (symbol, tf) => {
    await page.evaluate(([s, i]) => { window.__chartwick.workspace.setSymbol(s); window.__chartwick.workspace.setInterval(i); }, [symbol, tf]);
    await ready(page);
  };
  const allReady = (n) => page.waitForFunction((want) => { const l = window.__chartwick.workspace.all(); return l.length === want && l.every((c) => c.data.length > 0); }, n, { timeout: 30_000 });
  const minutes = MINUTES / Math.max(1, PARTS.filter((p) => WAITS.includes(p)).length);
  const wait = async (part) => {
    await sample(part);
    for (let i = 0; i < SAMPLES; i++) {
      await page.waitForTimeout((minutes * 60_000) / SAMPLES);
      await sample(part);
    }
  };
  /** Something a user does over and over: what it holds after a tenth of it, half and all. */
  const often = async (part, times, fn) => {
    await sample(part);
    for (let i = 0; i < times; i++) {
      await fn(i);
      if (i + 1 === Math.ceil(times / 10) || i + 1 === times >> 1 || i + 1 === times) await sample(part);
    }
  };

  // Fifty alerts that wait, and twenty screens that are watched, from the beginning.
  const cond = (value, op = 'crossing') => [{ left: { type: 'price' }, op, right: { type: 'value', value } }];
  for (let i = 0; i < 30; i++) {
    const symbol = [COIN, 'US:SPY', 'US:NVDA', 'US:AAPL', 'US:TEST'][i % 5];
    await send('/api/alerts', { symbol, name: `far ${i}`, conditions: cond(1e7 + i), trigger: 'once', enabled: true, notify: { popup: true } });
  }
  for (let i = 0; i < 20; i++) {
    const id = `soak-${i}`;
    await send(`/api/docs/screener/${id}`, { rev: 0, data: { name: `Screen ${i}`, market: 'stocks', ask: `f=${encodeURIComponent(`pct:${(i - 10) / 4}:`)}` } }, 'PUT');
    await send('/api/alerts', { symbol: '', name: `screen ${i}`, conditions: [{ left: { type: 'event', event: { kind: i % 2 ? 'enters' : 'leaves', flow: id } }, op: 'fires' }], trigger: 'every', enabled: true, notify: { popup: false } });
  }

  const had = new Map(filesIn(t.server.data));
  const parts = {
    async one() {
      await show(COIN, '1m');
      await wait('one');
    },
    async seconds() {
      await show(SECONDS, '1s');
      t.equal(await page.evaluate(() => window.__chartwick.chart().tf), '1s', 'the interval');
      for (const id of ['lib:rsi', 'lib:ema']) await run('indicator.add', { id, name: id });
      await wait('seconds');
      await page.evaluate(() => { const m = window.__chartwick.chart().plugin('indicators'); m.apply([]); });
      await show(COIN, '1m');
    },
    async four() {
      await run('layout.grid', { id: '4' });
      await allReady(4);
      const adds = [['lib:rsi', 'lib:ema', 'lib:macd'], ['lib:bollinger', 'lib:rsi', 'lib:ema'], ['lib:macd', 'lib:rsi'], ['lib:ema', 'lib:bollinger']];
      for (const [i, [symbol, tf]] of [[COIN, '1m'], ['BITSTAMP:ETHUSD', '1m'], ['US:SPY', '5m'], ['CME:ES', '1m']].entries()) {
        await page.evaluate((k) => window.__chartwick.workspace.setActive(k), i);
        await show(symbol, tf);
        for (const id of adds[i]) await run('indicator.add', { id, name: id });
      }
      await allReady(4);
      await page.waitForFunction(() => window.__chartwick.workspace.all().every((c) => { const m = c.plugin('indicators'); return m.list().every((x) => m.result(x.key)); }), undefined, { timeout: 60_000 });
      await t.shot(page, 'four');
      await wait('four');
      await t.shot(page, 'four-later');
      await run('layout.grid', { id: '1' });
      await allReady(1);
    },
    async server() {
      await wait('server');
    },
    async markets() {
      const tabs = ['start', 'world', 'screener', 'heatmap', 'movers', 'calendar', 'yields', 'economy', 'portfolio', 'graphs'];
      await often('markets', 200, async (i) => {
        await run('markets.view', { tab: tabs[i % tabs.length] });
        await page.locator('.mk-page').waitFor();
        await page.waitForTimeout(i < tabs.length ? 1000 : 200);
        await run('markets.close');
        await page.waitForFunction(() => !document.querySelector('.mk-page'));
      });
    },
    async symbols() {
      const symbols = ['US:TEST', COIN, 'US:AAPL', 'CME:ES', 'US:NVDA', 'TVC:SPX'];
      const tfs = ['1m', '1h', '1D', '5m', '1W'];
      await often('symbols', 300, async (i) => {
        if (i % 2) await page.evaluate((s) => window.__chartwick.workspace.setSymbol(s), symbols[(i >> 1) % symbols.length]);
        else await page.evaluate((s) => window.__chartwick.workspace.setInterval(s), tfs[(i >> 1) % tfs.length]);
        await drawn(page);
        await ready(page);
      });
    },
    async closed() {
      await run('layout.grid', { id: '4' });
      await allReady(4);
      await often('closed', 100, async (i) => {
        await page.evaluate((k) => { const w = window.__chartwick.workspace; w.setActive(k); window.__chartwick.commands.run('layout.closeCell'); }, i % 4);
        await allReady(3);
        // Every other time it comes back; the rest are made anew, and those that were closed wait to come back.
        if (i % 2) await run('edit.undo');
        else await run('layout.grid', { id: '4' });
        await allReady(4);
      });
      await run('layout.grid', { id: '1' });
      await allReady(1);
    },
    async alerts() {
      await show(COIN, '1m');
      await run('panel.alerts');
      const level = await page.evaluate(() => window.__chartwick.chart().data.last.close);
      const { alert } = await send('/api/alerts', { symbol: COIN, name: 'again', conditions: cond(level), trigger: 'every', enabled: true, notify: { popup: true, sound: { id: 'ping' } } }).then((r) => ({ alert: r.alert ?? r }));
      const total = async () => (await fetch(`${t.server.url}/api/alerts/log?limit=1&alertId=${alert.id}`, { headers: others.headers }).then((r) => r.json())).total;
      await often('alerts', 500, async (i) => {
        await fetch(`${t.server.url}/__fixture/price`, { method: 'POST', body: JSON.stringify({ symbol: COIN, price: level * (i % 2 ? 0.999 : 1.001) }) });
        await page.waitForTimeout(60);
      });
      console.log(`    ${await total()} of them fired`);
      await page.waitForTimeout(11_000); // the last messages go by themselves
      await sample('alerts');
    },
  };
  try {
    for (const p of PARTS) {
      if (!parts[p]) throw new Error(`no part "${p}"; there are ${Object.keys(parts).join(', ')}`);
      await t.step(p, parts[p]);
    }
    await show(COIN, '1m');
    await sample('end');
    const grown = filesIn(t.server.data).map(([f, n]) => [f, n, n - (had.get(f) ?? 0)]).sort((a, b) => b[2] - a[2]).slice(0, 12);
    console.log(`    files that grew: ${grown.map(([f, n, by]) => `${f} ${(n / 1000).toFixed(0)} kB (+${(by / 1000).toFixed(0)})`).join(', ')}`);
    console.log(`    the other devices got ${others.got.messages} messages; ${others.got.closed} of them were cut off`);
    t.equal(others.got.closed, 0, 'devices that the server cut off');
  } finally {
    others.stop();
  }
}

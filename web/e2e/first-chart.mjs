// Time to the first chart, and from a right click on it to its menu: node web/e2e/first-chart.mjs [runs] [local|cable|mobile …]
// CHARTWICK_DIST=<dir>[,<dir>…] measures other builds, in turn, so that other work on the machine meets them alike. Run it alone on a machine that does nothing else.
import { launch, openPage, startServer } from './lib.mjs';

const RUNS = Number(process.argv[2] ?? 3);
/** Megabits a second and milliseconds; every page starts with an empty cache. */
const NETS = { local: null, cable: [20, 40], mobile: [4, 120] };
const nets = Object.entries(NETS).filter(([name]) => process.argv.length < 4 || process.argv.slice(3).includes(name));
const builds = (process.env.CHARTWICK_DIST ?? '').split(',');
const middle = (list) => { const l = [...list].sort((a, b) => a - b); return Math.round((l[(l.length - 1) >> 1] + l[l.length >> 1]) / 2); };

const watch = () => {
  const m = (window.__m = {});
  const look = () => {
    const el = document.querySelector('.cell-notice');
    if (!m.chart && document.querySelector('.chart-canvas canvas') && el?.hidden) {
      m.chart = performance.now();
      const r = document.querySelector('.chart-canvas').getBoundingClientRect();
      const at = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + 120, button: 2 };
      document.elementFromPoint(at.clientX, at.clientY)?.dispatchEvent(new MouseEvent('contextmenu', at));
    }
    if (!m.menu && document.querySelector('.menu-pop')) m.menu = performance.now();
    if (!m.menu) requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
};

const servers = [];
for (const dist of builds) servers.push(await startServer(['-tick', '0', ...(dist ? ['-web', dist] : [])]));
const browser = await launch();
/** Milliseconds to the chart, and from there to the menu */
const measure = async (server, limits) => {
  const t = { server, browser, pages: [], problems: [], expected: [], refused: [] };
  // Signs in, and leaves a page whose context is new: the next one has the session and what the browser remembers, and nothing cached.
  const first = await openPage(t);
  const storageState = await first.context().storageState();
  await first.context().close();
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 }, locale: 'en-US', storageState });
  const page = await context.newPage();
  await page.addInitScript(watch);
  if (limits) {
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: limits[1], downloadThroughput: (limits[0] * 1e6) / 8, uploadThroughput: (limits[0] * 1e6) / 8 });
  }
  await page.goto(server.url);
  await page.waitForFunction(() => window.__m.menu, null, { timeout: 60_000 });
  const got = await page.evaluate(() => [Math.round(window.__m.chart), Math.round(window.__m.menu - window.__m.chart)]);
  await context.close();
  return got;
};
try {
  for (const [net, limits] of nets) {
    const rows = servers.map(() => []);
    for (let i = 0; i < RUNS; i++) for (const [k, server] of servers.entries()) rows[k].push(await measure(server, limits));
    for (const [k, r] of rows.entries()) {
      const [chart, menu] = [0, 1].map((x) => r.map((row) => row[x]));
      console.log(`${net.padEnd(7)} ${builds[k]} first chart ${middle(chart)} ms (${chart.join(' ')}) · from the right click to the menu ${middle(menu)} ms (${menu.join(' ')}) · both ${middle(r.map(([a, b]) => a + b))} ms`);
    }
  }
} finally {
  await browser.close();
  for (const s of servers) await s.stop();
}
process.exit(0);

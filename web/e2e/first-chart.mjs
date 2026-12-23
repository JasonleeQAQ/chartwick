// Time to the first chart, and from a right click on it to its menu: node web/e2e/first-chart.mjs [runs]
// CHARTWICK_DIST=<dir> measures another build. Run it alone on a machine that does nothing else.
import { launch, openPage, startServer } from './lib.mjs';

const RUNS = Number(process.argv[2] ?? 3);
/** Megabits a second and milliseconds; every page starts with an empty cache. */
const NETS = { local: null, cable: [20, 40], mobile: [4, 120] };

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

const server = await startServer(['-tick', '0']);
const browser = await launch();
try {
  for (const [net, limits] of Object.entries(NETS)) {
    const rows = [];
    for (let i = 0; i < RUNS; i++) {
      const t = { server, browser, pages: [], problems: [], expected: [] };
      // Signs in, and leaves a page whose context is new: nothing is cached for the next one but the session.
      const first = await openPage(t);
      const cookies = await first.context().cookies();
      await first.context().close();
      const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 }, locale: 'en-US' });
      await context.addCookies(cookies);
      const page = await context.newPage();
      await page.addInitScript(watch);
      if (limits) {
        const cdp = await context.newCDPSession(page);
        await cdp.send('Network.enable');
        await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: limits[1], downloadThroughput: (limits[0] * 1e6) / 8, uploadThroughput: (limits[0] * 1e6) / 8 });
      }
      await page.goto(server.url);
      await page.waitForFunction(() => window.__m.menu, null, { timeout: 60_000 });
      rows.push(await page.evaluate(() => [Math.round(window.__m.chart), Math.round(window.__m.menu - window.__m.chart)]));
      await context.close();
    }
    console.log(`${net.padEnd(7)} first chart ${rows.map((r) => r[0]).join(' ')} ms · from the right click to the menu ${rows.map((r) => r[1]).join(' ')} ms`);
  }
} finally {
  await browser.close();
  await server.stop();
}
process.exit(0);

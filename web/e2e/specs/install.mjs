import { ready, signIn, startServer } from '../lib.mjs';

/** Installable as an app: the manifest, its icons, and the page that is shown without a connection. */
export default async function (t) {
  const server = await startServer(['-tick', '0']);
  let up = true;
  // Service workers are off in all other specs.
  const context = await t.browser.newContext({ viewport: { width: 1000, height: 700 }, serviceWorkers: 'allow' });
  t.pages.push(context);
  try {
    await context.addCookies(await signIn(server));
    const page = await context.newPage();
    page.on('pageerror', (e) => t.problems.push(`exception: ${e}`));
    await page.goto(server.url);
    await ready(page);

    await t.step('the manifest and every icon it names', async () => {
      const got = await page.evaluate(async () => {
        const url = document.querySelector('link[rel="manifest"]').href;
        const r = await fetch(url, { credentials: 'omit' });
        const m = await r.json();
        const size = async (src) => { const i = new Image(); i.src = src; await i.decode(); return `${i.naturalWidth}x${i.naturalHeight}`; };
        const icons = [];
        for (const i of m.icons) icons.push([i.sizes, i.type.includes('svg') ? 'any' : await size(i.src), (await fetch(i.src)).headers.get('content-type') === i.type]);
        return { type: r.headers.get('content-type'), start: m.start_url, display: m.display, icons, apple: await size(document.querySelector('link[rel="apple-touch-icon"]').href) };
      });
      t.equal([got.type, got.start, got.display, got.apple], ['application/manifest+json', '/', 'standalone', '180x180'], 'the manifest');
      t.ok(got.icons.length === 4 && got.icons.every(([says, is, type]) => says === is && type), JSON.stringify(got.icons));
      const cdp = await context.newCDPSession(page);
      const { errors } = await cdp.send('Page.getAppManifest');
      t.equal(errors, [], 'what the browser says of the manifest');
      const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
      t.equal(installabilityErrors.map((e) => e.errorId).filter((id) => id !== 'in-incognito'), [], 'it can be installed');
    });

    await t.step('the worker keeps nothing', async () => {
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
      await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
      await page.reload();
      await ready(page);
      t.equal(await page.evaluate(() => caches.keys()), [], 'caches');
      t.equal(await page.evaluate(() => performance.getEntriesByType('navigation')[0].workerStart > 0), true, 'the page came through it');
    });

    await t.step('the entry is there only while the browser offers it, and once', async () => {
      const entry = page.locator('.menu-pop [data-item="app.install"]');
      const menu = async () => { await page.click('[data-open="account"]'); await page.waitForSelector('.menu-pop'); };
      // Browsers without a window offer nothing by themselves.
      t.ok(!(await page.evaluate(() => window.__chartwick.commands.enabled('app.install'))), 'offered already');
      await menu();
      t.equal(await entry.count(), 0, 'not offered');
      await page.keyboard.press('Escape');
      await page.evaluate(() => {
        const ev = new Event('beforeinstallprompt', { cancelable: true });
        ev.prompt = () => { window.asked = (window.asked ?? 0) + 1; return Promise.resolve({ outcome: 'dismissed' }); };
        window.dispatchEvent(ev);
        window.held = ev.defaultPrevented;
      });
      await menu();
      await t.shot(page, 'menu');
      await entry.click();
      await page.waitForFunction(() => window.asked === 1);
      t.ok(await page.evaluate(() => window.held), 'the bar of the browser is held back');
      await menu();
      t.equal(await entry.count(), 0, 'asked once');
      await page.keyboard.press('Escape');
    });

    await t.step('without the server: a page that says so, and nothing old', async () => {
      await server.stop();
      up = false;
      await page.reload();
      await page.waitForSelector('h1:has-text("No connection")');
      t.equal(await page.evaluate(() => [document.scripts.length, document.querySelectorAll('canvas').length]), [0, 0], 'nothing of the program');
      await t.shot(page, 'offline');
      await page.setViewportSize({ width: 390, height: 844 });
      await page.emulateMedia({ colorScheme: 'light' });
      await t.shot(page, 'offline-phone');
      t.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'too wide');
    });
  } finally {
    if (up) await server.stop();
  }
}

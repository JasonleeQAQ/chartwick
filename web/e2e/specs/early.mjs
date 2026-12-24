import { ready, until } from '../lib.mjs';

export const serverArgs = ['-tick', '100ms']; // each a second at the market: a minute there takes 6 s

const API = /^\/api\/(auth\/status|state|docs\/layout|bars)$/;

/** What the page asks for before it knows who is there, and that a bar which ends meanwhile is right on the chart. */
export default async function (t) {
  const page = await t.open();
  let open = () => undefined;
  let held = Promise.resolve();
  const asked = [];
  page.on('request', (r) => {
    const { pathname } = new URL(r.url());
    if (r.method() === 'GET' && API.test(pathname)) asked.push(pathname);
  });
  await page.route('**/api/auth/status', async (r) => {
    await held;
    await r.continue();
  });
  const hold = () => (held = new Promise((ok) => (open = ok)));

  await t.step('who was here before has state, layout and bars on their way at once', async () => {
    await page.evaluate(() => {
      const { workspace } = window.__chartwick;
      workspace.setSymbol('BTCUSDT');
      workspace.setInterval('1m');
    });
    await ready(page);
    await until(page, () => localStorage.getItem('chartwick.bars')?.includes('BTCUSDT&tf=1m'));
    await until(page, async () => (await (await fetch('/api/docs/layout?full=1')).json()).docs.some((d) => d.data.charts[0].tf === '1m'));
    hold();
    asked.length = 0;
    const three = ['/api/state', '/api/docs/layout', '/api/bars'].map((x) => page.waitForRequest((r) => new URL(r.url()).pathname === x));
    await page.reload();
    await Promise.all(three);
    t.equal([...asked].sort(), ['/api/auth/status', '/api/bars', '/api/docs/layout', '/api/state']);
    open();
    await ready(page);
  });

  await t.step('a bar that ended after that is right on the chart', async () => {
    const next = (after) =>
      until(page, async (sec) => {
        const now = (await (await fetch('/api/bars?symbol=BTCUSDT&tf=1m&limit=3')).json()).t.at(-1);
        return now > sec && now;
      }, after, { timeout: 20_000 });
    const bar = await next(await next(0)); // it has just begun
    hold();
    await page.reload();
    await next(bar);
    open();
    await ready(page);
    await until(page, async (sec) => {
      const r = await (await fetch('/api/bars?symbol=BTCUSDT&tf=1m&limit=5')).json();
      const i = r.t.indexOf(sec);
      const b = window.__chartwick.chart().data.allSourceBars().find((x) => x.time === sec);
      return b && b.close === r.c[i] && b.volume === r.v[i];
    }, bar);
  });

  await t.step('while something is being stored a page would not ask early: it would be given what was there before', async () => {
    const kept = (is) => until(page, (yes) => (localStorage.getItem('chartwick.bars') !== null) === yes, is);
    let store;
    const stored = new Promise((ok) => (store = ok));
    await kept(true);
    await page.route('**/api/docs/layout/*', async (r) => {
      if (r.request().method() === 'PUT') await stored;
      await r.continue();
    });
    await page.evaluate(() => window.__chartwick.workspace.setInterval('1h'));
    await ready(page);
    await kept(false);
    store();
    await kept(true);
    await page.unroute('**/api/docs/layout/*');
  });

  await t.step('signed out nothing of it stays, and nothing is asked for', async () => {
    t.expected.push(/401/);
    await page.evaluate(() => fetch('/api/logout', { method: 'POST' }));
    await page.reload();
    await page.locator('input[type=password]').first().waitFor();
    t.equal(await page.evaluate(() => localStorage.getItem('chartwick.bars')), null);
    asked.length = 0;
    await page.reload();
    await page.locator('input[type=password]').first().waitFor();
    t.equal(asked, ['/api/auth/status']);
  });
}

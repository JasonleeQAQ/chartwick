import { ready, until as settled } from '../lib.mjs';
import { touch } from '../menus.mjs';

const run = (page, id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
const LATER = /\/assets\/later-[^/]*\.js/;
const TEXTS = /\/assets\/texts-\w+-\w+-[^/]*\.json/;
/** Texts that are keys, and icons that are empty */
const bare = (page) =>
  page.evaluate(() => [
    ...[...document.querySelectorAll('.shell *')].flatMap((e) => [e.dataset?.tip, e.getAttribute('aria-label'), e.getAttribute('placeholder'), e.childElementCount ? '' : e.textContent]).filter((x) => /^[a-z]\w*(\.\w+)+$/.test(x ?? '')),
    ...[...document.querySelectorAll('.shell svg.icon')].filter((e) => !e.childElementCount).map((e) => `no icon in ${e.parentElement.outerHTML.slice(0, 120)}`),
  ]);

/** The features loaded after the first bars: the chart works before, does not move when they come, and what they own stays stored. */
export default async function (t) {
  const page = await t.open();
  const id = await page.evaluate(() => window.__chartwick.workspace.id);
  const chart = async () => (await page.evaluate(async (l) => (await (await fetch(`/api/docs/layout/${l}`)).json()).data.charts[0], id));
  const until = async (what, fn) => {
    for (let i = 0; i < 60; i++) {
      if (fn(await chart())) return;
      await page.waitForTimeout(250);
    }
    throw new Error(`never stored: ${what}, but ${JSON.stringify(await chart())}`);
  };
  const share = (c) => c.panes?.find((p) => p.id === 'cmp:c1')?.stretch;
  const canvas = () => page.locator('.chart-canvas').first().boundingBox();
  const bars = () => page.waitForSelector('.cell-notice', { state: 'hidden' });

  await t.step('a compared symbol in a pane of its own, and a line', async () => {
    await run(page, 'compare.add', { symbol: 'US:AAPL', where: 'pane' });
    await page.waitForFunction(() => window.__chartwick.chart().panes.has('cmp:c1'));
    await page.evaluate(() => {
      const c = window.__chartwick.chart();
      c.panes.restore([{ id: 'main', stretch: 1 }, { id: 'cmp:c1', stretch: 0.77 }]);
      c.changed();
    });
    await run(page, 'drawing.tool.hline');
    const box = await canvas();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 4);
    await page.waitForFunction(() => window.__chartwick.chart().plugin('drawings').list().length === 1);
    await until('the height', (c) => share(c) === 0.77);
    // Requests are held up by page.route below; one that the reload catches there is lost, which cannot happen to a user.
    await settled(page, async () => ((await (await fetch('/api/docs/drawings')).json()).docs ?? []).length === 1);
  });

  let open;
  let held = new Promise((ok) => (open = ok));
  await t.step('before the later part is there', async () => {
    await page.route(LATER, async (r) => {
      await held;
      await r.continue();
    });
    await page.reload();
    await page.locator('.chart-canvas canvas').first().waitFor();
    await bars();
    t.ok(await page.evaluate(() => !window.__chartwick), 'the later part was not held back');
    await page.locator('.topbar [data-tf="1h"]').click();
    await until('the interval', (c) => c.tf === '1h');
    const c = await chart();
    t.equal([c.compares?.map((x) => x.symbol), share(c)], [['US:AAPL'], 0.77], 'what is stored without the later part');
    // Every text of the first screen is there, not its key, and every icon.
    t.equal(await bare(page), [], 'keys instead of texts, or empty icons');
    await t.shot(page, 'before');
    // A key whose command comes later is not lost.
    await page.keyboard.press('Alt+KeyI');
    // Kept until its feature is there.
    await page.locator('.topbar [data-command="alert.create"]').click();
  });

  await t.step('after it: nothing moved, everything there', async () => {
    const was = await canvas();
    open();
    await ready(page);
    await page.locator('.dialog').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.dialog').waitFor({ state: 'detached' });
    t.equal(await page.evaluate(() => window.__chartwick.chart().scales.get().invert), true, 'the scale, turned by a key pressed before');
    await page.keyboard.press('Alt+KeyI');
    t.equal(await canvas(), was, 'place of the chart');
    t.equal(await page.locator('.topbar [data-command="alert.create"]').getAttribute('data-tip-keys'), 'Alt+A', 'shortcut in the tooltip');
    await page.waitForFunction(() => window.__chartwick.chart().plugin('drawings').list().length === 1);
    const now = await page.evaluate(() => {
      const c = window.__chartwick.chart();
      return [c.plugin('compare').list().map((x) => x.symbol), c.panes.snapshot().find((p) => p.id === 'cmp:c1').stretch];
    });
    t.equal(now, [['US:AAPL'], 0.77], 'compared symbol and height of its pane');
    t.ok((await page.locator('.left-bar button').count()) > 5, 'no tools at the left');
    await t.shot(page, 'after');
  });

  await t.step('a right click before it: the menu comes whole', async () => {
    held = new Promise((ok) => (open = ok));
    await page.reload();
    await page.locator('.chart-canvas canvas').first().waitFor();
    await bars();
    const box = await canvas();
    await page.mouse.click(box.x + box.width / 2, box.y + 90, { button: 'right' });
    await page.waitForTimeout(300);
    t.equal(await page.locator('.menu-pop').count(), 0, 'menus with half of their entries');
    open();
    await page.locator('.menu-pop').waitFor();
    const ids = await page.locator('.menu-pop .menu-item').evaluateAll((l) => l.map((x) => x.dataset.item));
    for (const id of ['price.copy', 'indicator.add', 'chart.settings', 'alert.create', 'replay.fromHere']) t.ok(ids.includes(id), `no ${id} in ${ids}`);
    await page.keyboard.press('Escape');
    await ready(page);
    await page.unrouteAll();
  });

  await t.step('a right click on the first picture, with an empty cache: the menu is there at once', async () => {
    const times = [];
    for (let i = 0; i < 3; i++) {
      const fresh = await t.browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });
      await fresh.addCookies(await page.context().cookies());
      const p = await fresh.newPage();
      await p.addInitScript(() => {
        const look = () => {
          const el = document.querySelector('.chart-canvas canvas');
          if (!window.clicked && el && document.querySelector('.cell-notice')?.hidden) {
            window.clicked = performance.now();
            const r = el.closest('.chart-canvas').getBoundingClientRect();
            const [clientX, clientY] = [r.left + r.width / 2, r.top + 120];
            document.elementFromPoint(clientX, clientY).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX, clientY }));
          }
          if (document.querySelector('.menu-pop [data-item="chart.settings"]')) window.shown = performance.now();
          else requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      });
      await p.goto(t.server.url);
      times.push(await p.waitForFunction(() => window.shown && Math.round(window.shown - window.clicked)).then((x) => x.jsonValue()));
      await fresh.close();
    }
    console.log(`    ${times.join(', ')} ms`);
    // A second is what a machine with other work needs at most; alone it is a fraction of that.
    t.ok(Math.min(...times) < 1000, `the menu took ${times} ms`);
  });

  await t.step('a finger held on the first picture of a phone: the menu comes whole; signing in', async () => {
    const p = await t.open({ viewport: { width: 390, height: 844 }, touch: true });
    let go;
    const wait = new Promise((ok) => (go = ok));
    await p.route(LATER, async (r) => {
      await wait;
      await r.continue();
    });
    await p.reload();
    await p.locator('.chart-canvas canvas').first().waitFor();
    await p.waitForSelector('.cell-notice', { state: 'hidden' });
    await t.shot(p, 'phone-before');
    const box = await p.locator('.chart-canvas').first().boundingBox();
    await touch(p, { x: box.x + box.width / 2, y: box.y + 200 }, 900);
    t.equal(await p.locator('.menu-pop, .menu-sheet').count(), 0, 'menus with half of their entries');
    go();
    await p.locator('[data-item="chart.settings"]').waitFor();
    for (const id of ['indicator.add', 'alert.create']) t.equal(await p.locator(`[data-item="${id}"]`).count(), 1, id);
    await t.shot(p, 'phone-menu');
    await p.unrouteAll();
    const out = await t.open({ viewport: { width: 390, height: 844 }, touch: true, signedIn: false });
    await out.locator('.auth-form input').first().waitFor();
    await t.shot(out, 'phone-sign-in');
    await out.context().close();
    await p.context().close();
  });

  await t.step('a chart of a type that comes later is drawn as that from the start', async () => {
    await run(page, 'chart.type.renko');
    await until('the type', (c) => c.type === 'renko');
    held = new Promise((ok) => (open = ok));
    await page.route(LATER, async (r) => {
      await held;
      await r.continue();
    });
    await page.reload();
    await page.locator('.chart-canvas canvas').first().waitFor();
    await bars();
    t.ok((await page.locator('.legend-layer').first().innerText()).includes('Renko'), 'not drawn as renko');
    t.ok(await page.evaluate(() => !window.__chartwick), 'the later part was not held back');
    await t.shot(page, 'renko');
    open();
    await ready(page);
    await page.unrouteAll();
    await run(page, 'chart.type.candles');
    await until('the type', (c) => c.type === 'candles');
  });

  await t.step('a menu entry whose part the network dropped: it is fetched again', async () => {
    t.expected.push(/Failed to load resource/);
    const DIALOG = /\/assets\/settings-dialog-[^/]*\.js/;
    const lost = Date.now() + 300;
    let times = 0;
    await page.route(DIALOG, (r) => (times++, Date.now() < lost ? r.abort() : r.continue()));
    const box = await canvas();
    await page.mouse.click(box.x + box.width / 2, box.y + 90, { button: 'right' });
    await page.locator('.menu-pop [data-item="chart.settings"]').click();
    await page.locator('.dialog').waitFor();
    t.ok(times > 1, 'nothing was lost');
    t.equal(await page.locator('.toast.error').count(), 0, 'messages');
    await page.keyboard.press('Escape');
    await page.unrouteAll();
  });

  await t.step('another language: everything there again', async () => {
    await page.evaluate(() => {
      window.__chartwick.old = true;
      window.__chartwick.store.update((s) => (s.prefs = { ...s.prefs, lang: 'zh' }));
    });
    await page.waitForFunction(() => window.__chartwick && !window.__chartwick.old && window.__chartwick.chart()?.data.length > 0);
    await page.waitForFunction(() => window.__chartwick.chart().plugin('drawings').list().length === 1 && window.__chartwick.chart().plugin('compare').list().length === 1);
    t.equal(await page.evaluate(() => window.__chartwick.commands.list().filter((c) => c.id === 'drawing.palette').length), 1, 'commands of the later part');
    t.ok((await page.locator('.left-bar button').count()) > 5, 'no tools at the left');
    t.equal(await bare(page), [], 'keys instead of texts, or empty icons, in the other language');
  });

  await t.step('only the texts of one language are fetched; a request that the network drops is sent again', async () => {
    t.expected.push(/Failed to load resource/);
    const asked = [];
    await page.route(TEXTS, (r) => {
      const name = /texts-\w+-\w+/.exec(r.request().url())[0];
      asked.push(name);
      return asked.indexOf(name) === asked.length - 1 ? r.abort() : r.continue();
    });
    await page.reload();
    await ready(page);
    t.equal([...new Set(asked)].sort(), ['texts-first-zh', 'texts-later-zh'], 'the texts asked for');
    t.equal(await bare(page), [], 'keys instead of texts');
    await page.unrouteAll();
    // The browser has another language than the owner: the page is drawn when it has the right one.
    await page.evaluate(() => localStorage.setItem('chartwick.lang', 'en'));
    await page.reload();
    await ready(page);
    t.equal([await bare(page), await page.locator('.topbar [data-open="account"]').getAttribute('data-tip')], [[], '账户'], 'after a start in the other language');
  });

  await t.step('the later part cannot be loaded: the chart works, and the page says so', async () => {
    t.expected.push(/Failed to load resource/);
    await page.route(LATER, (r) => r.abort());
    await page.reload();
    await page.locator('.chart-canvas canvas').first().waitFor();
    await bars();
    await page.locator('.toast.error').waitFor();
    await page.locator('.topbar [data-tf="1D"]').click();
    await until('the interval', (c) => c.tf === '1D');
    const c = await chart();
    t.equal([c.compares?.map((x) => x.symbol), share(c)], [['US:AAPL'], 0.77], 'what is stored without the later part');
    await t.shot(page, 'without');
  });
}

// The first bar the source has: the chart says so there, and which interval goes back further.
import { start } from '../chart.mjs';
import { openPage, PHONE, until } from '../lib.mjs';

/** Minutes end 341 bars back, as with a source that keeps few of them. */
const short = async (page) => {
  await page.route('**/api/bars?*', async (route) => {
    const q = new URL(route.request().url()).searchParams;
    if (q.get('tf') !== '3m') return route.continue();
    const res = await route.fetch();
    const got = await res.json();
    if (q.get('before') || q.get('from')) for (const k of ['t', 'o', 'h', 'l', 'c', 'v']) got[k] = [];
    else for (const k of ['t', 'o', 'h', 'l', 'c', 'v']) got[k] = got[k].slice(-341);
    return route.fulfill({ response: res, json: { ...got, more: false } });
  });
};
const toStart = (page) => page.evaluate(() => window.__chartwick.chart().lwc.timeScale().setVisibleLogicalRange({ from: -150, to: 60 }));
const NOTE = '.first-bar:not([hidden])';

export default async function (t) {
  await t.step('the note stands beside the first bar, and leads to a longer interval', async () => {
    const page = await openPage(t);
    await short(page);
    await start(page, 'US:NVDA', '3m');
    t.ok(!(await page.isVisible(NOTE)), 'nothing is said at the newest bars');
    await toStart(page);
    await page.waitForSelector(`${NOTE} .first-bar-go:not([hidden])`);
    const text = await page.innerText(NOTE);
    t.ok(/3m bars from/.test(text) && /Further back: 5m/.test(text), text);
    const at = await page.evaluate(() => {
      const c = window.__chartwick.chart();
      return { x: c.lwc.timeScale().logicalToCoordinate(0) + c.panes.rect('main').left, right: document.querySelector('.first-bar').getBoundingClientRect().right - c.root.getBoundingClientRect().left };
    });
    t.ok(at.right <= at.x && at.right > at.x - 40, `it ends at ${at.right}, the first bar is at ${at.x}`);
    await t.shot(page, 'first-bar');
    await page.click('.first-bar-go');
    await until(page, () => window.__chartwick.chart().tf === '5m');
    await page.waitForFunction(() => !document.querySelector('.first-bar:not([hidden])'));
    await page.close();
  });

  await t.step('on a phone, in Chinese', async () => {
    const page = await openPage(t, { viewport: PHONE, touch: true, lang: 'zh-CN' });
    await short(page);
    await start(page, 'US:NVDA', '3m');
    await toStart(page);
    await page.waitForSelector(`${NOTE} .first-bar-go:not([hidden])`);
    const box = await page.locator(NOTE).boundingBox();
    t.ok(box.x >= 0 && box.x + box.width <= PHONE.width, JSON.stringify(box));
    t.ok(/最早到/.test(await page.innerText(NOTE)), 'in Chinese');
    await t.shot(page, 'first-bar-phone');
    await page.close();
  });

  await t.step('days say nothing, and a chart with more to load neither', async () => {
    const page = await openPage(t);
    await start(page, 'US:NVDA', '1D');
    await toStart(page);
    await page.waitForTimeout(400);
    t.ok(!(await page.isVisible(NOTE)), 'nothing is said of days');
    await page.close();
  });
}

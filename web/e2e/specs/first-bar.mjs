// The first bar the source has: the chart says so there, and which interval goes back further.
import { start } from '../chart.mjs';
import { openPage, PHONE, until } from '../lib.mjs';

/** Minutes end 341 bars back, as with a source that keeps few of them. `untold`: it says so only when asked for older ones. */
const short = async (page, { untold = false } = {}) => {
  await page.route('**/api/bars?*', async (route) => {
    const q = new URL(route.request().url()).searchParams;
    if (q.get('tf') !== '3m') return route.continue();
    const res = await route.fetch();
    const got = await res.json();
    if (q.get('before') || q.get('from')) for (const k of ['t', 'o', 'h', 'l', 'c', 'v']) got[k] = [];
    else for (const k of ['t', 'o', 'h', 'l', 'c', 'v']) got[k] = got[k].slice(-341);
    return route.fulfill({ response: res, json: { ...got, more: untold && !q.get('before') } });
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
    t.ok(/3m bars begin on 20\d\d-\d\d-\d\d: free sources only give a recent stretch/.test(text) && /Further back: 5m/.test(text), text);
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

  await t.step('it says whether the minutes are kept, and puts the symbol on the list', async () => {
    const page = await openPage(t);
    await short(page);
    const listed = (s) => page.evaluate((x) => window.__chartwick.store.get().watchlists.some((w) => w.sections.some((q) => q.symbols.some((y) => y.symbol === x))), s);
    await start(page, 'US:TEST', '3m');
    if (await listed('US:TEST')) throw new Error('the symbol of this test is on a list');
    await toStart(page);
    await page.waitForSelector(`${NOTE} button:has-text("Add to the watchlist")`);
    t.ok(/With TEST on a watchlist/.test(await page.innerText(NOTE)), 'what a watchlist would do');
    await t.shot(page, 'not-listed');
    await page.click(`${NOTE} button:has-text("Add to the watchlist")`);
    await page.waitForSelector(`${NOTE}:has-text("TEST is on a watchlist")`);
    t.equal([await listed('US:TEST'), await page.isVisible(`${NOTE} button:has-text("Add to the watchlist")`)], [true, false], 'added');
    await start(page, 'BTCUSDT', '3m');
    await toStart(page);
    await page.waitForSelector(NOTE);
    t.ok(/the source gives none before/.test(await page.innerText(NOTE)) && !/watchlist/.test(await page.innerText(NOTE)), 'a coin has all of its minutes at the source');
    await page.close();
  });

  await t.step('go to a date before the bars: a longer interval is offered and shows it', async () => {
    const page = await openPage(t);
    await short(page, { untold: true });
    await start(page, 'US:NVDA', '3m');
    const day = await page.evaluate(() => new Date((window.__chartwick.chart().data.bars[0].time - 4 * 86400) * 1000).toISOString().slice(0, 10));
    await page.evaluate(() => window.__chartwick.commands.run('chart.goTo'));
    await page.waitForSelector('.dialog input');
    await page.locator('.dialog input').first().fill(day);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.toast:has-text("3m bars do not go back that far")');
    await t.shot(page, 'goto-outside');
    await page.click('.toast button:has-text("Show in 5m")');
    await page.waitForFunction((d) => { const c = window.__chartwick.chart(); const r = c.visibleTimeRange(); return c.tf === '5m' && !c.loading && r && r.from <= Date.parse(d) / 1000 + 86400 && r.to >= Date.parse(d) / 1000; }, day);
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
    t.ok(/免费数据源只给最近一段/.test(await page.innerText(NOTE)), 'in Chinese');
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

import { start } from '../chart.mjs';
import { PHONE, ready } from '../lib.mjs';

export const serverArgs = ['-tick', '0'];

/** A chart whose data are behind the market, or lack the running session, says so. */
export default async function (t) {
  const feed = (symbol, delay, missing = '', source = 'Sina') =>
    fetch(`${t.server.url}/__fixture/feed`, { method: 'POST', body: JSON.stringify({ symbol, source, delay, missing }) }).then((r) => t.ok(r.ok, `feed: ${r.status}`));
  const late = '.shell .legend-late';
  const page = await t.open();

  await t.step('nothing is said of data that are on time', async () => {
    await feed('US:TEST', 0);
    await start(page, 'US:TEST', '5m');
    await page.waitForResponse((r) => r.url().includes('/api/symbol') && r.url().includes('tf='), { timeout: 3000 }).catch(() => undefined);
    t.ok(await page.locator(late).first().isHidden(), 'a label without a reason');
  });

  await t.step('minutes behind the market, with the source in use', async () => {
    await feed('US:AAPL', 36);
    await start(page, 'US:AAPL', '5m');
    await page.locator(`${late}:not([hidden])`).first().waitFor();
    t.equal(await page.locator(late).first().textContent(), '36 min late', 'the label');
    t.ok((await page.locator('.shell .legend-main .legend-meta').first().textContent()).includes('5m'), 'the line of the symbol');
    await page.locator(late).first().hover();
    await page.waitForTimeout(700);
    await t.shot(page, 'late');
  });

  await t.step("today's bar is missing; another symbol does not keep the label", async () => {
    await feed('US:MSFT', 0, 'today');
    await start(page, 'US:MSFT', '1D');
    await page.waitForFunction((s) => document.querySelector(s)?.textContent === "today's bar missing", late);
    await t.shot(page, 'missing');
    await start(page, 'US:TEST', '1D');
    await page.locator(late).first().waitFor({ state: 'hidden' });
  });

  await t.step('the details of the symbol say the same', async () => {
    await start(page, 'US:AAPL', '5m');
    await page.evaluate(() => window.__chartwick.commands.run('symbol.info', { chart: window.__chartwick.chart() }));
    await page.waitForFunction(() => /36/.test(document.querySelector('.info-list')?.textContent ?? ''));
    t.ok(/Sina/.test(await page.locator('.info-list').textContent()), 'the source');
    await t.shot(page, 'details');
    await page.keyboard.press('Escape');
  });

  await t.step('on a phone, in Chinese, in the light theme', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await feed('US:AAPL', 15, 'today', 'Naver');
    await start(phone, 'US:AAPL', '1D');
    await ready(phone);
    await phone.waitForFunction((s) => [...document.querySelectorAll(s)].some((e) => e.textContent === '延迟 15 分钟 · 缺少今日 K 线'), late);
    t.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'wider than the phone');
    await t.shot(phone, 'phone');
  });
}

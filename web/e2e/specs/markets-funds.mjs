import { run, serverHelpers } from '../checks-panels.mjs';

export const serverArgs = ['-tick', '0'];

const calm = (page) => page.waitForFunction(() => document.querySelector('.mk-grid:not(.busy) .mk-row, .mk-grid:not(.busy) .mk-tile'));
const open = async (page, market) => { await page.click(`.mk-market[data-market="${market}"]`); await page.waitForSelector(`.mk-market.active[data-market="${market}"]`); };

/** The performance of funds; the four hours of coins; no table of Hong Kong, China and Tokyo */
export default async function (t) {
  const page = await t.open();
  await serverHelpers(page);
  await run(page, 'markets.screener');
  await page.waitForSelector('.mk-market');
  t.equal(await page.locator('.mk-market').evaluateAll((all) => all.map((x) => x.dataset.market)), ['stocks', 'funds', 'coins', 'pairs', 'pools'], 'the markets');

  await t.step('the performance of funds, and four hours of coins', async () => {
    await open(page, 'funds');
    await calm(page);
    const [asked] = await Promise.all([page.waitForResponse((r) => r.url().includes('/funds?') && r.url().includes('perfM')), run(page, 'markets.columnSet', { set: 'performance' })]);
    t.equal(asked.status(), 200, 'the server has them');
    await page.waitForSelector('.mk-head [data-col="perfYtd"]');
    await run(page, 'markets.columnSet', { set: 'overview' });
    await open(page, 'coins');
    await calm(page);
    const got = await Promise.all([page.waitForResponse((r) => r.url().includes('/coins?')), run(page, 'markets.screen', { preset: 'weekUp' })]);
    t.equal(got[0].status(), 200);
    await page.waitForSelector('.mk-head [data-col="pct4h"]');
    await t.shot(page, 'coins');
  });
}

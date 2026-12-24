import { run } from '../chart.mjs';
import { PHONE, until } from '../lib.mjs';
import { clickItem, closeMenus, drawn, longPress, readLevel, readMenu, rightClick } from '../menus.mjs';

const NOW = Date.UTC(2026, 11, 16, 15, 30) / 1000;
export const serverArgs = ['-tick', '0', '-now', String(NOW)];

/** What a walk through the market pages, the portfolios and the statements found and what was repaired. */
export default async function (t) {
  const start = async (options) => {
    const page = await t.open(options);
    await page.clock.setFixedTime(new Date(NOW * 1000));
    return page;
  };
  const show = async (page, tab) => {
    await run(page, 'markets.view', { tab });
    await page.waitForSelector('.mk-page-body > *');
    await drawn(page);
  };
  const middle = async (page, sel) => {
    const b = await page.locator(sel).first().boundingBox();
    return { x: b.x + Math.min(b.width / 2, 200), y: b.y + b.height / 2 };
  };
  const labels = async (page, sel) => {
    await rightClick(page, await middle(page, sel));
    const list = (await readLevel(page, 0)).map((x) => x.label);
    await closeMenus(page);
    return list;
  };

  const page = await start();

  await t.step('a name in the bar and the room beside it have a menu, and all of its entries work', async () => {
    await show(page, 'movers');
    const open = async () => rightClick(page, await middle(page, '.mk-top [data-tab="yields"]'));
    const items = await readMenu(page, open);
    t.equal(items.slice(0, 1).map((x) => x.label), ['Open Yields'], 'the first entry');
    t.equal(items.at(-1).label, 'Back to the chart', 'the last entry');
    await clickItem(page, open, items[0]);
    await page.waitForSelector('.yld');
    const other = async () => rightClick(page, await middle(page, '.mk-top [data-tab="yields"]'));
    const all = await readMenu(page, other);
    t.equal(all.filter((x) => x.checked === 'true').map((x) => x.label), ['Yields'], 'the page that is open');
    await clickItem(page, other, all.find((x) => x.label === 'World'));
    await page.waitForSelector('.wd-scroll');
    await clickItem(page, async () => rightClick(page, await middle(page, '.mk-top [data-tab="world"]')), all.at(-1));
    await page.waitForSelector('.mk-page', { state: 'detached' });
  });

  await t.step('what lies above the pictures and the tables has their menu', async () => {
    for (const [tab, sel, want] of [
      ['economy', '.ec-title h2', 'Save as picture'],
      ['yields', '.yld-tile', 'Copy the values'],
      ['graphs', '.gr-tools', 'Export as CSV'],
      ['calendar', '.cal-week', 'Copy the list'],
      ['heatmap', '.heat-legend', 'Colour'],
      ['movers', '.mv-breadth', 'Load again'],
      ['portfolio', '.pf-empty h2', 'Import CSV…'],
    ]) {
      await show(page, tab);
      await page.waitForSelector(sel);
      const got = await labels(page, sel);
      t.ok(got.includes(want), `${tab}: no "${want}" in ${got}`);
    }
  });

  await t.step('the calendar follows the clock below the chart, on daily bars too', async () => {
    await show(page, 'calendar');
    await page.waitForSelector('.cal-row[data-id]');
    const first = () => page.locator('.cal-row[data-id] .time').first().textContent();
    const zone = (z) => run(page, 'chart.zone', { zone: z });
    const at = await page.evaluate(async (now) => (await (await fetch(`/api/calendar/economic?from=${now - 40000}&to=${now}`)).json()).events.filter((e) => e.level >= 2)[0].at, NOW);
    for (const [z, name] of [['Asia/Singapore', 'Singapore'], ['America/New_York', 'New York']]) {
      await zone(z);
      await until(page, (n) => document.querySelector('[data-pill="zone"]').textContent.includes(n), name);
      t.equal(await first(), new Date(at * 1000).toLocaleTimeString('en-GB', { timeZone: z, hour: '2-digit', minute: '2-digit' }), name);
    }
    await zone('exchange');
    await drawn(page);
    t.ok((await page.locator('[data-pill="zone"]').textContent()).includes('New York'), 'the exchange');
    await zone('local');
  });

  await t.step('a change of price in the table of the watchlist has the decimals of the price', async () => {
    await show(page, 'list');
    await page.waitForFunction(() => /\d/.test(document.querySelector('.wt-row[data-symbol="US:MSFT"] [data-col="chg"]')?.textContent ?? ''));
    const odd = await page.locator('.wt-row').evaluateAll((l) => l.map((r) => ['last', 'chg'].map((c) => r.querySelector(`[data-col="${c}"]`)?.textContent ?? '')).filter(([a, b]) => /\d/.test(b) && /\.\d/.test(a) && a.split('.')[1].length !== b.split('.')[1]?.length));
    t.equal(odd, [], 'price and change');
  });

  await t.step('the form of a transaction does not jump when a symbol is chosen', async () => {
    await show(page, 'portfolio');
    await page.click('.pf-empty .btn.primary');
    await page.fill('.dialog [data-field="name"]', 'Tour');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.pf-chips .on');
    await page.click('.pf-tabs [data-act="add"]');
    await page.waitForSelector('.pf-form');
    const high = (f) => page.locator(`.pf-form [data-field="${f}"]`).evaluate((e) => Math.round(e.getBoundingClientRect().height));
    t.equal(await high('symbol'), await high('date'), 'the height of both fields');
    await page.keyboard.press('Escape');
  });

  await t.step('at 1920 px the names and the state share a line, and three lists fill the overview', async () => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await show(page, 'start');
    await page.waitForFunction(() => document.querySelectorAll('.wd-start .mv-card').length === 3 && /\d/.test(document.querySelector('.mk-count').textContent));
    await drawn(page);
    const got = await page.evaluate(() => {
      const right = (s) => document.querySelector(s).getBoundingClientRect().right;
      return { bar: document.querySelector('.mk-top').offsetHeight, free: right('.wd-start .mv-cards') - Math.max(...Array.from(document.querySelectorAll('.wd-start .mv-card'), (e) => e.getBoundingClientRect().right)) };
    });
    t.ok(got.bar < 50 && got.free < 2, JSON.stringify(got));
    await t.shot(page, 'overview-wide');
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  await t.step('a date is typed the same way in every language', async () => {
    await show(page, 'yields');
    const curve = page.locator('[data-chart="curve"]');
    await curve.locator('.yld-table tbody tr').first().waitFor();
    const rows = await curve.locator('.yld-table tbody tr').count();
    await curve.locator('[data-act="date"]').fill('2025/7/3');
    await curve.locator('[data-act="date"]').press('Enter');
    await page.waitForFunction((n) => document.querySelectorAll('[data-chart="curve"] .yld-table tbody tr').length > n, rows);
    t.equal(await curve.locator('[data-act="date"]').inputValue(), '2025-07-03');
    await show(page, 'calendar');
    await page.fill('[data-act="date"]', '2026-9-10');
    await page.press('[data-act="date"]', 'Enter');
    await page.waitForFunction(() => /Sep 7/.test(document.querySelector('.cal-week').textContent));
    await t.shot(page, 'calendar-date');
  });

  await t.step('a premium that is being typed stays when the page is drawn again', async () => {
    await show(page, 'options');
    await page.click('.opt [data-view="payoff"]');
    await page.click('[data-add="call"]');
    const premium = page.locator('[data-leg="0"] [data-field="premium"]');
    await premium.waitFor();
    await premium.click();
    await premium.press('Control+a');
    await premium.pressSequentially('120.5');
    // Any change of the plan draws all of it.
    await page.evaluate(() => window.__chartwick.commands.run('options.leg.flip', { i: 0 }));
    await page.waitForSelector('[data-leg="0"] .opt-side.sell');
    t.equal(await premium.inputValue(), '120.5');
    await premium.press('Enter');
    await page.waitForSelector('[data-leg="0"] .opt-from[data-from="typed"]');
    t.equal(await premium.inputValue(), '120.5');
  });

  await t.step('on a phone, in Chinese: a finger on the bar', async () => {
    const p = await start({ viewport: PHONE, touch: true, lang: 'zh-CN' });
    await show(p, 'movers');
    await longPress(p, await middle(p, '.mk-top [data-tab="movers"]'));
    t.equal((await readLevel(p, 0)).map((x) => x.label), ['重新加载', '转到页面', '回到图表'], 'the menu');
    await t.shot(p, 'bar-phone');
    await closeMenus(p);
    await show(p, 'world');
    const edge = await p.waitForFunction(() => { const c = document.querySelectorAll('.wd-tr:not(.wd-th) .wd-cell.num')[2]; return c && c.getBoundingClientRect().right; });
    t.ok((await edge.jsonValue()) <= 390, 'the change in percent is on the screen');
    await t.shot(p, 'world-phone');
  });
}

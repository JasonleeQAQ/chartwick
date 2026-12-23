import { run, start, view } from '../chart.mjs';
import { PHONE, ready } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, longPress, menuOpen, readMenu, rightClick, spot } from '../menus.mjs';

// Tuesday, 10:30 in New York.
const NOW = Date.UTC(2026, 11, 22, 15, 30);
export const serverArgs = ['-tick', '0', '-now', String(NOW / 1000)];

const hours = (page) =>
  page.evaluate(() => {
    const f = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit' });
    return [...new Set(window.__chartwick.chart().data.bars.map((b) => f.format(b.srcFrom * 1000)))].sort();
  });
const symbolIs = (page, s) => page.waitForFunction((want) => window.__chartwick.chart().symbol === want && window.__chartwick.chart().data.length > 0 && window.__chartwick.chart().info?.symbol === want, s);
const status = (page, want) => page.waitForFunction((w) => window.__chartwick.chart().plugin('event-marks').status === w, want);
const rollsOf = (page) => page.evaluate(() => window.__chartwick.chart().plugin('event-marks').marks.flatMap((m) => m.events.map((e) => [e.kind, e.date, e.rows.map((r) => r.text)])));

/** Futures: regular or electronic session, front or next month, and the days of the roll. */
export default async function (t) {
  const page = await t.open();
  await page.clock.setFixedTime(new Date(NOW));
  await start(page, 'CME:NQ', '15m');
  const axis = async (p = page) => rightClick(p, await spot(p, 'chart.timeAxis'));

  await t.step('the electronic session is shaded, the regular one has only its own bars', async () => {
    const all = await hours(page);
    t.ok(all.includes('18:00') && all.includes('03:00') && !all.includes('17:00'), `electronic: ${all}`);
    await t.shot(page, 'electronic');
    const item = (await readMenu(page, axis)).find((x) => x.id === 'chart.session' && x.label.startsWith('Regular'));
    t.ok(item, 'not in the menu');
    await clickItem(page, axis, item);
    await page.waitForFunction(() => window.__chartwick.chart().session === 'rth');
    await ready(page);
    await page.waitForTimeout(500);
    const regular = await hours(page);
    t.equal([regular[0], regular.at(-1), regular.length], ['09:30', '16:00', 27], 'regular bars');
    await t.shot(page, 'regular');
    await run(page, 'chart.session.switch');
    await page.waitForFunction(() => window.__chartwick.chart().session === 'eth');
  });

  await t.step('rolls on the days', async () => {
    await run(page, 'chart.events.marks'); // off and on again: the switch works
    await run(page, 'chart.events.marks');
    await start(page, 'CME:NQ', '1D');
    await status(page, 'ok');
    t.equal((await rollsOf(page)).at(-1), ['roll', '2026-12-14', ['NQZ2026', 'NQH2027', '+250.5']], 'the last one');
    const p = await spot(page, 'chart.event');
    await page.mouse.click(p.x, p.y);
    await page.waitForSelector('.event-card');
    t.ok(/Contract roll/.test(await page.locator('.event-card').innerText()), 'popup');
    await t.shot(page, 'roll');
    await page.keyboard.press('Escape');
  });

  await t.step('the next month, and back by undo', async () => {
    const menu = await readMenu(page, axis);
    const months = menu.filter((x) => x.id === 'chart.month');
    t.equal(months.map((x) => x.label), ['Front month, continuous', 'Next month, continuous'], 'months');
    await clickItem(page, axis, months[1]);
    await symbolIs(page, 'CME:NQ2!');
    await ready(page);
    await page.waitForFunction(() => !document.body.innerText.includes('Loading NQ2!'));
    await status(page, 'ok');
    t.equal((await rollsOf(page)).at(-1)[2].slice(0, 2), ['NQH2027', 'NQM2027'], 'its rolls');
    await t.shot(page, 'next-month');
    await run(page, 'edit.undo');
    await symbolIs(page, 'CME:NQ');
  });

  await t.step('every item of the menu of a mark and of the axis', async () => {
    const marks = { read: () => window.__chartwick.chart().plugin('event-marks').shown().length, want: (_, was, now) => was > 0 && now === 0 };
    const checks = {
      'chart.event.details': { after: async (p) => { await p.waitForSelector('.event-card'); await p.keyboard.press('Escape'); } },
      'chart.event.goTo': { after: async (p) => { await p.waitForTimeout(400); t.ok((await view(p)).to > 0, 'moved'); } },
      'chart.events.marks': marks,
      'chart.events.rolls': marks,
      'chart.events.economic': { read: () => window.__chartwick.chart().settings.get().events.economic },
      'chart.events.news': { read: () => window.__chartwick.chart().settings.get().events.news },
    };
    const seen = { clicked: [], disabled: [], failures: [] };
    await clickEvery(t, page, 'mark', async () => rightClick(page, await spot(page, 'chart.event')), checks, seen, (x) => /^chart\.(event|events)\./.test(x.id));
    t.equal(seen.failures, [], 'failures');
    t.ok(seen.clicked.length >= 3, JSON.stringify(seen.clicked));
    t.ok(!(await readMenu(page, axis)).some((x) => /earnings|splits|dividends/.test(x.id)), 'no earnings for a future');
    await closeMenus(page);
  });

  await t.step('a stock and a micro contract have no months', async () => {
    for (const s of ['US:TEST', 'CME:MNQ']) {
      await start(page, s, '1D');
      await symbolIs(page, s);
      t.ok(!(await readMenu(page, axis)).some((x) => x.id === 'chart.month'), s);
    }
  });

  await t.step('on a phone, in Chinese', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await start(phone, 'CME:NQ', '15m');
    await longPress(phone, await spot(phone, 'chart.timeAxis', undefined, true));
    t.ok(await menuOpen(phone), 'long press');
    await t.shot(phone, 'phone-menu');
    await closeMenus(phone);
    await start(phone, 'CME:NQ', '1D');
    await status(phone, 'ok');
    t.ok((await view(phone)) !== null, 'chart');
    await t.shot(phone, 'phone-day');
  });
}

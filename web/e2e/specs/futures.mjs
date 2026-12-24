import { closeDialog, openSettings, run, setField, start, view } from '../chart.mjs';
import { PHONE, ready, until } from '../lib.mjs';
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

  await t.step('older bars without the jumps between months: off at first, said in the legend, drawings stay', async () => {
    await start(page, 'CME:NQ', '1D');
    const now = () => page.evaluate(() => {
      const c = window.__chartwick.chart();
      const at = (iso) => c.data.bars.find((b) => new Date(b.srcFrom * 1000).toISOString().startsWith(iso));
      return { adj: c.adj ?? '', before: at('2026-12-11')?.close, on: at('2026-12-14')?.close, last: c.data.last.close, summer: at('2026-08-03')?.close, legend: document.querySelector('.legend-main').textContent };
    });
    const is = async (adj) => { await page.waitForFunction((a) => (window.__chartwick.chart().adj ?? '') === a, adj); await ready(page); };
    const plain = await now();
    t.ok(plain.adj === '' && !plain.legend.includes('back-adjusted'), `on by itself: ${JSON.stringify(plain)}`);
    // A line of the owner's at the close before the roll.
    await page.evaluate((p) => { const c = window.__chartwick.chart(); const m = c.plugin('drawings'); m.add([{ ...m.blank('hline', 'main'), points: [{ t: c.data.last.time, p }] }]); }, plain.before);
    const drawn = () => page.evaluate(() => window.__chartwick.chart().plugin('drawings').list().map((d) => d.points.map((p) => [p.t, p.p])));
    const mine = await drawn();
    const button = page.locator('.statusbar [data-command="chart.backAdjust"]');
    for (const target of ['chart.timeAxis', 'chart.priceAxis']) {
      const open = async () => rightClick(page, await spot(page, target));
      const item = (await readMenu(page, open)).find((x) => x.id === 'chart.backAdjust');
      t.equal(item?.checked, 'false', `${target}: the entry, without a tick`);
      await clickItem(page, open, item);
      await is('back');
      await page.waitForFunction(() => document.querySelector('.legend-main')?.textContent.includes('back-adjusted'), null, { timeout: 5000 }).catch(() => {}); // written with the next frame
      const got = await now();
      t.equal([got.last, got.on], [plain.last, plain.on], 'prices of the month that trades now');
      t.ok(Math.abs(got.before - plain.before - 250.5) < 0.01, `the last day of the month before moved by ${got.before - plain.before}`);
      t.ok(Math.abs(got.summer - plain.summer - 501) < 0.01, `two rolls ago: ${got.summer - plain.summer}`);
      t.ok(got.legend.includes('back-adjusted'), `the legend does not say it: ${got.legend}`);
      t.ok((await button.getAttribute('class')).includes('active'), 'B-ADJ is not lit');
      t.equal(await drawn(), mine, 'the drawing');
      if (target === 'chart.timeAxis') await t.shot(page, 'back-adjusted');
      await run(page, 'edit.undo');
      await is('');
      t.equal((await now()).before, plain.before, 'undone');
    }
    await button.click();
    await is('back');
    // Its own menu, as every part of the bar has one.
    const own = async () => {
      const b = await button.boundingBox();
      return rightClick(page, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
    };
    const off = (await readMenu(page, own)).find((x) => x.id === 'chart.backAdjust');
    t.equal(off?.checked, 'true', 'the menu of the button');
    await clickItem(page, own, off);
    await is('');
    await button.click();
    await is('back');
    // Bars of hours go over where they jump; these have no jump, so at the close of that day.
    await page.evaluate(() => window.__chartwick.workspace.setInterval('1h'));
    await page.waitForFunction(() => window.__chartwick.chart().tf === '1h');
    await ready(page);
    const evening = (adj) => page.evaluate(async (a) => {
      const r = await (await fetch(`/api/bars?symbol=CME:NQ&tf=1h&from=${Date.UTC(2026, 11, 11, 20) / 1000}&to=${Date.UTC(2026, 11, 15, 3) / 1000}${a}`)).json();
      return r.t.map((x, i) => [x, r.c[i]]);
    }, adj);
    const [raw, back] = [await evening(''), await evening('&adj=back')];
    const close = Date.UTC(2026, 11, 14, 22) / 1000;
    t.ok(raw.some(([x]) => x < close) && raw.some(([x]) => x >= close), `hours of both months: ${JSON.stringify(raw)}`);
    t.equal(back.map(([x, c], i) => [x, Math.round((c - raw[i][1]) * 100) / 100]), raw.map(([x]) => [x, x < close ? 250.5 : 0]), 'how far each hour moved');
    // Another symbol is not touched, and has its own adjustment.
    await start(page, 'US:TEST', '1D');
    t.ok(await button.isHidden() && (await page.locator('.statusbar [data-command="chart.adj"]').getAttribute('class')).includes('active'), 'a stock');
    t.ok(!(await now()).legend.includes('back-adjusted'), 'the legend of a stock');
    await start(page, 'CME:NQ', '1D');
    await openSettings(page, 'symbol');
    await setField(page, 'series.back', false);
    await is('');
    await setField(page, 'series.back', true);
    await is('back');
    await t.shot(page, 'back-settings');
    await setField(page, 'series.back', false);
    await closeDialog(page);
    await is('');
    await page.evaluate(() => window.__chartwick.chart().plugin('drawings').list().length && window.__chartwick.commands.run('drawing.removeAll'));
  });

  await t.step('a stock and a micro contract have no months', async () => {
    for (const s of ['US:TEST', 'CME:MNQ']) {
      await start(page, s, '1D');
      await symbolIs(page, s);
      t.ok(!(await readMenu(page, axis)).some((x) => ['chart.month', 'chart.backAdjust'].includes(x.id)), s);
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
    const open = async () => longPress(phone, await spot(phone, 'chart.timeAxis', undefined, true));
    await clickItem(phone, open, (await readMenu(phone, open)).find((x) => x.id === 'chart.backAdjust'));
    await until(phone, () => window.__chartwick.chart().adj === 'back' && document.querySelector('.legend-main').textContent.includes('已换月回调'));
    await t.shot(phone, 'phone-day');
  });
}

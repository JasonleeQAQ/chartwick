import { closeDialog, openSettings, run, setField, start, view } from '../chart.mjs';
import { ready } from '../lib.mjs';

export const serverArgs = ['-tick', '0'];

const pad = (n) => String(n).padStart(2, '0');
/** The parts of a time in a zone, as the platform's own calendar has them. */
function parts(sec, zone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', weekday: 'short', year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(sec * 1000).map((x) => [x.type, x.value]));
  const month = pad(new Date(`${p.month} 1 2000`).getMonth() + 1);
  return { ...p, mon: p.month, month };
}
const DATES = {
  iso: (p) => `${p.year}-${p.month}-${p.day}`,
  dmy: (p) => `${p.day}/${p.month}/${p.year}`,
  mdy: (p) => `${p.month}/${p.day}/${p.year}`,
};
const long = (p) => `${p.weekday} ${p.day} ${p.mon} '${p.year.slice(2)}`;
const half = (p) => `${Number(p.hour) % 12 || 12}:${p.minute} ${Number(p.hour) < 12 ? 'AM' : 'PM'}`;

/** Time zone, clock, date formats, going to a date and to a range. */
export default async function (t) {
  const page = await t.open();
  await start(page, 'US:TEST', '30m');
  await run(page, 'panel.data');
  await page.waitForSelector('.readout-row');
  /** Date and time of the newest bar in the data window, and the label of the time axis. */
  const read = async () => {
    await page.mouse.move(5, 5);
    await page.waitForTimeout(80);
    return page.evaluate(() => {
      const c = window.__chartwick.chart();
      const row = (name) => Array.from(document.querySelectorAll('.readout-row')).find((r) => r.children[0].textContent === name)?.children[1].textContent;
      const ts = c.lwc.options();
      return { sec: c.data.last.srcFrom, date: row('Date'), time: row('Time'), axis: ts.localization.timeFormatter(c.data.axis.at(-1)), shift: c.data.axis.at(-1) - c.data.last.srcFrom };
    });
  };

  await t.step('time zones: the clock runs, the bars are labelled in it', async () => {
    const clock = () => page.locator('.status-btn.clock').textContent();
    for (const [label, zone] of [['Tokyo', 'Asia/Tokyo'], ['Kolkata', 'Asia/Kolkata'], ['Exchange', 'America/New_York'], ['UTC', 'UTC']]) {
      await page.click('.status-btn.clock');
      if (label === 'Tokyo') await t.shot(page, 'zones');
      await page.locator('.menu-pop .menu-item').filter({ hasText: label }).first().click();
      await page.waitForFunction((x) => document.querySelector('.status-btn.clock').textContent.includes(x), label);
      const p = parts(Date.now() / 1000, label === 'Exchange' ? await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone) : zone);
      const now = await clock();
      if (label !== 'Exchange') t.ok(now.startsWith(`${p.hour}:${p.minute}`) || p.second > '55', `${label}: the clock says ${now}, not ${p.hour}:${p.minute}`);
      await page.waitForFunction((was) => document.querySelector('.status-btn.clock').textContent !== was, now, { timeout: 2500 });
      const r = await read();
      const want = parts(r.sec, zone);
      t.equal([r.date, r.time, r.axis], [DATES.iso(want), `${want.hour}:${want.minute}`, `${DATES.iso(want)} ${want.hour}:${want.minute}`], `the newest bar in ${label}`);
      t.equal(new Date((r.sec + r.shift) * 1000).toISOString().slice(0, 16), `${DATES.iso(want)}T${want.hour}:${want.minute}`, `its place on the axis in ${label}`);
    }
    await run(page, 'edit.undo');
    await page.waitForFunction(() => document.querySelector('.status-btn.clock').textContent.includes('Exchange'));
  });

  await t.step('date formats, day of the week, 12 hours', async () => {
    for (const [style, f] of Object.entries({ ...DATES, long })) {
      for (const weekday of [false, true]) {
        await openSettings(page, 'scales');
        await setField(page, 'scales.date', style);
        await setField(page, 'scales.weekday', weekday);
        await setField(page, 'scales.hour12', weekday);
        await closeDialog(page);
        const r = await read();
        const p = parts(r.sec, 'America/New_York');
        const date = weekday && style !== 'long' ? `${p.weekday} ${f(p)}` : f(p);
        const time = weekday ? half(p) : `${p.hour}:${p.minute}`;
        t.equal([r.date, r.time, r.axis], [date, time, `${date} ${time}`], `${style}${weekday ? ' with weekday, 12 hours' : ''}`);
      }
    }
    const tick = await page.evaluate(() => window.__chartwick.chart().lwc.options().timeScale.tickMarkFormatter(Date.UTC(2026, 5, 3, 14, 30) / 1000, 3));
    t.equal(tick, '2:30 PM', 'a time on the axis');
    await t.shot(page, 'long-dates');
    await openSettings(page, 'scales');
    await setField(page, 'scales.date', 'iso');
    await setField(page, 'scales.weekday', false);
    await setField(page, 'scales.hour12', false);
    await closeDialog(page);
  });

  const inputs = () => page.locator('.dialog input.datetime:visible');
  await t.step('Alt+G goes to a date and time', async () => {
    const sec = await page.evaluate(() => { const l = window.__chartwick.chart().data.allSourceBars(); return l[Math.round(l.length / 3)].time; });
    const p = parts(sec, 'America/New_York');
    await page.keyboard.press('Alt+g');
    await inputs().fill(`${DATES.iso(p)}T${p.hour}:${p.minute}`);
    await t.shot(page, 'go-to-date');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.dialog', { state: 'detached' });
    await page.waitForFunction((s) => { const v = window.__chartwick.chart().visibleTimeRange(); return v.from < s && v.to > s; }, sec);
    await page.waitForTimeout(300);
    const at = await page.evaluate((s) => { const c = window.__chartwick.chart(); return c.time.timeToLogical(s); }, sec);
    const v = await view(page);
    t.ok(Math.abs(at - (v.from + v.to) / 2) < (v.to - v.from) * 0.1, `the bar is at ${at}, the middle of the view at ${(v.from + v.to) / 2}`);
    // Far back: on a daily chart, to bars that are not loaded yet.
    await start(page, 'US:TEST', '1D');
    const { n, first } = await view(page);
    const old = await page.evaluate(() => window.__chartwick.chart().data.allSourceBars()[0].time);
    t.ok(first >= old && n > 0);
    const before = new Date((old - 200 * 86400) * 1000).toISOString().slice(0, 10);
    await page.keyboard.press('Alt+g');
    const newest = await page.evaluate(() => new Date(window.__chartwick.chart().data.last.time * 1000).toISOString().slice(0, 10));
    t.equal(await inputs().inputValue(), newest, 'a date alone for daily bars, the newest and none in the room right of it');
    await inputs().fill(before);
    await page.locator('.dialog button[type="submit"]').click();
    await page.waitForFunction((s) => { const v2 = window.__chartwick.chart().visibleTimeRange(); return v2.from < s && v2.to > s; }, Date.parse(before) / 1000);
    await ready(page);
  });

  await t.step('a range of my own fills the chart; what cannot be is refused', async () => {
    const day = (back) => new Date(Date.now() - back * 86400e3).toISOString().slice(0, 10);
    const open = async () => {
      await page.locator('.range-buttons .icon-btn').click();
      await page.click('.dialog [data-tab="range"]');
    };
    await open();
    await inputs().first().fill(day(100));
    await inputs().last().fill(day(200));
    await page.locator('.dialog button[type="submit"]').click();
    await page.waitForSelector('.dialog .form-error:not([hidden])');
    await t.shot(page, 'range-refused');
    await inputs().last().fill(day(40));
    await page.locator('.dialog button[type="submit"]').click();
    await page.waitForSelector('.dialog', { state: 'detached' });
    await page.waitForTimeout(500);
    await ready(page);
    const v = await view(page);
    const off = (sec, date) => Math.abs(sec - Date.parse(date) / 1000) / 86400;
    t.ok(off(v.first, day(100)) < 5 && off(v.last, day(40)) < 5, `shown from ${new Date(v.first * 1000).toISOString()} to ${new Date(v.last * 1000).toISOString()}`);
    await open();
    await inputs().first().fill('1950-01-01');
    await inputs().last().fill('1950-06-01');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.toast');
    await ready(page);
    const w = await view(page);
    t.ok(w.from > -10 && w.from < 1 && w.to > 10, `before the history its beginning is shown: ${JSON.stringify(w)}`);
    await run(page, 'chart.latest');
    await page.waitForFunction(() => window.__chartwick.chart().atLatest);
  });
}

/** Releases of the economic calendar and headlines as marks on the chart, both off at first. */
import { colours } from '../chart.mjs';
import { chartChecks } from '../checks.mjs';
import { PHONE, ready, until } from '../lib.mjs';
import { clickEvery, clickItem, closeMenus, drawn, longPress, readMenu, rightClick, spot } from '../menus.mjs';

const NOW = Date.UTC(2026, 11, 16, 14, 0) / 1000;
export const serverArgs = ['-tick', '0', '-now', String(NOW)];

const run = (page, id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
const marks = (kind) => window.__chartwick.chart().plugin('event-marks').marks.flatMap((m) => m.events.filter((e) => e.kind === kind).map((e) => ({ id: e.id, at: m.at, title: e.title, rows: e.rows.map((r) => [r.label, r.text]), expected: Boolean(e.expected), n: e.data.length })));

export default async function calendarMarks(t) {
  t.expected.push(/409/);
  const start = async (options, symbol = 'US:TEST', tf = '1D') => {
    const page = await t.open(options);
    await page.clock.setFixedTime(new Date(NOW * 1000));
    await use(page, symbol, tf);
    return page;
  };
  const use = async (page, symbol, tf) => {
    await page.evaluate(([s, i]) => { window.__chartwick.workspace.setSymbol(s); window.__chartwick.workspace.setInterval(i); }, [symbol, tf]);
    await page.waitForFunction(([s, i]) => window.__chartwick.chart().symbol === s && window.__chartwick.chart().tf === i && window.__chartwick.chart().data.length > 50, [symbol, tf]);
    await ready(page);
  };
  /** Brings a mark into sight, not to the middle; gives its place on the screen. */
  const look = async (page, id, width = 45) => {
    const where = ([want, n, move]) => {
      const c = window.__chartwick.chart();
      const m = c.plugin('event-marks').marks.find((x) => x.events.some((e) => e.id === want));
      if (move) c.lwc.timeScale().setVisibleLogicalRange({ from: m.at - n * 0.7, to: m.at + n * 0.3 });
      const box = c.root.getBoundingClientRect();
      const r = c.panes.rect('main');
      return { x: box.left + r.left + c.time.logicalToX(m.at), y: box.top + r.top + r.height - 12 - m.events.findIndex((e) => e.id === want) * 18 };
    };
    await page.evaluate(where, [id, width, true]);
    await drawn(page);
    // New prices at the axis can still change its width.
    for (let last = null; ; await drawn(page)) {
      const now = await page.evaluate(where, [id, width, false]);
      if (last && last.x === now.x && last.y === now.y) return now;
      last = now;
    }
  };
  const page = await start();
  const asked = [];
  page.on('request', (r) => /calendar\/economic/.test(r.url()) && asked.push(new URL(r.url())));

  await t.step('off at first; the switch in the menu of the time axis brings the important ones of the country', async () => {
    await page.waitForTimeout(500);
    t.equal([asked.length, (await page.evaluate(marks, 'economic')).length], [0, 0], 'marks that nobody asked for');
    const open = async () => rightClick(page, await spot(page, 'chart.timeAxis'));
    const entry = (await readMenu(page, open)).find((x) => x.id === 'chart.events.economic');
    t.equal(entry.checked, 'false', 'the switch');
    await clickItem(page, open, entry);
    await page.waitForFunction((k) => window.__chartwick.chart().plugin('event-marks').marks.some((m) => m.events.some((e) => e.kind === k)), 'economic');
    t.equal(Object.fromEntries(asked[0].searchParams).country, 'US', 'the country');
    const got = await page.evaluate(marks, 'economic');
    // CPI and core CPI at the same minute are one mark, the jobs report another.
    t.ok(got.some((m) => m.n === 2 && m.title === 'United States · 2 figures' && m.rows.some(([l]) => l === 'Core CPI YoY')), JSON.stringify(got.slice(0, 3)));
    t.ok(got.some((m) => m.expected) && got.some((m) => !m.expected), 'none that is out, or none to come');
    const days = await page.evaluate(() => { const c = window.__chartwick.chart(); return c.plugin('event-marks').marks.flatMap((m) => m.events.filter((e) => e.kind === 'economic' && c.data.bars[m.at]).map((e) => [new Date(c.data.bars[m.at].srcFrom * 1000).toISOString().slice(0, 10), new Date(e.at * 1000).toISOString().slice(0, 10)])); });
    t.ok(days.length > 3 && days.every(([bar, day]) => bar >= day && Date.parse(bar) - Date.parse(day) < 4 * 86400e3), JSON.stringify(days));
  });

  await t.step('a line at each figure, and only those still to come', async () => {
    const past = (await page.evaluate(marks, 'economic')).filter((m) => !m.expected).at(-1);
    await look(page, past.id);
    await run(page, 'chart.events.economicLine');
    await page.evaluate(() => window.__chartwick.chart().settings.update({ events: { economicLineColor: '#ff00ff', economicLineStyle: 'solid' } }));
    await drawn(page);
    const bar = await page.evaluate((id) => window.__chartwick.chart().plugin('event-marks').marks.find((m) => m.events.some((e) => e.id === id)).at, past.id);
    const seen = await colours(page, [60, 150, 260].flatMap((y) => [-1, 0, 1].map((dx) => ({ bar, y, dx }))));
    t.ok(seen.filter(([r, g, b]) => r > 120 && b > 120 && g < 90).length >= 3, JSON.stringify(seen));
    await t.shot(page, 'line');
    await run(page, 'chart.events.economicNext');
    const left = await page.evaluate(marks, 'economic');
    t.ok(left.length > 0 && left.every((m) => m.expected), JSON.stringify(left.map((m) => m.expected)));
    await page.evaluate(() => window.__chartwick.chart().settings.update({ events: { economicNext: false, economicLine: false, economicLineColor: '', economicLineStyle: 'dashed' } }));
    await page.waitForFunction(() => window.__chartwick.chart().plugin('event-marks').marks.some((m) => m.events.some((e) => e.kind === 'economic' && !e.expected)));
  });

  await t.step('popup of a mark, and its menu: every entry', async () => {
    const cpi = (await page.evaluate(marks, 'economic')).filter((m) => !m.expected && m.rows.some(([l]) => l === 'CPI YoY')).at(-1);
    const p = await look(page, cpi.id);
    await page.mouse.click(p.x, p.y);
    await page.waitForSelector('.event-card');
    const text = await page.locator('.event-card').innerText();
    // In the zone of the clock below the chart: 08:30 in New York is 21:30 where the test's browser is.
    t.ok(/Dec 10 21:30/.test(text) && /2\.8% \/ 3\.1% \/ 2\.9%/.test(text), text);
    await t.shot(page, 'popup');
    await page.keyboard.press('Escape');
    const seen = { clicked: [], disabled: [], failures: [] };
    const at = (id) => async () => rightClick(page, await look(page, id));
    const reminders = async () => (await (await fetch('/api/alerts')).json()).alerts.filter((a) => a.conditions[0].left.type === 'time').map((a) => [a.id, a.name]);
    const checks = {
      ...chartChecks,
      'calendar.open': {
        after: async (p, item) => {
          await p.waitForSelector('.cal-row.found');
          await t.shot(p, `calendar-${item.label.length}`);
          await run(p, 'markets.close');
        },
      },
      'calendar.remind': {
        read: reminders,
        undo: false,
        after: async (p, _item, before) => {
          await p.evaluate(async (old) => { for (const a of (await (await fetch('/api/alerts')).json()).alerts) if (a.conditions[0].left.type === 'time' && !old.includes(a.id)) await fetch(`/api/alerts/${a.id}`, { method: 'DELETE' }); }, before.map(([id]) => id));
          await until(p, async (n) => (await (await fetch('/api/alerts')).json()).alerts.filter((a) => a.conditions[0].left.type === 'time').length === n, before.length);
        },
      },
    };
    await clickEvery(t, page, 'release that is out', at(cpi.id), checks, seen, (x) => /^(chart\.event\.|calendar\.)/.test(x.id));
    const next = (await page.evaluate(marks, 'economic')).find((m) => m.expected);
    await look(page, next.id);
    await t.shot(page, 'to-come');
    await clickEvery(t, page, 'release to come', at(next.id), checks, seen, (x) => /^(chart\.event\.|calendar\.)/.test(x.id));
    t.ok(seen.clicked.some((x) => x.includes('15 minutes before')), 'no reminder');
    t.equal(seen.failures, [], 'entries of the menus');
  });

  await t.step('within a day at their minute, in a week as one; for a currency pair both countries', async () => {
    await use(page, 'US:TEST', '1h');
    await page.waitForFunction(() => window.__chartwick.chart().plugin('event-marks').marks.some((m) => m.events.some((e) => e.kind === 'economic')));
    const hours = await page.evaluate(() => { const c = window.__chartwick.chart(); return c.plugin('event-marks').marks.flatMap((m) => m.events.filter((e) => e.kind === 'economic').map((e) => { const b = c.data.bars[m.at]; return b ? [b.srcFrom - e.at, c.data.bars[m.at - 1]?.srcFrom - e.at] : null; })).filter(Boolean); });
    // The bar it falls into, or the first one after it.
    t.ok(hours.length > 0 && hours.every(([bar, before]) => bar <= 0 ? bar > -3600 : before === undefined || before <= -3600), JSON.stringify(hours));
    await use(page, 'US:TEST', '1W');
    await page.waitForFunction(() => window.__chartwick.chart().plugin('event-marks').marks.some((m) => m.events.some((e) => e.kind === 'economic')));
    const weeks = await page.evaluate(marks, 'economic');
    t.equal(weeks.length, new Set(weeks.map((m) => m.at)).size, 'more than one on a bar');
    asked.length = 0;
    await use(page, 'FX:EURUSD', '1D');
    await until(page, () => true);
    for (let i = 0; i < 50 && asked.length === 0; i++) await page.waitForTimeout(100);
    t.equal(asked.find((u) => u.pathname.includes('economic'))?.searchParams.get('country'), 'EU,US', 'both countries');
  });

  await t.step('headlines: joined on a bar, links that leave nothing behind; off again', async () => {
    await use(page, 'US:AAPL', '1D');
    await run(page, 'chart.events.economic');
    await run(page, 'chart.events.news');
    await page.waitForFunction(() => window.__chartwick.chart().plugin('event-marks').marks.some((m) => m.events.some((e) => e.kind === 'news')));
    t.equal((await page.evaluate(marks, 'economic')).length, 0, 'the others are gone');
    const all = await page.evaluate(marks, 'news');
    const m = all.at(-1);
    const p = await look(page, m.id);
    await page.mouse.click(p.x, p.y);
    const link = page.locator('.event-card a').first();
    t.equal([await link.getAttribute('rel'), await link.getAttribute('target'), (await link.getAttribute('href')).startsWith('https://')], ['noopener noreferrer', '_blank', true], 'the link');
    await t.shot(page, 'news');
    await page.keyboard.press('Escape');
    await run(page, 'chart.events.news');
    await page.waitForFunction(() => !window.__chartwick.chart().plugin('event-marks').marks.some((x) => x.events.some((e) => e.kind === 'news')));
  });

  await t.step('phone, Chinese, light: by long press and by tap', async () => {
    // Two pages that store the same layout would undo each other's switches.
    await page.waitForTimeout(1500);
    await page.context().close();
    const phone = await start({ viewport: PHONE, touch: true, theme: 'light', lang: 'zh-CN' });
    await run(phone, 'chart.events.economic');
    await phone.waitForFunction(() => window.__chartwick.chart().plugin('event-marks').marks.some((m) => m.events.some((e) => e.kind === 'economic')));
    const next = (await phone.evaluate(marks, 'economic')).find((m) => m.expected);
    await longPress(phone, await look(phone, next.id, 20));
    await phone.waitForSelector('.menu-item');
    await t.shot(phone, 'phone-menu');
    await phone.locator('.menu-item', { hasText: '提醒我' }).click();
    await phone.locator('.menu-item', { hasText: '公布时' }).click();
    await until(phone, async () => (await (await fetch('/api/alerts')).json()).alerts.some((a) => a.conditions[0].left.type === 'time'));
    // Its bell stands above the mark, which still answers.
    await phone.waitForFunction(() => window.__chartwick.chart().plugin('alert-times').marks.length > 0);
    // The message that it is set lies over the marks for some seconds.
    await phone.locator('.toast .toast-head .icon-btn').tap();
    await phone.waitForSelector('.toast', { state: 'detached' });
    const p = await look(phone, next.id, 20);
    await phone.touchscreen.tap(p.x, p.y);
    await phone.waitForSelector('.event-card');
    t.ok(/未公布/.test(await phone.locator('.event-card').innerText()), 'the popup');
    await t.shot(phone, 'phone-popup');
    await closeMenus(phone);
  });
}

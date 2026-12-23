import { chartChecks } from '../checks.mjs';
import { PHONE, ready } from '../lib.mjs';
import { clickEvery, closeMenus, longPress, rightClick, spot } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const run = (page, id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);

async function start(page, symbol = 'US:TEST') {
  await page.evaluate((s) => { window.__chartwick.workspace.setSymbol(s); window.__chartwick.workspace.setInterval('1D'); }, symbol);
  await page.waitForTimeout(400);
  await ready(page);
}
const status = (page, want) => page.waitForFunction((w) => window.__chartwick.chart().plugin('event-marks').status === w, want);

export default async function (t) {
  // Two tabs store the same layout: the second gets a conflict and takes the newer one.
  t.expected.push(/409/);
  const page = await t.open();
  await start(page);
  const seen = { clicked: [], disabled: [], failures: [] };

  await t.step('marks, popup', async () => {
    await status(page, 'ok');
    const p = await spot(page, 'chart.event');
    await page.mouse.click(p.x, p.y);
    await page.waitForSelector('.event-card');
    await t.shot(page, 'popup');
    await page.keyboard.press('Escape');
  });

  await t.step('each kind of event: at its day, with its facts, those to come hollow', async () => {
    const all = await page.evaluate(async () => (await (await fetch('/api/events?symbol=US:TEST')).json()).events);
    const cards = {
      earnings: (e) => (e.expected ? ['Earnings', 'expected', e.date] : ['Earnings', e.date, e.period, String(Number(e.eps.toFixed(4))), String(Number(e.forecast.toFixed(4)))]),
      dividend: (e) => ['Dividend', e.date, '0.25 USD', e.declared, e.record, e.paid],
      split: (e) => ['Split', e.date, '4:1'],
    };
    const COLOUR = { earnings: [171, 71, 188], dividend: [41, 98, 255], split: [251, 140, 0] };
    const wanted = ['earnings', 'dividend', 'split'].flatMap((k) => [all.filter((e) => e.kind === k && !e.expected).at(-1), all.find((e) => e.kind === k && e.expected)]).filter(Boolean);
    t.equal(wanted.map((e) => [e.kind, Boolean(e.expected)]), [['earnings', false], ['earnings', true], ['dividend', false], ['split', false]], 'events of the fixture');
    for (const e of wanted) {
      const p = await page.evaluate(async ([kind, date]) => {
        const c = window.__chartwick.chart();
        const marks = c.plugin('event-marks');
        const find = () => marks.marks.find((m) => m.events.some((x) => x.kind === kind && x.date === date));
        const at = find()?.at;
        if (at === undefined) return null;
        c.lwc.timeScale().setVisibleLogicalRange({ from: at - 30, to: at + 10 });
        await new Promise((r) => setTimeout(r, 400));
        // Older bars may have come in meanwhile.
        // The picture first: drawing it can still change the width of the price axis.
        const picture = c.lwc.takeScreenshot(true, false);
        const shot = picture.getContext('2d');
        const m = find();
        const box = c.root.getBoundingClientRect();
        const r = c.panes.rect('main');
        const k = m.events.findIndex((x) => x.kind === kind);
        const [x, y] = [r.left + c.time.logicalToX(m.at), r.top + r.height - 12 - k * 18];
        const bar = c.data.bars[m.at];
        return { width: [picture.width, c.root.clientWidth], x: box.left + x, y: box.top + y, ring: Array.from({ length: 12 }, (_, i) => Array.from(shot.getImageData(Math.floor(x + 5.5 * Math.cos((i * Math.PI) / 6)), Math.floor(y + 5.5 * Math.sin((i * Math.PI) / 6)), 1, 1).data.slice(0, 3))), day: bar ? new Date(bar.srcFrom * 1000).toISOString().slice(0, 10) : null, ahead: m.at - c.data.length + 1 };
      }, [e.kind, e.date]);
      t.ok(p, `no mark for ${e.kind} ${e.date}`);
      if (e.expected) t.ok(p.ahead > 0, `an event to come stands ${p.ahead} bars after the last one`);
      else t.ok(p.day >= e.date && Date.parse(p.day) - Date.parse(e.date) < 4 * 86400e3, `${e.kind} of ${e.date} stands at ${p.day}`);
      // Between the letter and the edge.
      const inside = p.ring.filter((c) => c.every((v, i) => Math.abs(v - COLOUR[e.kind][i]) < 12)).length;
      t.ok(e.expected ? inside < 5 : inside > 7, `${e.kind} ${e.date} is ${e.expected ? 'filled' : 'hollow'}: ${JSON.stringify([p.width, p.ring])}`);
      await page.mouse.click(p.x, p.y);
      await page.waitForSelector('.event-card');
      const text = await page.locator('.event-card').innerText();
      for (const x of cards[e.kind](e)) t.ok(text.toLowerCase().includes(x.toLowerCase()), `${e.kind} ${e.date} does not say "${x}": ${text}`);
      await t.shot(page, `${e.kind}${e.expected ? '-expected' : ''}`);
      await page.keyboard.press('Escape');
      await page.waitForSelector('.event-card', { state: 'detached' });
    }
    await page.evaluate(() => window.__chartwick.commands.run('chart.reset'));
    await page.waitForFunction(() => window.__chartwick.chart().atLatest);
  });

  await t.step('menu of a mark', async () => {
    const open = async () => rightClick(page, await spot(page, 'chart.event'));
    await open();
    await t.shot(page, 'menu');
    await closeMenus(page);
    await clickEvery(t, page, 'chart.event', open, chartChecks, seen);
    t.equal(seen.failures, [], 'entries of the menu');
  });

  await t.step('a source that refuses', async () => {
    await start(page, 'US:NVDA');
    await status(page, 'unavailable');
    await rightClick(page, await spot(page, 'chart.empty'));
    await page.click('.menu-item[aria-haspopup="menu"]:has-text("Show on the chart")');
    await page.locator('.menu-item:has-text("Events on the chart")', { hasText: 'no event data' }).waitFor();
    await t.shot(page, 'no-data');
    await closeMenus(page);
    await start(page, 'BITSTAMP:BTCUSD');
    await status(page, 'none');
  });

  await t.step('sources that know less: the card and the menu say what is not there', async () => {
    await start(page, 'US:MSFT');
    await status(page, 'ok');
    const open = async (kind, has) => {
      const p = await page.evaluate(([k, key]) => {
        const c = window.__chartwick.chart();
        const m = c.plugin('event-marks').marks.filter((x) => x.events[0].kind === k && x.events[0].rows.some((r) => r.label === key)).at(-1);
        c.lwc.timeScale().setVisibleLogicalRange({ from: m.at - 40, to: m.at + 20 });
        const box = c.root.getBoundingClientRect();
        const r = c.panes.rect('main');
        return new Promise((done) => setTimeout(() => done({ x: box.left + r.left + c.time.logicalToX(m.at), y: box.top + r.top + r.height - 12 }), 400));
      }, [kind, has]);
      await page.mouse.click(p.x, p.y);
      await page.waitForSelector('.event-card');
      return page.locator('.event-card').innerText();
    };
    const year = await open('earnings', 'EPS, full year');
    t.ok(/no estimates/.test(year) && !/forecast/i.test(year), year);
    await t.shot(page, 'from-filings');
    await page.keyboard.press('Escape');
    const paid = await open('dividend', 'Amount');
    t.ok(/0\.25 USD/.test(paid) && /ex-date and amount only/.test(paid) && !/Payment/.test(paid), paid);
    await t.shot(page, 'from-factors');
    await page.keyboard.press('Escape');
    await rightClick(page, await spot(page, 'chart.empty'));
    await page.click('.menu-item[aria-haspopup="menu"]:has-text("Show on the chart")');
    await page.click('.menu-item[aria-haspopup="menu"]:has-text("Events on the chart")');
    await page.locator('.menu-item:has-text("Earnings")', { hasText: 'past only, no estimates' }).waitFor();
    await t.shot(page, 'menu-lacks');
    await closeMenus(page);
  });

  await t.step('phone, light, by long press', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true, theme: 'light' });
    await start(phone);
    await status(phone, 'ok');
    await phone.evaluate(() => window.__chartwick.commands.run('chart.pageLeft'));
    await phone.waitForTimeout(200);
    const p = await spot(phone, 'chart.event', undefined, true);
    await longPress(phone, p);
    await t.shot(phone, 'phone-menu');
    await phone.locator('.menu-item[data-item="chart.event.details"]').click();
    await phone.waitForSelector('.event-card');
    await t.shot(phone, 'phone-popup');
    await phone.keyboard.press('Escape');
    await phone.waitForSelector('.event-card', { state: 'detached' });
    const mark = await spot(phone, 'chart.event', undefined, true);
    await phone.touchscreen.tap(mark.x, mark.y);
    await phone.waitForSelector('.event-card');
  });
}

import { run, start } from '../chart.mjs';
import { PHONE, ready } from '../lib.mjs';

// Tuesday, 14:30 in New York.
const NOW = Date.UTC(2026, 11, 22, 19, 30);
export const serverArgs = ['-tick', '0', '-now', String(NOW / 1000)];

/** Volume by the direction of smaller bars: which ones, since when, and that it is an estimate. */
export default async function (t) {
  const page = await t.open();
  await page.clock.setFixedTime(new Date(NOW));
  await start(page, 'US:TEST', '1h');
  const add = (p, ids) => p.evaluate((list) => list.forEach((id) => window.__chartwick.commands.run('indicator.add', { id })), ids);
  const results = (p, n) =>
    p.waitForFunction((want) => {
      const m = window.__chartwick.chart().plugin('indicators');
      const all = (m?.list() ?? []).map((i) => m.raw(i.key)).filter(Boolean);
      return all.length === want && all.every((r) => r.lower) && all;
    }, n).then((h) => h.jsonValue());

  await t.step('the values are the sums of the minutes', async () => {
    await add(page, ['lib:up_down_volume', 'lib:volume_delta', 'lib:cvd']);
    const [split] = await results(page, 3);
    t.equal([split.lower.tf, split.lower.volume], ['1m', true], 'from');
    const at = split.t.at(-3);
    const bars = await page.evaluate(async (from) => (await fetch(`/api/bars?symbol=US:TEST&tf=1m&from=${from}&to=${from + 3599}`)).json(), at);
    let [up, down, last] = [0, 0, null];
    bars.t.forEach((sec, i) => {
      if (sec < at || sec >= at + 3600) return;
      const rose = bars.c[i] > bars.o[i] || (bars.c[i] === bars.o[i] && last !== null && bars.c[i] >= last);
      if (rose) up += bars.v[i];
      else down += bars.v[i];
      last = bars.c[i];
    });
    t.ok(up > 0 && down > 0, 'no minutes');
    t.equal(split.plots.map((p) => Math.round(p.values.at(-3))), [up, -down, up - down].map(Math.round), 'the third bar from the end');
    await page.waitForTimeout(500);
    t.ok(/est\. 1m/.test(await page.locator('.chart-cell, .layout, body').first().innerText()), 'the legend does not say so');
    await t.shot(page, 'three');
  });

  await t.step('the settings and the description say what it is', async () => {
    const key = await page.evaluate(() => window.__chartwick.chart().plugin('indicators').list()[0].key);
    const arg = (k) => ({ ids: [k] });
    await run(page, 'indicator.settings', arg(key));
    const note = page.locator('.settings-note');
    await note.waitFor();
    t.ok(/estimate from bars of 1 minute, since .*not the order flow/.test(await note.innerText()), await note.innerText());
    t.ok((await page.locator('.settings-pane select').first().innerText()).startsWith('Automatic'), 'the empty choice');
    await t.shot(page, 'settings');
    await page.keyboard.press('Escape');
    await run(page, 'indicator.about', arg(key));
    await page.waitForSelector('.about-dialog');
    t.ok(/Worked out from/.test(await page.locator('.about-dialog').innerText()), 'about');
    await t.shot(page, 'about');
    await page.keyboard.press('Escape');
  });

  await t.step('days are made of five minutes, back to where these begin', async () => {
    await start(page, 'US:TEST', '1D');
    await page.waitForFunction(() => { const c = window.__chartwick.chart(); const m = c.plugin('indicators'); return m.list().every((i) => m.raw(i.key)?.tf === '1D' && m.raw(i.key).lower?.tf === '5m'); });
    const [split] = await results(page, 3);
    const first = split.plots[0].values.findIndex((v) => v !== null);
    t.ok(first > 0 && split.t[first] >= split.lower.from - 86_400, `first value ${split.t[first]}, bars from ${split.lower.from}`);
    t.ok(split.plots[0].values.slice(0, first).every((v) => v === null), 'zeros before');
    await page.waitForTimeout(500);
    await t.shot(page, 'days');
  });

  await t.step('a page opens with the panes in another order than their indicators', async () => {
    const orders = () => page.evaluate(() => { const c = window.__chartwick.chart(); const m = c.plugin('indicators'); return [m.list().map((i) => m.paneOf(i.key)), c.panes.ids().filter((id) => id !== 'main')]; });
    await page.evaluate(() => { const c = window.__chartwick.chart(); c.panes.arrange(['main', ...c.plugin('indicators').list().map((i) => c.plugin('indicators').paneOf(i.key)).reverse()]); });
    const [list, panes] = await orders();
    t.equal(panes, list.slice().reverse(), 'arranged');
    await page.waitForTimeout(1500); // until it is stored
    await page.reload();
    await ready(page);
    t.equal((await orders())[1], panes, 'after a reload');
  });

  await t.step('without volume there is no value, and it says why', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await start(phone, 'CME:NQ2!', '1h');
    await phone.waitForFunction(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().every((i) => m.raw(i.key)?.symbol === 'CME:NQ2!'); });
    const all = await results(phone, 3); // those of the layout
    t.equal(all[0].lower.volume, false, 'volume');
    t.ok(all[0].plots.every((p) => p.values.every((v) => v === null)), 'values');
    await phone.waitForTimeout(500);
    await t.shot(phone, 'phone-none');
  });
}

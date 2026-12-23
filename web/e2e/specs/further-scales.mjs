import { run, start } from '../chart.mjs';
import { PHONE, ready, until } from '../lib.mjs';
import { closeMenus, drawn, longPress, readLevel, rightClick, spot } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const RIGHT = 'main@right2';
/** The further axes as they are painted now, with the range of each scale and whether it is automatic. */
const axes = (page) =>
  page.evaluate(() => {
    const c = window.__chartwick.chart();
    const box = c.root.getBoundingClientRect();
    return c.plugin('axes').strips.flatMap((s) => s.state()).map((x) => ({ ...x, left: x.left + box.left, top: x.top + box.top, range: c.scales.api(x.scale).getVisibleRange(), auto: c.scales.get(x.scale).auto !== false, mode: c.scales.get(x.scale).mode ?? 'normal' }));
  });
const one = async (page, scale) => (await axes(page)).find((x) => x.scale === scale);
/** Until the axes are these, and the chart has made room for them. */
const shown = (page, scales) =>
  until(page, (want) => {
    const c = window.__chartwick.chart();
    const strips = c.plugin('axes').strips;
    const now = strips.flatMap((s) => s.state()).map((x) => x.scale);
    return now.sort().join() === want.slice().sort().join() && strips.every((s) => s.state().length === 0 || !s.el.hidden);
  }, scales);
const middle = (x) => ({ x: x.left + x.width / 2, y: x.top + x.height / 2 });
const plot = (page) => page.evaluate(() => window.__chartwick.chart().lwc.timeScale().width());
const main = (page) => page.evaluate(() => { const r = window.__chartwick.chart().scales.api('main').getVisibleRange(); return [r.from, r.to]; });
const loaded = (page) => until(page, () => { const m = window.__chartwick.chart().plugin('compare'); return m.list().length > 0 && m.list().every((s) => m.view(s.key)?.last()); });
const drag = async (page, from, dy) => {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y + dy, { steps: 6 });
  await page.mouse.up();
  await drawn(page);
};
/** What stands on an axis against what the series on it says of the same heights. */
const wrong = (page, scale) =>
  page.evaluate((name) => {
    const c = window.__chartwick.chart();
    const x = c.plugin('axes').strips.flatMap((s) => s.state()).find((k) => k.scale === name);
    const s = c.scales.seriesOf(name);
    const mode = c.scales.get(name).mode ?? 'normal';
    const { from } = c.lwc.timeScale().getVisibleLogicalRange();
    const first = s.dataByIndex(Math.max(0, Math.floor(from)), 1);
    const base = first?.close ?? first?.value;
    const at = (y) => { const p = s.coordinateToPrice(y); return mode === 'percent' ? (p / base - 1) * 100 : mode === 'indexed' ? (p / base) * 100 : p; };
    return { n: x.ticks.length, off: x.ticks.filter((k) => Math.abs(parseFloat(k.text.replace(/[,%]/g, '')) - at(k.y)) > Math.max(0.011, Math.abs(at(k.y)) * 1e-3)).map((k) => [k.text, at(k.y)]) };
  }, scale);

/** More than one scale at the same edge of a chart. */
export default async function (t) {
  const page = await t.open();
  await start(page, 'US:TEST', '1D');
  const pin = async (target, id, name) => {
    await rightClick(page, await spot(page, target, id));
    await page.locator('.menu-item', { hasText: 'Pin to scale' }).click();
    await until(page, () => document.querySelectorAll('.menu-pop .menu').length === 2);
    const level = await readLevel(page, 1);
    await page.locator('.menu-pop .menu').nth(1).locator('.menu-item', { hasText: name }).click();
    return level.map((x) => `${x.checked === 'true' ? '✓ ' : ''}${x.label}`);
  };

  /** The currency stands on the chart's own scale only. */
  const unit = async (when) => {
    const [label, own, strip] = await page.evaluate(() => {
      const box = (e) => { const r = e?.getBoundingClientRect(); return r && r.width > 0 ? [r.left, r.right] : null; };
      const c = window.__chartwick.chart();
      const at = c.root.getBoundingClientRect().left + c.panes.rect('main').left + c.panes.rect('main').width;
      return [box(document.querySelector('.currency-label')), at, box(document.querySelector('.axes[data-side="right"]'))];
    });
    t.ok(label && strip && label[0] >= own && label[1] <= strip[0], `the currency ${when}: ${JSON.stringify([label, own, strip])}`);
  };

  await t.step('a compared symbol gets a scale of its own beside the one of the chart', async () => {
    await run(page, 'compare.add', { symbol: 'US:AAPL', where: 'same' });
    await loaded(page);
    const width = await plot(page);
    t.equal(await pin('compare', 'c1', 'New right scale'), ['✓ Scale of the pane', 'Left scale', 'New right scale', 'No scale'], 'the menu');
    await shown(page, [RIGHT]);
    await drawn(page);
    t.ok((await plot(page)) < width - 30, `room for it: ${width} → ${await plot(page)}`);
    const x = await one(page, RIGHT);
    const own = await page.evaluate(() => { const c = window.__chartwick.chart(); const r = c.panes.rect('main'); return c.root.getBoundingClientRect().left + r.left + r.width; });
    t.ok(x.left > own + 40 && x.left < own + 90, `it stands beside the other axis: ${x.left - own} px from the plot`);
    t.equal(await page.evaluate(() => window.__chartwick.chart().scales.get('main').mode ?? 'normal'), 'normal', 'the scale of the chart is one of prices again');
    const w = await wrong(page, RIGHT);
    t.ok(w.n >= 5 && w.off.length === 0, JSON.stringify(w));
    await unit('at first');
    await t.shot(page, 'one');
  });

  await t.step('its axis is dragged, and set back by a double click; the other stays', async () => {
    const before = await one(page, RIGHT);
    const others = await main(page);
    await drag(page, middle(before), 90);
    const after = await one(page, RIGHT);
    t.ok(after.range.to - after.range.from > (before.range.to - before.range.from) * 1.1, `${JSON.stringify(before.range)} → ${JSON.stringify(after.range)}`);
    t.equal([after.auto, await main(page)], [false, others], 'only this one');
    t.equal((await wrong(page, RIGHT)).off, [], 'the numbers');
    await page.mouse.dblclick(middle(after).x, middle(after).y);
    await until(page, (s) => window.__chartwick.chart().scales.get(s).auto !== false, RIGHT);
    await drawn(page);
    const back = await one(page, RIGHT);
    t.ok(Math.abs(back.range.to / before.range.to - 1) < 0.01, 'as it was');
  });

  await t.step('it has the menu of a price scale, for itself', async () => {
    const pick = async (name) => {
      await rightClick(page, middle(await one(page, RIGHT)));
      await page.locator('.menu-item', { hasText: name }).first().click();
      await drawn(page);
    };
    await rightClick(page, middle(await one(page, RIGHT)));
    const ids = (await readLevel(page, 0)).map((x) => x.id);
    t.equal(ids.filter((id) => /^(paper\.|alert\.|drawing\.place|chart\.currency)/.test(id)), [], 'nothing at a price that is one of another symbol');
    await t.shot(page, 'menu');
    await closeMenus(page);
    for (const [name, mode] of [['Percent', 'percent'], ['Indexed', 'indexed'], ['Logarithmic', 'log']]) {
      await pick(name);
      t.equal([(await one(page, RIGHT)).mode, await page.evaluate(() => window.__chartwick.chart().scales.get('main').mode ?? 'normal')], [mode, 'normal'], mode);
      const w = await wrong(page, RIGHT);
      t.ok(w.n >= 4 && w.off.length === 0, `${mode}: ${JSON.stringify(w)}`);
      if (mode === 'percent') t.ok((await one(page, RIGHT)).ticks.every((k) => k.text.endsWith('%')), 'in percent');
    }
    await pick('Invert');
    const { ticks } = await one(page, RIGHT);
    t.ok(parseFloat(ticks[0].text) < parseFloat(ticks.at(-1).text), 'upside down');
    for (let i = 0; i < 4; i++) await run(page, 'edit.undo');
    t.equal((await one(page, RIGHT)).mode, 'normal', 'undone');
  });

  await t.step('a third scale, one at the left, and two that share one', async () => {
    await run(page, 'compare.add', { symbol: 'US:NVDA', where: 'second' });
    await run(page, 'compare.add', { symbol: 'US:MSFT', where: 'same' });
    await loaded(page);
    t.equal(await pin('compare', 'c3', 'New left scale'), ['✓ Scale of the pane', 'Left scale', 'Right scale 2', 'New right scale', 'New left scale', 'No scale'], 'the menu');
    await shown(page, ['main@left2', RIGHT]);
    await t.shot(page, 'left');
    await pin('compare', 'c3', 'Right scale 2');
    await shown(page, [RIGHT]);
    t.equal(await page.evaluate(() => window.__chartwick.chart().scales.furthers().map((f) => f.names)), [['AAPL', 'MSFT']], 'both on it');
    await run(page, 'compare.remove', { ids: ['c3'] });
  });

  await t.step('an indicator, on the bars and in its own pane', async () => {
    await run(page, 'indicator.add', { id: 'lib:ema', name: 'EMA' });
    await run(page, 'indicator.add', { id: 'lib:rsi', name: 'RSI' });
    await until(page, () => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().length === 2 && m.list().every((i) => m.raw(i.key)); });
    const [ema, rsi] = await page.evaluate(() => window.__chartwick.chart().plugin('indicators').list().map((i) => i.key));
    await pin('indicator', ema, 'New right scale');
    await shown(page, [RIGHT, 'main@right3']);
    t.equal((await wrong(page, 'main@right3')).off, [], 'numbers of the average');
    await run(page, 'indicator.scale', { ids: [rsi], scale: 'none', axis: 'right2' });
    await shown(page, [RIGHT, `ind:${rsi}@right2`, 'main@right3']);
    await drawn(page);
    await t.shot(page, 'indicators');
    await run(page, 'indicator.settings', { ids: [ema], tab: 'style' });
    await page.locator('.dialog .settings-tabs [data-tab="style"]').click();
    t.equal(await page.locator('.dialog select').filter({ has: page.locator('option[value="none:right3"]') }).first().evaluate((el) => el.selectedOptions[0].textContent), 'Right scale 3', 'the form says it');
    await page.keyboard.press('Escape');
  });

  await t.step('a reload brings them back, and a picture has them', async () => {
    const before = (await axes(page)).map((x) => x.scale);
    await until(page, async () => (await (await fetch('/api/docs/layout?full=1')).text()).includes('"axis":"right3"'));
    await page.reload();
    await ready(page);
    await loaded(page);
    await shown(page, before);
    await unit('after the reload');
    const inks = await page.evaluate(async () => {
      const c = window.__chartwick.chart();
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const strip = document.querySelector('.axes[data-side="right"]');
      const canvas = strip.querySelector('canvas');
      const count = (g, x, y, w, h) => { const d = g.getImageData(x, y, w, h).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 300) n++; return n; };
      const shot = c.lwc.takeScreenshot(true, false);
      return { strip: count(canvas.getContext('2d'), 0, 0, canvas.width, canvas.height), without: count(shot.getContext('2d'), strip.offsetLeft + 2, 0, strip.offsetWidth - 2, strip.offsetHeight) };
    });
    t.ok(inks.strip > 300, `painted: ${JSON.stringify(inks)}`);
    const [file] = await Promise.all([page.waitForEvent('download'), run(page, 'chart.screenshot.save')]);
    t.save('picture.png', await (await import('node:fs/promises')).readFile(await file.path()));
  });

  await t.step('merged into one', async () => {
    await run(page, 'scale.merge', { side: 'right' });
    await shown(page, []);
    await drawn(page);
    t.equal(await page.evaluate(() => { const c = window.__chartwick.chart(); return [c.scales.several(), c.scales.widthOfFurther.right]; }), [false, 0], 'no room is kept');
    await run(page, 'edit.undo');
    await until(page, () => window.__chartwick.chart().scales.furthers().length === 3);
    await drawn(page);
    await unit('after the undo');
  });

  await t.step('on a phone, in Chinese and light', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await start(phone, 'US:TEST', '1D');
    // The layout of the wide screen: of its axes only as many as leave the chart room.
    await until(phone, () => window.__chartwick.chart().scales.furthers().length === 3);
    await drawn(phone);
    t.ok((await plot(phone)) > 200, `${await plot(phone)} px are left for the bars`);
    await t.shot(phone, 'phone-many');
    for (const id of ['compare.removeAll', 'indicator.removeAll']) await run(phone, id);
    await shown(phone, []);
    await run(phone, 'compare.add', { symbol: 'US:AAPL', where: 'same' });
    await loaded(phone);
    const [key] = await phone.evaluate(() => window.__chartwick.chart().plugin('compare').list().map((s) => s.key));
    await run(phone, 'compare.scale', { ids: [key], scale: 'none', axis: 'right2' });
    await shown(phone, [RIGHT]);
    await drawn(phone);
    await longPress(phone, middle(await one(phone, RIGHT)));
    await t.shot(phone, 'phone-menu');
    await closeMenus(phone);
    await t.shot(phone, 'phone');
  });
}

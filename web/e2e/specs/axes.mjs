import { openSettings, closeDialog, run, start, view } from '../chart.mjs';
import { PHONE, ready } from '../lib.mjs';
import { drawn, spot, touch } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const scale = (page) => page.evaluate(() => { const c = window.__chartwick.chart(); const r = c.scales.api().getVisibleRange(); return { from: r.from, to: r.to, high: r.to - r.from, auto: c.scales.get().auto !== false }; });
/** Client positions of the panes, the axes and the lines between panes. */
const places = (page) =>
  page.evaluate(() => {
    const c = window.__chartwick.chart();
    const box = c.root.getBoundingClientRect();
    const list = c.panes.rects().map((r) => ({ ...r, top: r.top + box.top, left: r.left + box.left }));
    const last = list.at(-1);
    return { panes: list, axis: list[0].left + list[0].width + 25, bottom: last.top + last.height + 12, gaps: list.slice(0, -1).map((r) => r.top + r.height) };
  });
const drag = async (page, from, to) => {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(120);
  await drawn(page);
};
const heights = async (page) => (await places(page)).panes.map((r) => Math.round(r.height));

export default async function (t) {
  const page = await t.open();
  await start(page, 'US:TEST', '1D');

  await t.step('price axis: a drag stretches it, a double click makes it automatic again', async () => {
    const at = await places(page);
    const a = await scale(page);
    await drag(page, { x: at.axis, y: 300 }, { x: at.axis, y: 420 });
    const b = await scale(page);
    t.ok(b.high > a.high * 1.2 && !b.auto, `dragged down: ${JSON.stringify([a, b])}`);
    await drag(page, { x: at.axis, y: 420 }, { x: at.axis, y: 260 });
    const c = await scale(page);
    t.ok(c.high < b.high * 0.8, `dragged up: ${JSON.stringify([b, c])}`);
    await t.shot(page, 'price-axis');
    // Free of the automatic scale the bars can be moved up and down.
    const p = await spot(page, 'chart.empty');
    await drag(page, p, { x: p.x, y: p.y + 80 });
    const d = await scale(page);
    t.ok(d.to > c.to && Math.abs(d.high - c.high) < c.high * 0.01, `moved up and down: ${JSON.stringify([c, d])}`);
    await page.mouse.dblclick(at.axis, 300);
    await page.waitForTimeout(120);
    const e = await scale(page);
    t.ok(e.auto && Math.abs(e.high - a.high) < a.high * 0.05, `double click: ${JSON.stringify([a, e])}`);
  });

  await t.step('time axis: a drag changes the width of the bars, a double click brings it back', async () => {
    const at = await places(page);
    const a = await view(page);
    // The newest bar stays; what is dragged goes with the pointer.
    await drag(page, { x: 500, y: at.bottom }, { x: 700, y: at.bottom });
    const b = await view(page);
    t.ok(b.spacing < a.spacing * 0.9, `dragged to the right: ${a.spacing} → ${b.spacing}`);
    await drag(page, { x: 800, y: at.bottom }, { x: 500, y: at.bottom });
    const c = await view(page);
    t.ok(c.spacing > b.spacing * 1.1, `dragged to the left: ${b.spacing} → ${c.spacing}`);
    await page.mouse.dblclick(600, at.bottom);
    await page.waitForTimeout(400);
    const d = await view(page);
    await page.mouse.dblclick(600, at.bottom);
    await page.waitForTimeout(400);
    t.ok(d.latest && d.spacing !== c.spacing && Math.abs((await view(page)).spacing - d.spacing) < 0.01, `double click: ${JSON.stringify([c, d])}`);
    await run(page, 'chart.reset');
  });

  await t.step('trackpad: sideways moves, two fingers zoom', async () => {
    const p = await spot(page, 'chart.empty');
    await page.mouse.move(p.x, p.y);
    const a = await view(page);
    await page.mouse.wheel(-240, 0);
    await page.waitForTimeout(150);
    const b = await view(page);
    t.ok(b.to < a.to - 2 && Math.abs(b.to - b.from - (a.to - a.from)) < 0.1, `sideways: ${JSON.stringify([a, b])}`);
    // A browser reports two fingers on a trackpad as a wheel with Ctrl held.
    await page.evaluate(([x, y]) => document.elementFromPoint(x, y).dispatchEvent(new WheelEvent('wheel', { deltaY: -30, ctrlKey: true, clientX: x, clientY: y, bubbles: true, cancelable: true })), [p.x, p.y]);
    await page.waitForTimeout(150);
    const c = await view(page);
    t.ok(c.to - c.from < b.to - b.from - 0.5, `two fingers: ${JSON.stringify([b, c])}`);
    await run(page, 'chart.reset');
  });

  await t.step('lines between panes: drag, reload, double click, Ctrl + double click', async () => {
    for (const [id, name] of [['lib:rsi', 'RSI'], ['lib:macd', 'MACD']]) await run(page, 'indicator.add', { id, name });
    await page.waitForFunction(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().length === 2 && m.list().every((i) => m.result(i.key)) && window.__chartwick.chart().panes.ids().length === 3; });
    await drawn(page);
    const a = await heights(page);
    const { gaps } = await places(page);
    await drag(page, { x: 600, y: gaps[0] }, { x: 600, y: gaps[0] - 120 });
    const b = await heights(page);
    t.ok(b[0] < a[0] - 90 && b[1] > a[1] + 90 && Math.abs(b[2] - a[2]) < 4, `first line: ${a} → ${b}`);
    await drag(page, { x: 600, y: (await places(page)).gaps[1] }, { x: 600, y: (await places(page)).gaps[1] - 60 });
    const c = await heights(page);
    t.ok(c[1] < b[1] - 40 && c[2] > b[2] + 40, `second line: ${b} → ${c}`);
    await t.shot(page, 'panes');
    await page.waitForTimeout(1300);
    await page.reload();
    await ready(page);
    await page.waitForFunction(() => window.__chartwick.chart().panes.ids().length === 3);
    await page.waitForTimeout(300);
    t.ok((await heights(page)).every((x, i) => Math.abs(x - c[i]) < 5), `after a reload: ${c} → ${await heights(page)}`);

    const ids = await page.evaluate(() => window.__chartwick.chart().panes.ids());
    const p = await spot(page, 'chart.pane', ids[1]);
    await page.mouse.dblclick(p.x, p.y);
    await page.waitForFunction((id) => window.__chartwick.chart().panes.maximisedPane === id, ids[1]);
    await drawn(page);
    t.equal((await heights(page)).length, 1, 'panes while one has all the room');
    await t.shot(page, 'pane-maximised');
    const big = await spot(page, 'chart.pane', ids[1]);
    await page.mouse.dblclick(big.x, big.y);
    await page.waitForFunction(() => window.__chartwick.chart().panes.maximisedPane === null);
    await drawn(page);
    const q = await spot(page, 'chart.pane', ids[1]);
    const twice = async (x, y) => {
      await page.keyboard.down('Control');
      await page.mouse.dblclick(x, y);
      await page.keyboard.up('Control');
      await page.waitForTimeout(150);
      await drawn(page);
    };
    await twice(q.x, q.y);
    const folded = await heights(page);
    t.ok(folded[1] < 40 && folded[0] > c[0], `folded: ${folded}`);
    await t.shot(page, 'pane-folded');
    const strip = (await places(page)).panes[1];
    await twice(strip.left + strip.width / 2, strip.top + strip.height / 2);
    t.ok((await heights(page))[1] > 80, `unfolded: ${await heights(page)}`);
  });

  await t.step('the ruler: Shift + click, click; its numbers are those of the bars', async () => {
    const at = await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const box = c.root.getBoundingClientRect();
      const r = c.panes.rect('main');
      const last = c.data.length - 1;
      const point = (bar, price) => ({ bar, x: box.left + r.left + c.lwc.timeScale().logicalToCoordinate(bar), y: box.top + r.top + c.panes.priceToY('main', price) });
      const [high, low] = [c.panes.yToPrice('main', r.height * 0.3), c.panes.yToPrice('main', r.height * 0.7)];
      // What is written on the canvases from now on.
      window.__written = [];
      const own = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function (s, ...rest) { window.__written.push(s); return own.call(this, s, ...rest); };
      return [point(last - 30, high), point(last - 10, low)];
    });
    await page.keyboard.down('Shift');
    await page.mouse.click(at[0].x, at[0].y);
    await page.keyboard.up('Shift');
    await page.mouse.move(at[1].x - 40, at[1].y - 20);
    await page.mouse.click(at[1].x, at[1].y);
    await drawn(page);
    const seen = await page.evaluate(() => { window.__written.length = 0; window.__chartwick.chart().plugin('drawings').redraw(); return new Promise((ok) => setTimeout(() => ok(window.__written), 200)); });
    const line = seen.find((s) => /^.[\d.]+ \(.[\d.]+%\) .\d+$/.test(s));
    t.ok(line, `no price line: ${seen.join(' | ')}`);
    const [diff, percent, ticks] = line.replaceAll('−', '-').match(/-?[\d.]+/g).map(Number);
    const want = await page.evaluate(([a, b]) => {
      const c = window.__chartwick.chart();
      const top = c.root.getBoundingClientRect().top + c.panes.rect('main').top;
      const [from, to] = [a, b].map((p) => c.panes.yToPrice('main', p.y - top));
      const bars = c.data.bars.slice(a.bar, b.bar + 1);
      return { from, diff: to - from, days: (bars.at(-1).time - bars[0].time) / 86_400, volume: bars.reduce((s, x) => s + x.volume, 0) };
    }, at);
    // The points are where the pointer was, to half a pixel.
    t.ok(Math.abs(diff - want.diff) < 0.3 && Math.abs(percent - (100 * diff) / want.from) < 0.05 && ticks === Math.round(diff * 100), `price line ${line}, wanted ${JSON.stringify(want)}`);
    t.ok(seen.includes(`20 bars, ${want.days}d`), `bars and days: ${seen.join(' | ')}, wanted ${want.days}`);
    const volume = seen.find((s) => s.startsWith('Vol'));
    t.ok(volume && Math.abs(parseFloat(volume.slice(4)) * 1e6 - want.volume) < want.volume * 0.01, `${volume}, wanted ${want.volume}`);
    await t.shot(page, 'ruler');
    await page.mouse.click(at[1].x - 200, at[1].y);
    await drawn(page);
    t.equal(await page.evaluate(() => { window.__written.length = 0; window.__chartwick.chart().plugin('drawings').redraw(); return new Promise((ok) => setTimeout(() => ok(window.__written.filter((s) => / bars, /.test(s))), 200)); }), [], 'the ruler after the next click');
  });

  await t.step('the buttons of a pane and of an indicator, one by one', async () => {
    const ids = await page.evaluate(() => window.__chartwick.chart().panes.ids());
    const order = () => page.evaluate(() => window.__chartwick.chart().panes.ids());
    const tool = async (pane, action) => {
      const r = (await places(page)).panes.find((x) => x.id === pane) ?? (await places(page)).panes[0];
      await page.mouse.move(r.left + r.width - 60, r.top + Math.min(14, r.height / 2));
      await page.mouse.move(r.left + r.width - 70, r.top + Math.min(14, r.height / 2));
      await page.click(`.legend[data-pane="${pane}"] .pane-tools [data-action="${action}"]`);
      await page.waitForTimeout(120);
      await drawn(page);
    };
    const names = await page.locator(`.legend[data-pane="${ids[1]}"] .pane-tools [data-action]`).evaluateAll((l) => l.map((e) => e.dataset.action));
    const does = {
      'pane.up': async () => { await tool(ids[1], 'pane.up'); t.equal((await order())[0], ids[1], 'moved up'); await run(page, 'edit.undo'); },
      'pane.down': async () => { await tool(ids[1], 'pane.down'); t.equal((await order())[2], ids[1], 'moved down'); await run(page, 'edit.undo'); },
      'pane.collapse': async () => { await tool(ids[1], 'pane.collapse'); t.ok((await heights(page))[1] < 40, 'not folded'); await tool(ids[1], 'pane.collapse'); t.ok((await heights(page))[1] > 60, 'not unfolded'); },
      'pane.maximise': async () => { await tool(ids[1], 'pane.maximise'); t.equal((await heights(page)).length, 1, 'panes'); await tool(ids[1], 'pane.maximise'); t.equal((await heights(page)).length, 3, 'panes again'); },
      'pane.remove': async () => { await tool(ids[1], 'pane.remove'); t.equal((await order()).length, 2, 'panes after closing one'); await run(page, 'edit.undo'); await page.waitForFunction(() => window.__chartwick.chart().panes.ids().length === 3); },
    };
    t.equal(names.filter((x) => !does[x]), [], 'buttons without a check');
    for (const x of names) {
      await does[x]();
      await page.waitForTimeout(150);
      t.equal(await order(), ids, `the panes after ${x}`);
    }

    await run(page, 'indicator.add', { id: 'lib:ema', name: 'EMA' });
    await page.waitForFunction(() => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().length === 3 && m.list().every((i) => m.result(i.key)); });
    const key = await page.evaluate(() => window.__chartwick.chart().plugin('indicators').list().at(-1).key);
    const row = page.locator(`.legend-row[data-row="${key}"]`);
    const press = async (action) => { await row.hover(); await row.locator(`[data-action="${action}"]`).click(); };
    const shown = () => page.evaluate((k) => window.__chartwick.chart().plugin('indicators').get(k)?.visible, key);
    await press('visible');
    await page.waitForFunction((k) => document.querySelector(`.legend-row[data-row="${k}"]`).classList.contains('off'), key);
    t.equal(await shown(), false, 'hidden');
    await press('visible');
    await page.waitForFunction((k) => !document.querySelector(`.legend-row[data-row="${k}"]`).classList.contains('off'), key);
    await press('settings');
    await page.waitForSelector('.dialog');
    await t.shot(page, 'indicator-settings');
    await page.keyboard.press('Escape');
    await press('source');
    await page.waitForFunction(() => window.__chartwick.pine()?.script.source.includes('indicator('));
    await page.evaluate(() => window.__chartwick.panels.close('bottom'));
    await press('more');
    await page.waitForSelector('.menu-pop .menu-item[data-item="indicator.remove"]');
    await page.keyboard.press('Escape');
    const all = await row.locator('[data-action]').evaluateAll((l) => l.map((e) => e.dataset.action));
    t.equal(all.sort(), ['more', 'remove', 'settings', 'source', 'visible'], 'buttons of an indicator');
    await press('remove');
    await row.waitFor({ state: 'detached' });
    await run(page, 'edit.undo');
    await row.waitFor();
  });

  await t.step('space on the right: at the newest bar at once, elsewhere the chart stays', async () => {
    const space = () => page.evaluate(() => { const c = window.__chartwick.chart(); return c.lwc.timeScale().getVisibleLogicalRange().to - c.data.length + 1; });
    await run(page, 'chart.latest');
    await page.waitForFunction(() => window.__chartwick.chart().atLatest);
    for (const bars of [25, 0, 10]) {
      await openSettings(page, 'scales');
      await page.locator('.dialog .form-row[data-key="scales.rightOffset"] input').fill(String(bars));
      await page.keyboard.press('Tab');
      await closeDialog(page);
      await drawn(page);
      t.ok(Math.abs((await space()) - bars) < 0.6, `${await space()} bars, not ${bars}`);
    }
  });

  await t.step('phone: one finger moves, two zoom, a held finger shows the values', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true });
    await start(phone, 'US:TEST', '1D');
    const p = await spot(phone, 'chart.empty', undefined, true);
    const a = await view(phone);
    await touch(phone, p, 20, async (send) => {
      for (let i = 1; i <= 10; i++) await send('touchMove', [{ x: p.x + i * 9, y: p.y, id: 1 }]);
    });
    await phone.waitForTimeout(700);
    const b = await view(phone);
    t.ok(b.to < a.to - 3, `one finger: ${JSON.stringify([a, b])}`);
    const { x, y } = { x: 180, y: p.y };
    const pair = (d) => [{ x: x - d, y, id: 1 }, { x: x + d, y, id: 2 }];
    await touch(phone, { x: x - 30, y }, 20, async (send) => {
      await send('touchStart', pair(30));
      for (let d = 35; d <= 110; d += 8) await send('touchMove', pair(d));
    });
    await phone.waitForTimeout(400);
    const c = await view(phone);
    t.ok(c.spacing > b.spacing * 1.5, `two fingers: ${b.spacing} → ${c.spacing}`);
    t.equal(await phone.locator('.menu-sheet').count(), 0, 'no menu by two fingers');
    let seen = null;
    await touch(phone, { x, y }, 20, async (send) => {
      await phone.waitForTimeout(330);
      for (let i = 1; i <= 8; i++) await send('touchMove', [{ x: x + i * 6, y: y + 20, id: 1 }]);
      await phone.waitForTimeout(100);
      seen = await phone.evaluate(() => window.__chartwick.chart().crosshair);
      await t.shot(phone, 'phone-crosshair');
    });
    const d = await view(phone);
    t.ok(seen && Math.abs(d.from - c.from) < 0.2, `held finger: ${JSON.stringify([seen, c, d])}`);
  });
}

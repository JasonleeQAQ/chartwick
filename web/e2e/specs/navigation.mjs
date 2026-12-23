import { PHONE, ready } from '../lib.mjs';
import { spot } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const run = (page, id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
const view = (page) =>
  page.evaluate(() => {
    const c = window.__chartwick.chart();
    const r = c.lwc.timeScale().getVisibleLogicalRange();
    const t = c.visibleTimeRange();
    return { from: r.from, to: r.to, tf: c.tf, days: (t.to - t.from) / 86400, mid: (t.from + t.to) / 2, latest: c.atLatest, n: c.data.length };
  });

async function start(page, tf = '1h') {
  await page.evaluate((x) => { window.__chartwick.workspace.setSymbol('US:TEST'); window.__chartwick.workspace.setInterval(x); }, tf);
  await page.waitForTimeout(400);
  await ready(page);
}

export default async function (t) {
  const page = await t.open();
  await start(page);

  await t.step('range buttons', async () => {
    // The fixture has 58 days of bars within a day.
    const want = { '1D': ['1m', 0, 2], '5D': ['5m', 4, 9], '1M': ['30m', 27, 36], '3M': ['1h', 57, 100], '6M': ['2h', 57, 195], YTD: ['1D', 340, 370], '1Y': ['1D', 360, 385], '5Y': ['1W', 1800, 1950], All: ['1M', 2000, 99999] };
    for (const [id, [tf, least, most]] of Object.entries(want)) {
      await page.click(`.range-buttons [data-command="chart.range.${id}"]`);
      await page.waitForFunction((x) => window.__chartwick.chart().tf === x, tf);
      await page.waitForTimeout(700);
      await ready(page);
      const v = await view(page);
      t.ok(v.days >= least && v.days <= most, `${id} shows ${v.days.toFixed(1)} days in ${v.tf}`);
      t.ok(v.latest, `${id} ends at the newest bar`);
      if (id === '1D' || id === '1Y') await t.shot(page, `range-${id}`);
    }
    await run(page, 'edit.undo');
    await page.waitForFunction(() => window.__chartwick.chart().tf === '1W');
  });

  await t.step('another interval stays at the same time', async () => {
    await start(page, '1D');
    // Thirty days around a date the fixture has 4h bars of.
    await page.evaluate(async () => {
      const c = window.__chartwick.chart();
      c.lwc.timeScale().setVisibleLogicalRange({ from: 300, to: 320 });
      await new Promise((r) => setTimeout(r, 300));
      await c.goTo(Date.UTC(2026, 10, 12) / 1000);
    });
    await page.waitForTimeout(300);
    await ready(page);
    const a = await view(page);
    await page.evaluate(() => window.__chartwick.workspace.setInterval('4h'));
    await page.waitForTimeout(900);
    await ready(page);
    const b = await view(page);
    t.ok(Math.abs(a.mid - b.mid) < 6 * 86400, `the middle moved by ${((b.mid - a.mid) / 86400).toFixed(1)} days`);
    await run(page, 'chart.latest');
    await page.waitForFunction(() => window.__chartwick.chart().atLatest);
    await page.evaluate(() => window.__chartwick.workspace.setInterval('1D'));
    await page.waitForTimeout(500);
    await ready(page);
    t.ok((await view(page)).latest, 'from the newest bar it stays at the newest bar');
  });

  await t.step('wheel: plain, Shift and Ctrl', async () => {
    await run(page, 'chart.reset');
    const box = await page.locator('.chart-canvas').first().boundingBox();
    const at = { x: box.x + 300, y: box.y + 300 };
    await page.mouse.move(at.x, at.y);
    const a = await view(page);
    await page.mouse.wheel(0, -300);
    await page.waitForTimeout(150);
    const b = await view(page);
    t.ok(Math.abs(a.to - b.to) < 0.5 && b.from > a.from + 1, `plain wheel keeps the right edge: ${JSON.stringify([a, b])}`);
    await page.keyboard.down('Shift');
    await page.mouse.wheel(0, -200);
    await page.keyboard.up('Shift');
    await page.waitForTimeout(150);
    const s = await view(page);
    t.ok(s.to < b.to - 1 && Math.abs(s.to - s.from - (b.to - b.from)) < 0.1, 'Shift + wheel scrolls');
    const bar = () => page.evaluate(([x, y]) => window.__chartwick.chart().pointer.locate(x, y).logical, [at.x, at.y]);
    const under = await bar();
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -200);
    await page.keyboard.up('Control');
    await page.waitForTimeout(150);
    const z = await view(page);
    t.ok(z.to - z.from < s.to - s.from - 1, 'Ctrl + wheel zooms');
    t.ok(Math.abs((await bar()) - under) < 0.3, 'the bar under the cursor stays there');
  });

  await t.step('buttons on the chart', async () => {
    await run(page, 'chart.reset');
    const box = await page.locator('.chart-canvas').first().boundingBox();
    await page.mouse.move(box.x + 200, box.y + 100);
    t.equal(await page.locator('.nav-buttons.near').count(), 0, 'far from the bottom they are hidden');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height - 90);
    await page.waitForSelector('.nav-buttons.near');
    const a = await view(page);
    await page.click('.nav-buttons [data-command="chart.zoomIn"]');
    await page.waitForTimeout(100);
    t.ok((await view(page)).from > a.from, 'zoom in');
    for (let i = 0; i < 20; i++) await page.click('.nav-buttons [data-command="chart.scrollLeft"]');
    await page.waitForSelector('.nav-latest:not([hidden])');
    await t.shot(page, 'buttons');
    await page.click('.nav-latest');
    await page.waitForSelector('.nav-latest', { state: 'hidden' });
  });

  await t.step('zoom into an area and back', async () => {
    let a = await view(page);
    // The scroll of the step before has to end first.
    for (let was = null; was !== a.to; ) {
      was = a.to;
      await page.waitForTimeout(200);
      a = await view(page);
    }
    await run(page, 'chart.zoomArea');
    const box = await page.locator('.chart-canvas').first().boundingBox();
    await page.mouse.move(box.x + 300, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x + 600, box.y + 400, { steps: 4 });
    await t.shot(page, 'zoom-area');
    await page.mouse.up();
    await page.waitForTimeout(150);
    const b = await view(page);
    t.ok(b.to - b.from < (a.to - a.from) / 2, 'fewer bars');
    await run(page, 'chart.zoomBack');
    await page.waitForTimeout(150);
    const c = await view(page);
    t.ok(Math.abs(c.from - a.from) < 0.5 && Math.abs(c.to - a.to) < 0.5, `back where it was: ${JSON.stringify([a, c])}`);
    t.equal(await page.evaluate(() => window.__chartwick.chart().scales.get().auto ?? true), true, 'automatic scale again');
  });

  await t.step('cursors', async () => {
    const p = await spot(page, 'chart.empty');
    for (const kind of ['dot', 'arrow', 'demo', 'magic', 'cross']) {
      await run(page, 'chart.cursor', { kind });
      await page.mouse.move(p.x + 4, p.y);
      await page.mouse.move(p.x, p.y);
      const css = await page.evaluate(() => window.__chartwick.chart().root.style.getPropertyValue('--cursor'));
      t.ok({ dot: /^url/, demo: /^url/, magic: /^url/, arrow: /^default/, cross: /^crosshair/ }[kind].test(css), `${kind}: ${css}`);
      const sparks = (some) => page.waitForFunction((want) => { const el = document.querySelector('.sparks'); if (!el) return false; const { data } = el.getContext('2d').getImageData(0, 0, el.width, el.height); return data.some((v) => v > 0) === want; }, some);
      if (kind === 'magic') {
        await page.waitForSelector('.sparks', { state: 'attached' });
        await page.mouse.move(p.x + 90, p.y + 50, { steps: 12 });
        await t.shot(page, 'magic');
        await sparks(true);
        // At rest nothing is left, and nothing is drawn.
        await sparks(false);
        await page.mouse.move(p.x, p.y);
      }
      if (kind !== 'demo') continue;
      await page.keyboard.down('Alt');
      await page.mouse.down();
      await page.mouse.move(p.x + 120, p.y + 60, { steps: 6 });
      const strokes = (n) => page.waitForFunction((want) => window.__chartwick.chart().plugin('drawings').ink.shapes('main').length === want, n);
      await strokes(1);
      await t.shot(page, 'demonstration');
      await page.mouse.up();
      await page.keyboard.up('Alt');
      await strokes(0);
    }
  });

  await t.step('extended hours in the status bar', async () => {
    await start(page, '15m');
    await page.click('[data-open="session"]');
    await page.locator('.menu-pop .menu-item').filter({ hasText: /xtended/ }).click();
    await page.waitForFunction(() => window.__chartwick.chart().session === 'eth' && document.querySelector('[data-open="session"]').textContent === 'ETH');
  });

  await t.step('phone', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true });
    await start(phone);
    await run(phone, 'chart.pageLeft');
    await phone.waitForSelector('.nav-latest:not([hidden])');
    await t.shot(phone, 'phone');
    await phone.tap('.nav-latest');
    await phone.waitForSelector('.nav-latest', { state: 'hidden' });
  });
}

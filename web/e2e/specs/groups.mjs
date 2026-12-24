import { run, start } from '../chart.mjs';
import { drawn, pick, readLevel, rightClick, spot } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const allReady = (page, n) =>
  page.waitForFunction((want) => { const w = window.__chartwick?.workspace; return w && w.count === want && w.all().length === want && w.all().every((c) => c.data.length > 0); }, n, { timeout: 30_000 });
const shown = (page) => page.evaluate(() => window.__chartwick.workspace.all().map((c) => `${c.symbol} ${c.tf}`));
const boxes = (page) => page.locator('.grid .cell').evaluateAll((l) => l.map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); }));

/** Charts that change together, dividers that move together, and the scales an indicator can have. */
export default async function (t) {
  const page = await t.open();
  await start(page, 'US:TEST', '1h');
  await run(page, 'layout.grid', { id: '4' });
  await allReady(page, 4);

  await t.step('two groups by colour', async () => {
    const join = async (cell, group) => {
      await page.evaluate((i) => window.__chartwick.workspace.setActive(i), cell);
      const b = await page.locator('.grid .cell').nth(cell).boundingBox();
      await rightClick(page, { x: b.x + b.width / 3, y: b.y + b.height - 60 });
      await pick(page, null, 'Group with the same symbol');
      await page.waitForSelector('[data-item="layout.group"]');
      if (cell === 0) await t.shot(page, 'menu');
      await page.click(`[data-item="layout.group"][aria-label="${group}"]`);
    };
    await join(0, 'Red');
    await join(2, 'Red');
    await join(1, 'Blue');
    await page.evaluate(() => { const w = window.__chartwick.workspace; w.setActive(2); w.setSymbol('US:AAPL'); w.setInterval('4h'); });
    await allReady(page, 4);
    t.equal(await shown(page), ['US:AAPL 4h', 'US:TEST 1h', 'US:AAPL 4h', 'US:TEST 1h'], 'the red ones');
    await page.evaluate(() => { const w = window.__chartwick.workspace; w.setActive(1); w.setSymbol('US:MSFT'); });
    await allReady(page, 4);
    // Who joins shows what the group shows.
    await join(3, 'Blue');
    await allReady(page, 4);
    t.equal(await shown(page), ['US:AAPL 4h', 'US:MSFT 1h', 'US:AAPL 4h', 'US:MSFT 1h'], 'after the fourth joined');
    // Joining took its symbol away: that is a step, with the group.
    await run(page, 'edit.undo');
    await allReady(page, 4);
    t.equal([(await shown(page))[3], await page.locator('.legend-mark:visible').count()], ['US:TEST 1h', 3], 'the fourth after undo');
    await run(page, 'edit.redo');
    await allReady(page, 4);
    t.equal([(await shown(page))[3], await page.locator('.legend-mark:visible').count()], ['US:MSFT 1h', 4], 'the fourth after redo');
    await t.shot(page, 'groups');
    t.equal(await page.locator('.legend-mark:visible').count(), 4, 'dots');
    await page.waitForTimeout(1300);
    await page.reload();
    await allReady(page, 4);
    t.equal(await page.evaluate(() => window.__chartwick.workspace.snapshot().charts.map((c) => c.group)), ['red', 'blue', 'red', 'blue'], 'groups after a reload');
    // The dot opens the groups at once.
    await page.locator('.legend-mark:visible').first().click();
    await page.click('[data-item="layout.group"]:has-text("No group")');
    t.equal(await page.locator('.legend-mark:visible').count(), 3, 'dots after one left');
    await page.evaluate(() => { const w = window.__chartwick.workspace; w.setActive(2); w.setSymbol('US:NVDA'); });
    await allReady(page, 4);
    t.ok((await shown(page))[0] === 'US:AAPL 4h', 'the chart that left has changed');
  });

  await t.step('dividers in one line: alone, and with Shift together', async () => {
    const at = await boxes(page);
    const lines = await page.locator('.grid .splitter').evaluateAll((l) => l.map((e, i) => { const r = e.getBoundingClientRect(); return { i, x: r.x + r.width / 2, y: r.y + r.height / 2, tall: r.height > r.width }; }));
    // The two halves of the line that is broken by the other one.
    const byDir = (tall) => lines.filter((l) => l.tall === tall);
    const pair = byDir(true).length === 2 ? byDir(true) : byDir(false);
    const [one] = pair;
    const move = async (shift) => {
      if (shift) await page.keyboard.down('Shift');
      await page.mouse.move(one.x, one.y);
      await page.mouse.down();
      await page.mouse.move(one.x + (one.tall ? 80 : 0), one.y + (one.tall ? 0 : 80), { steps: 6 });
      await page.mouse.up();
      if (shift) await page.keyboard.up('Shift');
      await drawn(page);
    };
    const changed = async () => (await boxes(page)).filter((b, i) => b.some((v, k) => Math.abs(v - at[i][k]) > 40)).length;
    await move(false);
    t.equal(await changed(), 2, 'charts another size after a plain drag');
    await page.mouse.dblclick(one.x + (one.tall ? 80 : 0), one.y + (one.tall ? 0 : 80));
    await drawn(page);
    t.equal(await changed(), 0, 'after the double click');
    await move(true);
    t.equal(await changed(), 4, 'charts another size after a drag with Shift');
    await t.shot(page, 'dividers');
    await page.keyboard.down('Shift');
    await page.mouse.dblclick(one.x + (one.tall ? 80 : 0), one.y + (one.tall ? 0 : 80));
    await page.keyboard.up('Shift');
    await drawn(page);
    t.equal(await changed(), 0, 'after the double click with Shift');
  });

  await t.step('the scale of an indicator: which one it is, a new one, none', async () => {
    await run(page, 'layout.grid', { id: '1' });
    await allReady(page, 1);
    await run(page, 'indicator.add', { id: 'lib:ema', name: 'EMA' });
    await page.waitForFunction(() => { const m = window.__chartwick.chart().plugin('indicators'); const [i] = m.list(); return i && m.raw(i.key); });
    const key = await page.evaluate(() => window.__chartwick.chart().plugin('indicators').list()[0].key);
    const open = async () => {
      await rightClick(page, await spot(page, 'indicator', key));
      const head = page.locator('.menu-item:has-text("Pin to scale")');
      const text = await head.locator('.menu-label').textContent();
      await head.click();
      await page.waitForSelector('[data-item="indicator.scale"]');
      return [text, ...(await readLevel(page, 1)).map((x) => `${x.checked === 'true' ? '✓ ' : ''}${x.label}`)];
    };
    t.equal(await open(), ['Pin to scale (now: Right scale)', '✓ Right scale', 'New left scale', 'New right scale', 'No scale (full height)'], 'at first');
    await t.shot(page, 'scales');
    await page.click('[data-item="indicator.scale"]:has-text("New left scale")');
    await page.waitForFunction(() => window.__chartwick.chart().scales.hasSecond() && window.__chartwick.chart().lwc.priceScale('left').width() > 0);
    t.equal(await open(), ['Pin to scale (now: Left scale)', 'Right scale', '✓ Left scale', 'New right scale', 'New left scale', 'No scale (full height)'], 'on the new scale');
    await page.click('[data-item="indicator.scale"]:has-text("Right scale")');
    await page.waitForFunction(() => !window.__chartwick.chart().scales.hasSecond());
  });
}

import { draw, drawings, plot, run, still } from './drawing.mjs';

const frames = (page) => page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(ok)))));

/** Something else changes the list (another tab, a hotkey) while a row is pressed or carried. */
export default async function (t) {
  const page = await t.open();
  await still(page);
  const r = await plot(page);
  for (const x of [0.2, 0.4, 0.6]) await draw(page, r, 'trendline', [x, 0.35, x + 0.1, 0.6]);
  const [a, b, c] = (await drawings(page)).map((d) => d.id);
  await page.evaluate((ids) => {
    const m = window.__chartwick.chart().plugin('drawings');
    m.group(ids);
    m.select([]);
  }, [a, b]);
  await run(page, 'panel.objects');
  await page.waitForSelector('.tree-row.group:visible');
  await frames(page);
  const g = await page.locator('.tree-row.group').getAttribute('data-object');
  const middle = async (id) => {
    const box = await page.locator(`.tree-row[data-object="${id}"]`).boundingBox();
    return [box.x + 60, box.y + box.height / 2];
  };
  const members = async () => (await drawings(page)).filter((d) => d.group === g).length;
  const change = async () => {
    await run(page, 'drawing.hide', { ids: [b] });
    await frames(page);
  };

  for (const when of ['pressed', 'carried']) {
    await t.step(`the list changes while a row is ${when}`, async () => {
      const [x, y] = await middle(c);
      const [gx, gy] = await middle(g);
      await page.mouse.move(x, y);
      await page.mouse.down();
      if (when === 'pressed') await change();
      await page.mouse.move(x, y - 12, { steps: 4 });
      if (when === 'carried') await change();
      await page.mouse.move(gx, gy, { steps: 6 });
      await page.mouse.up();
      await frames(page);
      t.equal(await members(), 3, 'dropped into the group');
      t.equal(await page.locator('.tree-row').count(), 5, 'and shown there');
      const eye = await page.locator(`.tree-row[data-object="${b}"]`).evaluate((e) => e.className);
      console.log(`    the hidden one: ${eye}`);
      await run(page, 'edit.undo');
      await frames(page);
      t.equal(await members(), 2, 'one undo');
    });
  }
  await run(page, 'drawing.removeAll');
}

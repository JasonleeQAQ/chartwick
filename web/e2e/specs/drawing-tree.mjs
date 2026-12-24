import { draw, drawings, plot, run, still } from './drawing.mjs';
import { everyEntry, fresh } from './drawing-menu.mjs';

const row = (page, id) => page.locator(`.tree-row[data-object="${id}"]`);

/** Every entry of the menus of the object tree: one drawing, a group, several lines, the empty part. */
export default async function (t) {
  const page = await t.open();
  await run(page, 'panel.objects');
  await page.waitForSelector('.tree-row');
  await page.waitForTimeout(400);
  const r = await plot(page);
  let ids = [];
  let group = '';
  const setUp = async () => {
    await fresh(page);
    if (!(await page.locator('.dock-right .tree:visible').count())) await run(page, 'panel.objects');
    await still(page);
    for (const x of [0.2, 0.4, 0.6]) await draw(page, r, 'trendline', [x, 0.35, x + 0.1, 0.6]);
    ids = (await drawings(page)).map((d) => d.id);
    await page.evaluate((x) => {
      const m = window.__chartwick.chart().plugin('drawings');
      m.group(x.slice(0, 2));
      m.select([]);
    }, ids);
    await page.waitForSelector('.tree-row.group');
    group = await page.locator('.tree-row.group').getAttribute('data-object');
  };
  const menuOf = async (id) => {
    await row(page, id).click({ button: 'right' });
    await page.waitForSelector('.context-menu .menu-item');
  };
  const show = (name, list) => console.log(`    ${name}: ${list.join(' | ')}`);

  await t.step('one drawing, in a group', async () => show('one', await everyEntry(t, page, { name: 'tree-one', shot: true, setUp, open: () => menuOf(ids[0]) })));
  await t.step('a group', async () => show('group', await everyEntry(t, page, { name: 'tree-group', shot: true, setUp, open: () => menuOf(group) })));
  await t.step('several lines', async () =>
    show('several', await everyEntry(t, page, {
      name: 'tree-several',
      shot: true,
      setUp,
      open: async () => {
        await row(page, ids[0]).click();
        await row(page, ids[2]).click({ modifiers: ['Control'] });
        await menuOf(ids[2]);
      },
    })));
  await t.step('the empty part', async () =>
    show('empty', await everyEntry(t, page, {
      name: 'tree-empty',
      setUp: async () => {
        await setUp();
        await page.evaluate((id) => window.__chartwick.commands.run('drawing.hide', { ids: [id] }), ids[2]);
        await run(page, 'drawing.copy', { ids: [ids[0]] });
      },
      open: async () => {
        const box = await page.locator('.dock-right .tree').boundingBox();
        await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.6, { button: 'right' });
        await page.waitForSelector('.context-menu .menu-item');
      },
    })));
  await t.step('a group in a group, collapse all', async () => {
    await setUp();
    await page.evaluate(([g, id]) => {
      const m = window.__chartwick.chart().plugin('drawings');
      m.group([id], [g]);
    }, [group, ids[2]]);
    await page.waitForFunction(() => document.querySelectorAll('.tree-row.group').length === 2);
    await t.shot(page, 'nested');
    const n = await page.locator('.tree-row').count();
    await page.locator('[data-tree="fold"]').click();
    await page.waitForFunction((x) => document.querySelectorAll('.tree-row').length < x, n);
  });
  await t.step('drawn over an indicator that is taken away: still in the tree, and from there back on the chart', async () => {
    await fresh(page);
    if (!(await page.locator('.dock-right .tree:visible').count())) await run(page, 'panel.objects');
    await run(page, 'indicator.add', { id: 'lib:rsi', name: 'RSI' });
    const pane = await page.waitForFunction(() => window.__chartwick.chart().panes.ids().find((x) => x !== 'main')).then((h) => h.jsonValue());
    await still(page);
    await draw(page, await plot(page, pane), 'trendline', [0.3, 0.3, 0.6, 0.7]);
    const [d] = await drawings(page);
    t.equal(d.pane, pane, 'it belongs to that pane');
    await run(page, 'indicator.removeAll');
    await page.waitForFunction(() => window.__chartwick.chart().panes.ids().length === 1);
    await page.waitForSelector('.tree-pane.closed .tree-row');
    await t.shot(page, 'closed-pane');
    await menuOf(d.id);
    await page.locator('.menu-item').filter({ hasText: 'Move to pane' }).click();
    await page.locator('.menu').nth(1).locator('.menu-item').first().click();
    await page.waitForFunction(() => window.__chartwick.chart().plugin('drawings').list()[0].pane === 'main');
    const heights = await page.evaluate(() => { const m = window.__chartwick.chart().plugin('drawings'); const ctx = m.context('main'); return m.list()[0].points.map((p) => ctx.y(p.p) / ctx.h); });
    t.ok(heights.every((y) => y > 0.2 && y < 0.8), `in sight on the chart (${heights})`);
    // The tree follows with the next frame.
    await page.waitForFunction(() => !document.querySelector('.tree-pane.closed') && document.querySelectorAll('.tree-row').length > 1);
    await run(page, 'drawing.removeAll');
  });
}

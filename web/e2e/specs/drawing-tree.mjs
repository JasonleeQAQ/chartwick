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
}

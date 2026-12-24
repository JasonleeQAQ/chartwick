/** Words of one's own at the levels of a retracement, and what a range shows and how far it goes. */
import { PHONE, until } from '../lib.mjs';
import { longPress } from '../menus.mjs';
import { draw, drawings, plot, run, still } from './drawing.mjs';

const style = async (page) => (await drawings(page))[0].style;
const texts = async (page) => Object.values((await drawings(page))[0].data?.texts ?? {});
const label = (page, name) => page.locator('.menu-item').filter({ has: page.locator(`.menu-label:text-is("${name}")`) }).first();
const ok = (page) => page.locator('.drawing-settings .btn', { hasText: 'OK' }).click();

/** On the screen: a place on the line of this level, where no other one is. */
const onLevel = (page, v, fx = 0.3) =>
  page.evaluate(([ratio, f]) => {
    const c = window.__chartwick.chart();
    const m = c.plugin('drawings');
    const ctx = m.context('main');
    const [a, b] = m.list()[0].points;
    const r = c.panes.rect('main');
    const root = c.root.getBoundingClientRect();
    const x = ctx.x(a.t) + (ctx.x(b.t) - ctx.x(a.t)) * f;
    return { x: root.left + r.left + x, y: root.top + r.top + ctx.y(b.p + (a.p - b.p) * ratio) };
  }, [v, fx]);
const rightClick = async (page, p) => {
  await page.mouse.move(p.x, p.y, { steps: 2 });
  await page.mouse.click(p.x, p.y, { button: 'right' });
  await page.waitForSelector('.context-menu .menu-item');
};

export default async function (t) {
  const page = await t.open();
  await still(page);
  const r = await plot(page);

  await t.step('right click on a level: its words; Tab goes to the next one', async () => {
    await draw(page, r, 'fib', [0.3, 0.25, 0.7, 0.8]);
    await page.keyboard.press('Escape');
    await rightClick(page, await onLevel(page, 0.5));
    await label(page, 'Text at this level').click();
    await page.waitForSelector('.draw-text-editor');
    await page.waitForFunction(() => document.activeElement?.classList.contains('draw-text-editor'));
    const box = await page.locator('.draw-text-editor').boundingBox();
    const level = await onLevel(page, 0.5);
    t.ok(Math.abs(box.y + box.height - level.y) < 30, `the field stands at the level (${box.y + box.height}, ${level.y})`);
    await page.keyboard.type('Half way');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Golden');
    await page.keyboard.press('Control+Enter');
    t.equal((await texts(page)).sort(), ['Golden', 'Half way'], 'two levels have words');
    await page.mouse.move(r.x + 5, r.y + r.h - 5);
    await t.shot(page, 'texts');
  });

  await t.step('a double click on the words writes on, one on the line opens the settings; one undo', async () => {
    const p = await onLevel(page, 0.5, 0.5);
    await page.mouse.dblclick(p.x, p.y - 9);
    await page.waitForSelector('.draw-text-editor');
    await page.waitForFunction(() => document.activeElement?.classList.contains('draw-text-editor'));
    t.equal(await page.inputValue('.draw-text-editor'), 'Half way', 'what is written there');
    await page.keyboard.type('!');
    await page.keyboard.press('Control+Enter');
    t.ok((await texts(page)).includes('Half way!'), 'written on');
    await run(page, 'edit.undo');
    t.ok((await texts(page)).includes('Half way'), 'one undo');
    const line = await onLevel(page, 0.236, 0.3);
    await page.mouse.dblclick(line.x, line.y);
    await page.waitForSelector('.drawing-settings');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.drawing-settings', { state: 'detached' });
  });

  await t.step('settings: words by level; no template and no new drawing takes them over', async () => {
    const [{ id }] = await drawings(page);
    await run(page, 'drawing.settings', { ids: [id], tab: 'text' });
    await page.waitForSelector('.drawing-settings [data-key^="own."] input');
    await t.shot(page, 'settings');
    await page.locator('.drawing-settings [data-key^="own."] input').first().fill('Low');
    await ok(page);
    t.equal((await texts(page)).sort(), ['Golden', 'Half way', 'Low'], 'a third');
    t.ok(!('texts' in (await style(page))), 'not in the style');
    await draw(page, r, 'fib', [0.75, 0.3, 0.9, 0.6]);
    t.equal((await drawings(page)).map((d) => Object.keys(d.data?.texts ?? {}).length), [3, 0], 'a new one has none');
    await run(page, 'drawing.removeAll');
  });

  await t.step('a range: which figures, and on to the edges', async () => {
    await draw(page, r, 'daterange', [0.35, 0.3, 0.55, 0.6]);
    const [{ id }] = await drawings(page);
    await run(page, 'drawing.settings', { ids: [id], tab: 'style' });
    await page.locator('.drawing-settings [data-key="style.statTime"] input[type=checkbox]').click();
    await page.locator('.drawing-settings [data-key="style.extendT"] input[type=checkbox]').click();
    await t.shot(page, 'range-settings');
    await ok(page);
    t.equal([(await style(page)).statTime, (await style(page)).extendT], [false, true], 'kept');
    await page.keyboard.press('Escape');
    // Above the box there is something of it now.
    const above = await page.evaluate(() => {
      const c = window.__chartwick.chart();
      const m = c.plugin('drawings');
      const ctx = m.context('main');
      const d = m.list()[0];
      return m.layer('main').hit({ x: ctx.x(d.points[0].t), y: Math.min(...d.points.map((p) => ctx.y(p.p))) - 40 }, false)?.d.id === d.id;
    });
    t.ok(above, 'its line goes on upwards');
    await t.shot(page, 'range');
    await run(page, 'drawing.removeAll');
  });

  await t.step('with a finger', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true });
    await until(phone, () => window.__chartwick.chart().plugin('drawings').list().length === 0);
    await still(phone);
    await phone.evaluate(() => {
      const c = window.__chartwick.chart();
      const m = c.plugin('drawings');
      const ctx = m.context('main');
      const n = c.data.length;
      m.add([{ ...m.blank('fib', 'main'), points: [{ t: c.data.bars[n - 40].time, p: ctx.p(ctx.h * 0.7) }, { t: c.data.bars[n - 8].time, p: ctx.p(ctx.h * 0.3) }] }]);
    });
    await longPress(phone, await onLevel(phone, 0.382, 0.4));
    await t.shot(phone, 'phone-menu');
    await label(phone, 'Text at this level').click();
    await phone.waitForSelector('.draw-text-editor');
    await phone.waitForFunction(() => document.activeElement?.classList.contains('draw-text-editor'));
    await phone.keyboard.type('Buy here');
    await t.shot(phone, 'phone-editor');
    await phone.keyboard.press('Control+Enter');
    t.equal(await texts(phone), ['Buy here'], 'written with a finger');
    await t.shot(phone, 'phone-text');
  });
}

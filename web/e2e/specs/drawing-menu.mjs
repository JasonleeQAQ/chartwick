import { PHONE } from '../lib.mjs';
import { draw, drawings, picture, plot, run, still } from './drawing.mjs';

/** Everything an entry could change, as text. */
export const fingerprint = (page) =>
  page.evaluate(async () => {
    const o = window.__chartwick;
    const c = o.chart();
    const m = c.plugin('drawings');
    return JSON.stringify({
      list: m.list().map(({ mod: _mod, ...d }) => d),
      groups: m.groups().length,
      selected: m.selected,
      hideAll: o.commands.get('drawing.hideAll').checked(),
      lockAll: o.commands.get('drawing.lockAll').checked(),
      clip: await navigator.clipboard.readText().catch(() => ''),
      view: c.lwc.timeScale().getVisibleLogicalRange(),
      windows: Array.from(document.querySelectorAll('.dialog, .draw-text-editor, .symbol-picker, .toast, .dock-right .tree, .tree-name, .dock-bottom .pine-text'), (e) => (e.offsetParent || e.className.includes('dialog') ? e.className : '')),
      hidden: c.settings.get(),
      prefs: localStorage.length,
      tool: o.commands.get('drawing.cursor').checked(),
    });
  });

/** Entries of the open menu, those of a submenu as [parent, child]. */
export async function entries(page, level = 0, above = []) {
  const own = await page.locator('.menu').nth(level).locator(':scope > .menu-item, :scope > .menu-row > .menu-item').evaluateAll((els) => els.map((e) => ({ label: e.querySelector('.menu-label').textContent, sub: e.getAttribute('aria-haspopup') === 'menu', off: e.disabled, on: e.getAttribute('aria-checked') === 'true' })));
  const out = [];
  for (const e of own) {
    const path = [...above, e.label];
    if (!e.sub) {
      out.push({ path, off: e.off, on: e.on });
      continue;
    }
    await item(page, level, e.label).click();
    await page.waitForFunction((n) => document.querySelectorAll('.menu').length === n, level + 2);
    out.push(...(await entries(page, level + 1, path)));
  }
  return out;
}
const PASTE = /^Paste (drawing|\d+ drawings)$/; // how many there are is said, and an entry before may have copied others
export const item = (page, level, label) =>
  page
    .locator('.menu')
    .nth(level)
    .locator('.menu-item')
    .filter({ has: PASTE.test(label) ? page.locator('.menu-label').filter({ hasText: PASTE }) : page.locator(`.menu-label:text-is("${label}")`) })
    .first();

/** Where the drawing can be hit, on the screen. */
export const spot = (page, id) =>
  page.evaluate((i) => {
    const c = window.__chartwick.chart();
    const m = c.plugin('drawings');
    const d = m.get(i);
    const layer = m.layer(d.pane);
    const r = c.panes.rect(d.pane);
    const root = c.root.getBoundingClientRect();
    for (let y = 50; y < r.height - 20; y += 3) {
      for (let x = 10; x < r.width - 60; x += 3) {
        const hit = layer.hit({ x, y }, false);
        if (hit?.d.id !== i || hit.handle || hit.fill) continue;
        const at = [root.left + r.left + x, root.top + r.top + y];
        // The legend lies over the chart and has a menu of its own.
        if (!document.elementFromPoint(...at)?.closest('.legend')) return at;
      }
    }
    return null;
  }, id);

export const closeAll = async (page) => {
  for (let i = 0; i < 6; i++) {
    const open = await page.evaluate(() => document.querySelectorAll('.dialog, .popover, .menu-sheet, .draw-text-editor, .tree-name').length);
    if (!open) break;
    await page.keyboard.press('Escape');
    await page.waitForTimeout(40);
  }
  await page.evaluate(() => document.querySelectorAll('.toast .icon-btn').forEach((b) => b.click()));
};

/** One radio group: choosing what is already chosen changes nothing. */
const idle = new Set(['No sync', 'All intervals', 'Solid', 'Reset to defaults', 'Use as default', '14']);

/** What an entry has to do to the drawings it was opened on: the drawing before, after (undefined: gone), and the number of all. */
const cells = (d) => d.data?.cells ?? Array(3).fill(Array(3).fill(''));
const EFFECTS = {
  Lock: (_, d) => d.locked === true,
  Hide: (_, d) => d.hidden === true,
  Remove: (_, d) => d === undefined,
  'Line style,Dashed': (_, d) => d.style.dash === 'dashed',
  'Line style,Dotted': (_, d) => d.style.dash === 'dotted',
  'Visibility on intervals,Current interval only': (_, d) => Boolean(d.visibility),
  'Visibility on intervals,Current interval and above': (_, d) => Boolean(d.visibility),
  'Visibility on intervals,Current interval and below': (_, d) => Boolean(d.visibility),
  'Sync,Sync in layout': (_, d) => d.sync === 'layout',
  'Sync in layout': (_, d) => d.sync === 'layout',
  'Sync globally': (_, d) => d.sync === 'global',
  'Extend left': (a, d) => Boolean(d.style.extendL) !== Boolean(a.style.extendL),
  'Extend right': (a, d) => Boolean(d.style.extendR) !== Boolean(a.style.extendR),
  'Insert row above': (_, d) => cells(d).length === 4 && cells(d)[0].length === 3,
  'Insert row below': (_, d) => cells(d).length === 4 && cells(d)[0].length === 3,
  'Insert column left': (_, d) => cells(d).length === 3 && cells(d).every((r) => r.length === 4) && d.data.widths.length === 4,
  'Insert column right': (_, d) => cells(d).length === 3 && cells(d).every((r) => r.length === 4) && d.data.widths.length === 4,
  'Remove row': (_, d) => cells(d).length === 2 && cells(d)[0].length === 3,
  'Remove column': (_, d) => cells(d).length === 3 && cells(d).every((r) => r.length === 2) && d.data.widths.length === 2,
};
const effectOf = (path) => (path.at(-2) === 'Font size' ? (_, d) => d.style.fontSize === Number(path.at(-1)) : (EFFECTS[path.join()] ?? EFFECTS[path.at(-1)]));

/**
 * Opens the menu once for its entries, then clicks each of them on a fresh drawing and looks for a change.
 * `done`: entries clicked before, on something else. `ids`: the drawings the menu is about.
 */
export async function everyEntry(t, page, { name, setUp, open, shot, done = new Set(), ids }) {
  await setUp();
  await open();
  const list = await entries(page);
  if (shot) await t.shot(page, `menu-${name}`);
  const names = list.map((e) => e.path.join(' › '));
  t.equal(names.filter((x, i) => names.indexOf(x) !== i), [], `no entry of ${name} is there twice`);
  for (const e of list) {
    if (e.off || done.has(e.path.join())) continue;
    done.add(e.path.join());
    await setUp();
    const before = await fingerprint(page);
    await open();
    const opened = await fingerprint(page);
    // The picture is asked for with the system's own window.
    const chooser = e.path.at(-1) === 'Replace picture…' ? page.waitForEvent('filechooser') : null;
    for (const [level, label] of e.path.entries()) await item(page, level, label).click();
    if (chooser) {
      await (await chooser).setFiles({ ...(await picture(page)), name: 'other.png' });
      await page.waitForTimeout(400);
      continue;
    }
    // The editor is fetched first; it must not open while the next drawing is made.
    if (e.path.at(-1) === 'Open as a Pine script') await page.waitForFunction(() => window.__chartwick.pine()?.script.source.includes('anchor = input.time('));
    // A window may be loaded first: its entry has until then. What changes nothing gets a moment to do so all the same.
    const nothing = e.on || idle.has(e.path.at(-1));
    const end = Date.now() + (nothing ? 60 : 8000);
    let after = await fingerprint(page);
    while ((after === before || after === opened) && Date.now() < end) {
      await page.waitForTimeout(20);
      after = await fingerprint(page);
    }
    t.ok((after !== before && after !== opened) || nothing, `"${e.path.join(' › ')}" of ${name} does something`);
    const effect = ids && !nothing && effectOf(e.path);
    if (!effect) continue;
    const [was, is] = [before, after].map((x) => JSON.parse(x).list);
    for (const id of ids()) t.ok(effect(was.find((d) => d.id === id), is.find((d) => d.id === id)), `"${e.path.join(' › ')}" of ${name} did something else: ${JSON.stringify(is.find((d) => d.id === id))}`);
  }
  await closeAll(page);
  return names;
}

/** An empty chart as it was at first. */
export async function fresh(page) {
  await closeAll(page);
  await page.evaluate(() => {
    const o = window.__chartwick;
    for (const id of ['drawing.hideAll', 'drawing.lockAll']) if (o.commands.get(id).checked()) o.commands.run(id);
  });
  // Open already, "Object tree…" would have nothing to do.
  if (await page.locator('.dock-right .tree:visible').count()) await run(page, 'panel.objects');
  await page.evaluate(() => window.__chartwick.panels.close('bottom'));
  await run(page, 'chart.reset');
  // "Set the anchor again" waits for a click.
  await run(page, 'drawing.cursor');
  await run(page, 'drawing.removeAll');
  await closeAll(page);
  await still(page);
  // Copied something else before, so that copying shows.
  await page.evaluate(() => navigator.clipboard.writeText('-'));
}

export default async function (t) {
  const page = await t.open();
  const r = await plot(page);

  const seen = {};
  /** Entries every drawing has are clicked on the first tool that shows them. */
  const done = new Set();
  const kinds = process.env.KINDS?.split(',') ?? ['trendline', 'hline', 'channel', 'pitchfork', 'fib', 'gannbox', 'elliott5', 'rectangle', 'polyline', 'long', 'text', 'note', 'table', 'image', 'daterange', 'brush', 'barspattern', 'ghostfeed', 'avwap', 'vpfixed', 'vpanchored', 'icon'];
  for (const tool of kinds) {
    await t.step(`right click: ${tool}`, async () => {
      let id = '';
      seen[tool] = await everyEntry(t, page, {
        name: tool,
        done,
        ids: () => [id],
        shot: ['trendline', 'long', 'fib'].includes(tool),
        setUp: async () => {
          await fresh(page);
          await draw(page, r, tool, [0.35, 0.35, 0.55, 0.6], 'Hello');
          await page.keyboard.press('Escape');
          id = (await drawings(page))[0].id;
        },
        open: async () => {
          await still(page);
          const p = await spot(page, id);
          t.ok(p, `${tool} can be hit`);
          await page.mouse.move(p[0], p[1]);
          await page.mouse.click(p[0], p[1], { button: 'right' });
          await page.waitForSelector('.context-menu .menu-item');
        },
      });
    });
  }
  console.log(Object.entries(seen).map(([k, v]) => `    ${k}: ${v.join(' | ')}`).join('\n'));

  await t.step('right click on one of several', async () => {
    let ids = [];
    const names = await everyEntry(t, page, {
      name: 'multi',
      shot: true,
      ids: () => ids.slice(0, 2),
      setUp: async () => {
        await fresh(page);
        await draw(page, r, 'trendline', [0.35, 0.35, 0.45, 0.6]);
        await draw(page, r, 'trendline', [0.5, 0.35, 0.6, 0.6]);
        await draw(page, r, 'rectangle', [0.7, 0.35, 0.8, 0.6]);
        ids = (await drawings(page)).map((d) => d.id);
        await page.evaluate((x) => window.__chartwick.chart().plugin('drawings').select(x), ids.slice(0, 2));
      },
      open: async () => {
        await still(page);
        const p = await spot(page, ids[0]);
        await page.mouse.click(p[0], p[1], { button: 'right' });
        await page.waitForSelector('.context-menu .menu-item');
      },
    });
    console.log(`    multi: ${names.join(' | ')}`);
  });

  await t.step('long press on a phone', async () => {
    const phone = await t.open({ viewport: PHONE, touch: true });
    const pr = await plot(phone);
    // Those of the other window may come later and lie above it.
    const id = await phone.evaluate(() => {
      const c = window.__chartwick.chart();
      const m = c.plugin('drawings');
      const d = { ...m.blank('hline', 'main'), points: [{ t: c.data.last.time, p: m.context('main').p(m.context('main').h / 2) }] };
      m.add([d]);
      return d.id;
    });
    const [x, y] = [pr.x + pr.w * 0.4, pr.y + pr.h / 2];
    const cdp = await phone.context().newCDPSession(phone);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await phone.waitForSelector('.menu-sheet .menu-item');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await phone.waitForTimeout(200);
    await t.shot(phone, 'long-press');
    await item(phone, 0, 'Lock').click();
    t.equal((await drawings(phone)).find((d) => d.id === id).locked, true, 'locked from the sheet');
  });
}

import { readFileSync } from 'node:fs';
import { outputChecks } from '../checks-output.mjs';
import { checks as panelChecks, plain, run } from '../checks-panels.mjs';
import { chartChecks } from '../checks.mjs';
import { PHONE, ready, until } from '../lib.mjs';
import { clickEvery, closeMenus, copies, longPress, pick, readLevel, rightClick, touch } from '../menus.mjs';

// The price moves, so the tiles do.
export const serverArgs = ['-tick', '500ms'];

const TILES = `//@version=6
indicator("Tiles", overlay = true)
name = tile.table.header_cell("Name", sortable = true)
last = tile.table.header_cell("Last", sortable = true)
change = tile.table.header_cell("Change", tile.format.percent, sortable = true)
size = tile.table.header_cell("Volume", tile.format.volume)
when = tile.table.header_cell("Bar opened", tile.format.datetime, display = display.none)
tile.table tt = tile.table("Looking back", "What the close was some bars ago", headers = [name, last, change, size, when])
tile.table free = tile.table("Free table", grid = true)
tile.chart tc = tile.chart("Days", "Close and range of the last hours", x_format = tile.format.datetime)
var tile.chart.plot wide = tc.plot("Range", color.new(color.gray, 40), style = plot.style_columns, histbase = 100)
var tile.chart.plot price = tc.plot("Close", color.blue, 2)
var tile.chart.plot mean = tc.plot("Mean", color.orange, 1, plot.style_stepline, linestyle = plot.linestyle_dashed)
if last_bar_index - bar_index < 300
    tc.push_x(time)
    place = tc.length() - 1
    price.set_y(place, bar_index % 60 == 0 ? na : close, close < open ? color.red : na)
    mean.set_y(place, ta.sma(close, 20))
    wide.set_y(place, 100 + (high - low))
if barstate.islast
    log.info("live {0}", close)
    for [i, back] in array.from(0, 5, 20, 50, 100, 200)
        rel = 100 * (close / close[back] - 1)
        tt.cell(0, i, back == 0 ? "now" : str.tostring(back) + " bars", tooltip = back == 0 ? "This moves\\nwith the price" : na)
        tt.cell(1, i, close[back])
        tt.cell(2, i, back == 0 ? na : rel, text_color = rel < 0 ? color.red : color.green)
        tt.cell(3, i, volume[back])
        tt.cell(4, i, time[back])
    free.cell(0, 0, "bars", bgcolor = color.new(color.blue, 60))
    free.cell(1, 0, bar_index)
    free.cell(2, 0, 1 / 3)
    free.cell(0, 1, "text of  two\\nlines")
`;

const save = (page, name, source) =>
  page.evaluate(async ([n, s]) => (await (await fetch('/api/scripts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: n, source: s }) })).json()).id, [name, source]);
const put = async (page, id, name) => {
  await run(page, 'indicator.add', { id, name });
  return until(page, () => { const m = window.__chartwick.chart().plugin('indicators'); const i = m.list()[0]; return i && m.result(i.key)?.tiles ? i.key : null; }, undefined, { timeout: 25_000 });
};
const tile = (n) => `.tile[data-tile="${n}"]`;
const middle = async (page, selector, x = 0.5, y = 0.5) => {
  await page.locator(selector).first().scrollIntoViewIfNeeded();
  const b = await page.locator(selector).first().boundingBox();
  return { x: b.x + b.width * x, y: b.y + b.height * y };
};
const column = (page, n) => page.$$eval(`${tile(0)} tbody tr`, (rows, k) => rows.map((r) => r.children[k].textContent), n);
const heads = (page) => page.$$eval(`${tile(0)} th`, (list) => list.map((x) => x.textContent.trim()));
const settle = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)))));
/** Numbers of what is on the canvas: how many of its points are of a color */
const inked = (page, rgb) =>
  page.evaluate((want) => {
    const c = document.querySelector('.tile-canvas');
    const { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
    let n = 0;
    for (let i = 0; i < data.length; i += 4) if (want.every((v, k) => Math.abs(data[i + k] - v) < 12) && data[i + 3] > 200) n++;
    return n;
  }, rgb);
const tip = (page) => page.locator('.tile-tip').evaluate((el) => (el.hidden ? null : Array.from(el.querySelectorAll('.tile-tip-x, .tile-tip-row'), (x) => x.textContent)));

/** Tables and charts a script shows beside the chart. */
export default async function (t) {
  const page = await t.open();
  await page.evaluate(() => window.__chartwick.workspace.setInterval('1h'));
  await ready(page);
  await run(page, 'indicator.removeAll');
  const id = await save(page, 'Tiles', TILES);
  const seen = { clicked: [], disabled: [], failures: [] };
  const zoomed = () => document.querySelector('[data-kind="chart"] [data-act="reset"]').hidden === false;
  const order = () => Array.from(document.querySelectorAll('.tile-table tbody tr'), (r) => r.textContent);
  const shown = () => document.querySelector('.dock:not([hidden]) .out-views .segment.active')?.dataset.view ?? null;
  const all = {
    ...chartChecks,
    ...panelChecks,
    ...outputChecks,
    'output.open': plain(shown, { after: (p) => p.click('.out-views [data-view="tiles"]') }),
    'output.copy': copies((text) => text.includes('\t')),
    'output.sort': plain(order, { radio: true }),
    'output.tile.column': plain(() => Array.from(document.querySelectorAll('.tile[data-tile="0"] th'), (x) => x.textContent), { after: async (p, item) => { // each comes back, or none would be left in the end
      await p.click(`${tile(0)} [data-act="columns"]`);
      await p.click(`.menu-item:has-text("${item.label}")`);
      await closeMenus(p);
    } }),
    'output.tile.reset': plain(zoomed, { before: (p) => p.focus('.tile-plot').then(() => p.keyboard.press('+')).then(() => until(p, zoomed)) }),
    'output.source': { after: async (p) => {
      await until(p, () => window.__chartwick.panels.isOpen('pine') && /tile\.table/.test(window.__chartwick.pine()?.script.source ?? ''));
      await p.evaluate(() => window.__chartwick.panels.open('output'));
      await p.waitForSelector('.tile');
    } },
  };
  const every = (p, name, open, only) => clickEvery(t, p, name, open, all, seen, only);

  const key = await put(page, id, 'Tiles');
  await t.step('the button of the legend opens the tiles', async () => {
    await page.hover(`.legend-row[data-row="${key}"]`);
    await page.click(`.legend-row[data-row="${key}"] [data-action="output"]`);
    await page.waitForSelector(`${tile(2)} canvas`);
    await until(page, () => document.querySelector('.tile-canvas').width > 100);
    await settle(page);
    await t.shot(page, 'tiles');
    t.equal(await page.$$eval('.tile-title', (l) => l.map((x) => x.textContent)), ['Looking back', 'Free table', 'Days'], 'the tiles in their order');
    t.equal(await heads(page), ['Name', 'Last', 'Change', 'Volume'], 'one column waits');
  });

  await t.step('numbers are written after their heads', async () => {
    const rows = await column(page, 2);
    t.equal(rows[0], '∅', 'na');
    t.ok(rows.slice(1).every((x) => /^-?[\d,]+\.\d\d%$/.test(x)), `percent: ${rows}`);
    t.ok((await column(page, 3)).every((x) => /^[\d.]+[KMB]?$/.test(x)), 'volume');
    t.equal(await page.$$eval(`${tile(0)} th`, (l) => l.map((x) => getComputedStyle(x).textAlign)), ['left', 'right', 'right', 'right'], 'a head stands over its numbers');
    const free = await page.$$eval(`${tile(1)} td`, (l) => l.map((x) => x.textContent));
    t.ok(/^\d+$/.test(free[1]) && free[2] === '0.333333333333333' && free[3] === 'text of two lines', JSON.stringify(free));
    const bg = await page.locator(`${tile(1)} td`).first().evaluate((el) => getComputedStyle(el).backgroundColor);
    t.ok(/^rgba\(.*0\.4\)$/.test(bg), `background: ${bg}`);
  });

  await t.step('heads sort by the numbers, not by how they are written', async () => {
    const number = (l) => l.map((x) => (x === '∅' ? null : Number(x.replace(/[,%]/g, ''))));
    const sorted = (l, sign) => { const v = number(l); return v.at(-1) === null && v.slice(1, -1).every((x, i) => (x - v[i]) * sign >= 0); };
    const head = page.locator(`${tile(0)} th:has-text("Change") button`);
    await head.click();
    t.ok(sorted(await column(page, 2), -1), `largest first: ${await column(page, 2)}`);
    await head.click();
    t.ok(sorted(await column(page, 2), 1), `smallest first: ${await column(page, 2)}`);
    await head.click();
    t.equal((await column(page, 0))[0], 'now', 'as the script has them');
    await page.locator(`${tile(0)} th:has-text("Name") button`).click();
    t.equal(await column(page, 0), ['5 bars', '20 bars', '50 bars', '100 bars', '200 bars', 'now'], 'words');
    await page.evaluate(() => { const b = document.querySelector('.tile[data-tile="0"] th button'); b.click(); b.click(); });
    t.equal(await page.locator(`${tile(0)} th:has-text("Volume") button`).count(), 0, 'one that does not sort');
  });

  await t.step('the columns are chosen, and stay chosen', async () => {
    await page.click(`${tile(0)} [data-act="columns"]`);
    await t.shot(page, 'columns');
    await page.click('.menu-item:has-text("Bar opened")');
    await page.click('.menu-item:has-text("Volume")');
    t.equal(await heads(page), ['Name', 'Last', 'Change', 'Bar opened'], 'the choice');
    await closeMenus(page);
    t.ok(/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test((await column(page, 3))[1]), `time: ${await column(page, 3)}`);
    await page.reload();
    await ready(page);
    await until(page, (k) => window.__chartwick.chart().plugin('indicators').result(k)?.tiles, key, { timeout: 25_000 });
    await run(page, 'output.open', { ids: [key], view: 'tiles' });
    await page.waitForSelector(`${tile(0)} tbody tr`);
    t.equal(await heads(page), ['Name', 'Last', 'Change', 'Bar opened'], 'after a reload');
    await page.evaluate(() => localStorage.removeItem('chartwick.tileColumns'));
  });

  await t.step('the price goes into the cells that are there', async () => {
    await page.evaluate(() => { window.__was = document.querySelector('.tile[data-tile="0"] tbody td:nth-child(2)'); });
    const was = await page.evaluate(() => window.__was.textContent);
    await until(page, (x) => window.__was.textContent !== x, was);
    t.ok(await page.evaluate(() => window.__was.isConnected), 'the cell was made anew');
  });

  await t.step('the chart: colors, gaps, values under the pointer', async () => {
    await page.waitForSelector('.tile-plot');
    await settle(page);
    const [blue, red, orange] = [await inked(page, [33, 150, 243]), await inked(page, [242, 54, 69]), await inked(page, [255, 152, 0])];
    t.ok(blue > 100 && red > 100 && orange > 50, `points of the lines: ${[blue, red, orange]}`);
    const at = await middle(page, '.tile-plot', 0.4, 0.4);
    await page.mouse.move(at.x, at.y);
    const says = await tip(page);
    t.ok(says?.length === 4 && /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(says[0]) && /^Close[\d,]+\.\d\d$/.test(says[2]), JSON.stringify(says));
    await t.shot(page, 'values');
    await page.mouse.move(300, 200);
    t.equal(await tip(page), null, 'the values stay');
    await page.focus('.tile-plot');
    await page.keyboard.press('End');
    const end = await tip(page);
    await page.keyboard.press('ArrowLeft');
    t.ok((await tip(page))[0] < end[0], 'the arrow goes one back');
  });

  await t.step('axes are dragged to zoom, a closer view to move', async () => {
    const drag = async (from, dx, dy) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + dx / 2, from.y + dy / 2);
      await page.mouse.move(from.x + dx, from.y + dy);
      await page.mouse.up();
      await settle(page);
    };
    const under = async (x) => { const p = await middle(page, '.tile-plot', x, 0.3); await page.mouse.move(p.x, p.y); return (await tip(page))[0]; };
    const before = await under(0.05);
    t.ok(!(await page.evaluate(zoomed)), 'nothing to reset yet');
    const box = await page.locator('.tile-plot').boundingBox();
    await drag({ x: box.x + box.width * 0.2, y: box.y + box.height - 8 }, box.width * 0.4, 0);
    const near = await under(0.05);
    t.ok(near > before, `closer: ${before} → ${near}`);
    t.ok(await page.evaluate(zoomed), 'no way back');
    await t.shot(page, 'zoomed');
    await drag({ x: box.x + box.width * 0.2, y: box.y + box.height * 0.4 }, box.width * 0.3, 0);
    const moved = await under(0.05);
    t.ok(moved < near, `moved: ${near} → ${moved}`);
    const points = await inked(page, [33, 150, 243]);
    await drag({ x: box.x + box.width - 10, y: box.y + box.height * 0.3 }, 0, box.height * 0.4);
    await t.shot(page, 'pressed');
    t.ok((await inked(page, [33, 150, 243])) !== points, 'the axis of the prices does nothing');
    await page.click(`${tile(2)} [data-act="reset"]`);
    await settle(page);
    t.ok(!(await page.evaluate(zoomed)), 'reset');
    t.equal(await under(0.05), before, 'all of it again');
    await page.mouse.move(300, 200);
  });

  await t.step('every entry of the menus', async () => {
    const cell = async () => rightClick(page, await middle(page, `${tile(0)} tbody tr:nth-child(2) td:nth-child(3)`));
    await cell();
    await t.shot(page, 'menu-table');
    await closeMenus(page);
    await every(page, 'script.tile, a cell', cell, (x) => x.id !== 'output.sort');
    await every(page, 'script.tile, sorting', cell, ['output.sort']);
    await every(page, 'script.tile, a chart', async () => rightClick(page, await middle(page, '.tile-plot', 0.5, 0.4)));
    await every(page, 'legend.indicator', async () => {
      await page.evaluate(() => window.__chartwick.panels.close('bottom'));
      await rightClick(page, await middle(page, `.legend-row[data-row="${key}"] .legend-title`));
    }, ['output.open']);
  });

  await t.step('files for spreadsheets', async () => {
    const saved = async (selector, x, y) => {
      await rightClick(page, await middle(page, selector, x, y));
      const [file] = await Promise.all([page.waitForEvent('download'), pick(page, 'output.export')]);
      return readFileSync(await file.path(), 'utf8').split('\r\n');
    };
    const [names, first] = [await heads(page), await column(page, 0)];
    const table = await saved(`${tile(0)} tbody td`);
    t.equal([table[0], ...table.slice(1).map((x) => x.split(',')[0])], [`\ufeff${names.join(',')}`, ...first, ''], 'as it is shown');
    const chart = await saved('.tile-plot', 0.5, 0.4);
    const bars = 1 + Number(await page.locator(`${tile(1)} td`).nth(1).textContent());
    t.ok(chart[0] === '\ufeffx,Range,Close,Mean' && chart.length === Math.min(bars, 300) + 2, JSON.stringify([bars, chart.length, ...chart.slice(0, 3)]));
  });

  await t.step('light', async () => {
    await run(page, 'app.theme');
    await settle(page);
    await until(page, () => document.documentElement.dataset.theme === 'light');
    await settle(page);
    await t.shot(page, 'light');
    await run(page, 'app.theme');
  });

  await t.step('phone: one below the other, by finger', async () => {
    const p = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN' });
    await run(p, 'indicator.removeAll');
    const k = await put(p, id, 'Tiles');
    await run(p, 'output.open', { ids: [k] });
    await p.waitForSelector('.dock-right:not([hidden]) .tile-table td');
    await until(p, () => document.querySelector('.tile-canvas').width > 100);
    await settle(p);
    await t.shot(p, 'phone');
    const wide = await p.evaluate(() => { const o = document.querySelector('.out-body'); return [o.scrollWidth - o.clientWidth, document.documentElement.scrollWidth - innerWidth]; });
    t.ok(wide.every((x) => x <= 0), `wider than the screen: ${wide}`);
    await touch(p, await middle(p, `${tile(0)} tbody td`, 0.2), 40);
    await p.waitForSelector('.tooltip:has-text("This moves")');
    await touch(p, await middle(p, `${tile(0)} [data-act="columns"]`), 40);
    await p.waitForSelector('.menu-sheet .menu-item:has-text("Bar opened")');
    await t.shot(p, 'phone-columns');
    await closeMenus(p);
    await p.locator('.tile-plot').scrollIntoViewIfNeeded();
    await touch(p, await middle(p, '.tile-plot', 0.4, 0.4), 40);
    t.equal((await tip(p))?.length, 4, 'a tap shows the values');
    await t.shot(p, 'phone-values');
    await longPress(p, await middle(p, '.tile-plot', 0.4, 0.4));
    t.ok((await readLevel(p, 0)).some((x) => x.id === 'output.copy' && x.label === '复制数据'), 'the menu of a long press');
    await t.shot(p, 'phone-menu');
    await closeMenus(p);
  });

  t.save('clicked.txt', [...seen.clicked, '', 'greyed out:', ...seen.disabled].join('\n'));
  t.equal(seen.failures, [], 'entries that do nothing');
}

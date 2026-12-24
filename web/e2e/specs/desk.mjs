import { over, run, start } from '../chart.mjs';
import { ready, until } from '../lib.mjs';
import { closeMenus, drawn, readMenu, rightClick, spot } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

const chart = (page) => page.evaluate(() => { const c = window.__chartwick.chart(); return [c.symbol, c.tf]; });
const rowsOf = (page) => page.locator('.search-row').evaluateAll((l) => l.map((e) => e.dataset.symbol ?? e.dataset.command ?? e.dataset.layout ?? e.dataset.indicator ?? e.dataset.option));
/** Buttons and fields that say nothing to a person who does not see them. */
const nameless = (page) =>
  page.evaluate(() => {
    const seen = (e) => e.checkVisibility({ visibilityProperty: true }) && e.getBoundingClientRect().width > 0;
    const labelled = (e) => e.getAttribute('aria-label') || e.getAttribute('title') || (e.getAttribute('aria-labelledby') ?? '').split(' ').some((id) => id && document.getElementById(id)?.textContent.trim());
    return [...document.querySelectorAll('button, input, select, textarea, [role="button"], [role="switch"], [role="tab"], [tabindex="0"]')]
      .filter((e) => seen(e) && !labelled(e) && !e.closest('.cm-editor, [aria-hidden="true"]'))
      .filter((e) => (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.tagName) ? !e.labels?.length : !e.innerText.trim() && !e.querySelector('[aria-label]')))
      .map((e) => `${e.tagName.toLowerCase()}.${e.className}${Object.entries(e.dataset).map(([k, v]) => `[${k}=${v}]`).join('')}`);
  });

/** The desk around the chart: search, keys of other layouts, what undo takes back, layouts, names for a screen reader, contrast. */
export default async function (t) {
  const page = await t.open();
  await start(page, 'US:TEST', '1h');
  await page.mouse.move(700, 300);
  /** A key as another layout sends it: Playwright knows the English one only. */
  const press = (key, code, more = {}) => page.evaluate(([k, c, m]) => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, code: c, bubbles: true, cancelable: true, ...m })), [key, code, more]);
  const shut = async (sel) => { await page.keyboard.press('Escape'); await page.waitForSelector(sel, { state: 'detached' }); };

  await t.step('a symbol by its Chinese name, put together on a Chinese keyboard', async () => {
    await page.keyboard.press('n');
    await page.waitForSelector('.search-dialog');
    await page.fill('.search-input', '');
    // What the browser sends while a word is put together
    await page.evaluate(() => {
      const el = document.querySelector('.search-input');
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      el.value = "nv'da";
      el.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
    });
    await page.waitForSelector('.search-row[data-symbol="US:NVDA"]');
    await press('Enter', 'Enter', { isComposing: true });
    await drawn(page);
    t.equal(await chart(page), ['US:TEST', '1h'], 'Enter of the Chinese keyboard chose the row');
    await page.evaluate(() => {
      const el = document.querySelector('.search-input');
      el.value = '英伟达';
      el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    });
    // The row of "nvda" may still be there.
    await page.waitForFunction(() => document.querySelector('.search-row[data-symbol="US:NVDA"] .search-name')?.textContent === 'NVIDIA Corporation · 英伟达');
    await t.shot(page, 'chinese-name');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__chartwick.chart().symbol === 'US:NVDA');
  });

  await t.step('full-width letters, and letters of a Russian layout', async () => {
    await press('ф', 'KeyA');
    await page.waitForSelector('.search-dialog');
    t.equal(await page.inputValue('.search-input'), 'a', 'what is typed on the chart');
    await page.fill('.search-input', 'ａａｐｌ');
    await page.waitForFunction(() => document.querySelector('.search-row')?.dataset.symbol === 'US:AAPL');
    // Its row is there already for the "a": the marks tell which answer is shown.
    await page.waitForFunction(() => [...document.querySelectorAll('.search-row.selected mark')].map((e) => e.textContent).join() === 'AAPL');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__chartwick.chart().symbol === 'US:AAPL');
    await press('、', 'Slash');
    await page.waitForSelector('.ind-picker, .dialog');
    await shut('.dialog');
  });

  await t.step('an interval in Chinese', async () => {
    await press('４', 'Digit4');
    await page.waitForSelector('.dialog input');
    await page.locator('.dialog input').fill('4小时');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__chartwick.chart().tf === '4h');
    // The digits of a stock of Hong Kong or China are no interval.
    await page.keyboard.type('600519', { delay: 20 });
    await page.waitForFunction(() => document.querySelector('.interval-hint')?.textContent.includes('600519'));
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.search-input')?.value === '600519');
    await shut('.search-dialog');
  });

  await t.step('recent symbols with their names; the row that is meant is told', async () => {
    await run(page, 'symbol.search');
    await page.waitForFunction(() => [...document.querySelectorAll('.search-row .search-name')].some((e) => e.textContent === 'Apple Inc.'));
    t.equal((await rowsOf(page)).slice(0, 3), ['US:AAPL', 'US:NVDA', 'US:TEST'], 'the last ones first');
    await page.keyboard.press('ArrowDown');
    const at = await page.evaluate(() => { const i = document.querySelector('.search-input'); const el = document.getElementById(i.getAttribute('aria-activedescendant')); return [el?.dataset.symbol, el?.getAttribute('aria-selected'), document.querySelectorAll('.search-list [aria-selected="true"]').length]; });
    t.equal(at, ['US:NVDA', 'true', 1], 'the row for a screen reader');
    await page.click('.search-kinds [data-kind="crypto"]');
    await page.waitForFunction(() => !document.querySelector('.search-row[data-symbol="US:AAPL"]'));
    await page.click('.search-kinds [data-kind="crypto"]');
    await t.shot(page, 'recent');
    await shut('.search-dialog');
  });

  const palette = async (text) => {
    await page.keyboard.press('Control+k');
    await page.waitForSelector('.search-dialog .command-row');
    if (text) await page.fill('.search-input', text);
  };
  await t.step('the search over all functions: another language, ticks, layouts, the last ones first', async () => {
    await palette('对数');
    await page.waitForFunction(() => document.querySelector('.search-row')?.dataset.command === 'chart.scale.log');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__chartwick.chart().scales.api().options().mode === 1);
    await palette();
    await page.waitForFunction(() => document.querySelector('.search-row')?.dataset.command === 'chart.scale.log');
    t.equal(await page.locator('.search-row').first().locator('.search-name .icon').count(), 1, 'tick of what is on');
    await t.shot(page, 'palette');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__chartwick.chart().scales.api().options().mode === 0);

    const first = await page.evaluate(() => window.__chartwick.workspace.id);
    const second = await page.evaluate(async () => { const w = window.__chartwick.workspace; await w.create(window.__chartwick.layoutEdits().copyOf(w.id, 'Earnings week')); return w.id; });
    await ready(page);
    t.ok(first !== second, 'no second layout');
    await page.evaluate((id) => window.__chartwick.workspace.open(id), first);
    await page.waitForFunction((id) => window.__chartwick.workspace.id === id, first);
    await ready(page);
    await palette('earnings w');
    await page.click(`.search-row[data-layout="${second}"]`);
    await page.waitForFunction((id) => window.__chartwick.workspace.id === id, second);
    await ready(page);
  });

  await t.step('another layout with the keys only', async () => {
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('.');
    await page.waitForSelector('.layout-row');
    const want = await page.evaluate(() => { const l = [...document.querySelectorAll('.layout-row')]; return [l.length, l[1]?.dataset.layout]; });
    t.equal(want[0], 2, 'layouts');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    t.equal(await page.locator('.layout-row.selected').getAttribute('data-layout'), want[1], 'the chosen row');
    await t.shot(page, 'layouts');
    await page.keyboard.press('Enter');
    await page.waitForFunction((id) => window.__chartwick.workspace.id === id, want[1]);
    await ready(page);
  });

  await t.step('undo and redo say what; more charts keep the steps', async () => {
    const tip = (id) => page.locator(`.topbar [data-command="${id}"]`).first().getAttribute('data-tip');
    await start(page, 'US:TEST', '1h');
    await run(page, 'chart.scale.log');
    await page.waitForFunction(() => document.querySelector('.topbar [data-command="edit.undo"]').dataset.tip.includes(': '));
    const what = await tip('edit.undo');
    const menu = await readMenu(page, async () => rightClick(page, await spot(page, 'chart.empty')));
    t.ok(menu.some((x) => x.label === what), `no "${what}" in the menu`);
    await closeMenus(page);
    await page.evaluate(() => window.__chartwick.commands.run('layout.grid', { id: '2v' }));
    await page.waitForFunction(() => window.__chartwick.workspace.all().length === 2 && window.__chartwick.workspace.all().every((c) => c.data.length > 0));
    await page.evaluate(() => window.__chartwick.workspace.setActive(0));
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => window.__chartwick.chart().scales.api().options().mode === 0);
    await page.waitForFunction((x) => document.querySelector('.topbar [data-command="edit.redo"]').dataset.tip === x, what.replace('Undo', 'Redo'));
  });

  await t.step('a template of the chart that was replaced or deleted comes back', async () => {
    const stored = () => page.evaluate(async () => (await (await fetch('/api/docs/chart_template?full=1')).json()).docs.map((d) => [d.data.name, d.data.type]));
    const save = async () => {
      await run(page, 'chart.template.save');
      await page.waitForSelector('.dialog input');
      await page.fill('.dialog input', 'Mine');
      await page.keyboard.press('Enter');
      await page.waitForSelector('.dialog', { state: 'detached' });
    };
    const has = (list) => until(page, async (want) => JSON.stringify((await (await fetch('/api/docs/chart_template?full=1')).json()).docs.map((d) => [d.data.name, d.data.type])) === want, JSON.stringify(list));
    await run(page, 'chart.type.candles');
    await save();
    await has([['Mine', 'candles']]);
    await run(page, 'chart.type.line');
    await save();
    await has([['Mine', 'line']]);
    await page.locator('.toast:has-text("replaced") button', { hasText: 'Undo' }).click();
    await has([['Mine', 'candles']]);
    const id = await page.evaluate(async () => (await (await fetch('/api/docs/chart_template')).json()).docs[0].id);
    await run(page, 'chart.template.delete', { id });
    await has([]);
    await page.locator('.toast:has-text("deleted") button', { hasText: 'Undo' }).click();
    await has([['Mine', 'candles']]);
    t.equal(await stored(), [['Mine', 'candles']], 'on the server');
    await run(page, 'chart.type.candles');
  });

  await t.step('the outline of the active chart is whole', async () => {
    const accent = over(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()));
    for (const [id, width] of [['2v', 1441], ['3l', 1440], ['4', 1441], ['6', 1437]]) {
      await page.setViewportSize({ width, height: 899 });
      await page.evaluate((g) => window.__chartwick.commands.run('layout.grid', { id: g }), id);
      const n = await page.locator('.grid > .cell').count();
      for (let i = 0; i < n; i++) {
        await page.evaluate((k) => window.__chartwick.workspace.setActive(k), i);
        await page.mouse.move(2, 2);
        await drawn(page);
        const box = await page.locator('.grid > .cell').nth(i).evaluate((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; });
        t.ok(box.every(Number.isInteger), `${id}, chart ${i + 1}: between two pixels ${box}`);
        const [l, top, r, b] = box;
        const x = Math.round((l + r) / 2);
        const y = Math.round((top + b) / 2);
        const png = (await page.screenshot({ clip: { x: l, y: top, width: r - l, height: b - top } })).toString('base64');
        const edges = await page.evaluate(async ([data, points]) => {
          const img = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (x) => x.charCodeAt(0))]));
          const c = new OffscreenCanvas(img.width, img.height).getContext('2d');
          c.drawImage(img, 0, 0);
          return points.map(([px, py]) => [...c.getImageData(px, py, 1, 1).data.slice(0, 3)]);
        }, [png, [[0, y - top], [r - l - 1, y - top], [x - l, 0], [x - l, b - top - 1]]]);
        for (const [k, side] of ['left', 'right', 'top', 'bottom'].entries()) t.equal(edges[k], accent.slice(0, 3), `${id}, chart ${i + 1}, ${side} edge`);
      }
      await t.shot(page, `outline-${id}`);
    }
    await page.evaluate(() => window.__chartwick.commands.run('layout.grid', { id: '1' }));
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  await t.step('the list of shortcuts has the mouse and the editor, one row for each thing', async () => {
    await page.keyboard.press('Control+/');
    await page.waitForSelector('.keys-dialog .key-row');
    await t.shot(page, 'shortcuts');
    const names = await page.locator('.keys-dialog .key-group').evaluateAll((l) => l.map((g) => [...g.querySelectorAll('.key-row > span:first-child')].map((e) => e.textContent)));
    for (const g of names) t.equal(g.length, new Set(g).size, `twice in one group: ${g.filter((x, i) => g.indexOf(x) !== i)}`);
    await page.fill('.keys-search', 'wheel');
    t.equal(await page.locator('.keys-dialog .key-row:visible').count(), 3, 'rows about the wheel');
    await page.fill('.keys-search', '');
    await page.locator('.keys-dialog .key-group').last().scrollIntoViewIfNeeded();
    await t.shot(page, 'shortcuts-end');
    await shut('.keys-dialog');
  });

  await t.step('every button and field has a name', async () => {
    const found = {};
    const look = async (name) => { const l = await nameless(page); if (l.length > 0) found[name] = [...new Set(l)]; };
    await look('desk');
    const all = await page.evaluate(() => ['right', 'bottom', 'float'].flatMap((a) => window.__chartwick.panels.list(a)).map((d) => d.id));
    t.ok(all.length > 10, `panels: ${all}`);
    for (const panel of all) {
      await page.evaluate((id) => window.__chartwick.panels.open(id), panel);
      await page.waitForFunction((id) => window.__chartwick.panels.isOpen(id), panel);
      // Its code and what it shows are fetched only now.
      await page.waitForLoadState('networkidle');
      await drawn(page);
      await look(panel);
    }
    for (const id of ['chart.settings', 'indicator.add', 'symbol.search', 'compare.add', 'alert.create', 'chart.goTo', 'app.palette', 'watchlist.openDialog', 'note.edit', 'app.settings', 'app.backup', 'layout.list']) {
      if (!(await page.evaluate((c) => window.__chartwick.commands.enabled(c) && window.__chartwick.commands.get(c) !== undefined, id))) continue;
      await run(page, id);
      await page.waitForSelector('.dialog, .popover');
      await drawn(page);
      await look(id);
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('.dialog, .popover'));
    }
    t.equal(found, {}, 'without a name');
  });

  await t.step('text is readable in both themes', async () => {
    for (const theme of ['dark', 'light']) {
      if ((await page.evaluate(() => document.documentElement.dataset.theme)) !== theme) await run(page, 'app.theme');
      await page.waitForSelector(`:root[data-theme="${theme}"]`);
      const css = await page.evaluate(() => { const s = getComputedStyle(document.documentElement); return Object.fromEntries(['--bg', '--raised', '--text', '--text-muted', '--text-strong', '--accent-text', '--up-text', '--down-text', '--danger-text', '--warn'].map((k) => [k, s.getPropertyValue(k).trim()]).filter(([, v]) => v)); });
      const light = (c) => over(c).slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
      const poor = [];
      for (const [k, v] of Object.entries(css)) {
        if (!/text/.test(k)) continue;
        for (const back of ['--bg', '--raised']) {
          const [a, b] = [light(v), light(css[back])].sort((x, y) => y - x);
          const ratio = (a + 0.05) / (b + 0.05);
          if (ratio < 4.5) poor.push(`${theme}: ${k} ${v} on ${back} ${css[back]}: ${ratio.toFixed(2)}`);
        }
      }
      t.equal(poor, [], 'too little contrast');
    }
  });

  await t.step('in Chinese: Chinese names on the chart and in the search', async () => {
    const zh = await t.open({ lang: 'zh-CN', theme: 'light' });
    await start(zh, 'US:NVDA', '1D');
    await zh.waitForFunction(() => window.__chartwick.chart().info?.name === '英伟达');
    await zh.locator('.dock-right', { hasText: '英伟达' }).waitFor();
    await zh.evaluate(() => window.__chartwick.commands.run('symbol.search', { text: 'nvda' }));
    await zh.waitForSelector('.search-row .search-name:has-text("英伟达")');
    await t.shot(zh, 'chinese');
    await zh.keyboard.press('Escape');
    await zh.keyboard.press('Control+/');
    await zh.waitForSelector('.keys-dialog .key-row');
    await t.shot(zh, 'chinese-shortcuts');
  });
}

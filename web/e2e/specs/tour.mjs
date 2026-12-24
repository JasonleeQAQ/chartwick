import { run, start } from '../chart.mjs';
import { DESKTOP, PHONE, until } from '../lib.mjs';
import { closeMenus, drawn, longPress, rightClick, spot } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

/**
 * What looks wrong on the screen as it is: something beyond the edge that cannot be scrolled to, text cut in the
 * middle of a letter, a control that another thing covers, text that hardly differs from what is behind it.
 */
const rough = (page, touch) =>
  page.evaluate((finger) => {
    const out = [];
    const name = (el) => {
      const own = `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${typeof el.className === 'string' && el.className ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}` : ''}`;
      const text = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30);
      return text ? `${own} “${text}”` : own;
    };
    const [W, H] = [window.innerWidth, window.innerHeight];
    if (document.documentElement.scrollWidth > W + 1) out.push(`the page is ${document.documentElement.scrollWidth - W} px too wide`);
    const scrolls = (el) => { for (let p = el.parentElement; p; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowX) && p.scrollWidth > p.clientWidth) return true; return false; };
    // Mixed colours come as color(srgb 0.1 0.2 0.3 / 0.8).
    const rgb = (s) => { const m = s.match(/[\d.]+/g)?.map(Number); return m && { c: m.slice(0, 3).map((v) => (s.startsWith('color(') ? v * 255 : v)), a: m[3] ?? 1 }; };
    const light = ([r, g, b]) => { const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const behind = (el) => {
      const layers = [];
      for (let p = el; p; p = p.parentElement) {
        const s = getComputedStyle(p);
        if (s.backgroundImage !== 'none') return null;
        const x = rgb(s.backgroundColor);
        if (x && x.a > 0) layers.push(x);
        if (x?.a === 1) break;
      }
      if (layers.at(-1)?.a !== 1) return null;
      return layers.reverse().reduce((under, x) => (under ? under.map((v, i) => v * (1 - x.a) + x.c[i] * x.a) : x.c), null);
    };
    const over = Array.from(document.querySelectorAll('.backdrop, .menu-sheet, .menu-pop, .popover')).at(-1);
    for (const el of (over ?? document.body).querySelectorAll('*')) {
      if (el.closest('svg, canvas, [aria-hidden="true"], .sparks, #tv-attr-logo') || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || r.bottom <= 0 || r.top >= H) continue;
      const s = getComputedStyle(el);
      const text = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim());
      const press = el.matches('button, a[href], input, select, textarea, [role="button"], [role="tab"]');
      if ((text || press) && (r.right > W + 1 || r.left < -1) && !scrolls(el)) out.push(`beyond the edge (${Math.round(r.left)}–${Math.round(r.right)}): ${name(el)}`);
      if (el.matches('.tab.active') && (r.left < -1 || r.right > W + 1)) out.push(`the chosen tab is out of sight: ${name(el)}`);
      if (text && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 && /hidden|clip/.test(s.overflowX) && s.textOverflow !== 'ellipsis') out.push(`cut by ${el.scrollWidth - el.clientWidth} px: ${name(el)}`);
      if (text && !el.closest(':disabled, [aria-disabled="true"]') && !el.closest('.disabled')) {
        const [front, back] = [rgb(s.color), behind(el)];
        if (front && back) {
          const seen = front.c.map((v, i) => v * front.a + back[i] * (1 - front.a));
          const [a, b] = [light(seen), light(back)].sort((x, y) => y - x);
          const ratio = (a + 0.05) / (b + 0.05);
          if (ratio < 2.6) out.push(`hard to read (${ratio.toFixed(1)}): ${name(el)}`);
        }
      }
      if (press && !el.disabled) {
        const [x, y] = [r.left + r.width / 2, r.top + r.height / 2];
        const top = x > 0 && x < W && y > 0 && y < H ? document.elementFromPoint(x, y) : el;
        const inView = (p) => { for (let q = p.parentElement; q; q = q.parentElement) { const b = q.getBoundingClientRect(); if (getComputedStyle(q).overflow !== 'visible' && (x < b.left || x > b.right || y < b.top || y > b.bottom)) return false; } return true; };
        // A page, a panel or a window over the chart covers what is under it on purpose.
        const layer = top?.closest('.mk-page, .dock, .dock-scrim, .menu-pop, .menu-sheet, .popover, .backdrop');
        if (layer && !layer.contains(el)) continue;
        // So does a message for its few seconds, but not a bar with buttons under the charts, nor a window.
        if (top?.closest('.toast-stack') && !el.closest('[data-lift], .backdrop')) continue;
        if (top && !el.contains(top) && !top.contains(el) && !top.closest('label')?.contains(el) && inView(el)) out.push(`covered by ${name(top)}: ${name(el)}`);
        // A row that the edge of its list cuts in two is not measured: it can be scrolled into sight.
        const whole = (p) => { for (let q = p.parentElement; q; q = q.parentElement) { const b = q.getBoundingClientRect(); if (getComputedStyle(q).overflowY !== 'visible' && (r.top < b.top - 1 || r.bottom > b.bottom + 1)) return false; } return true; };
        if (finger && inView(el) && whole(el) && !el.matches('input[type="checkbox"], input[type="radio"]')) {
          // What answers to a finger may reach farther than what is drawn.
          const hits = (px, py) => { const q = document.elementFromPoint(px, py); return Boolean(q) && (el.contains(q) || q.closest('label')?.contains(el)); };
          const reach = (dx, dy) => { let n = 0; while (n < 24 && hits(x + dx * (n + 1), y + dy * (n + 1))) n++; return n; };
          const [w, h] = [reach(-1, 0) + reach(1, 0) + 1, reach(0, -1) + reach(0, 1) + 1];
          if (hits(x, y) && (Math.min(w, h) < 22 || Math.max(w, h) < 28)) out.push(`small for a finger (${w}×${h}): ${name(el)}`);
        }
      }
    }
    return [...new Set(out)];
  }, touch);

const calm = async (page) => {
  await until(page, () => document.getAnimations().every((a) => a.playState !== 'running' || a.effect.getTiming().iterations === Infinity) && !document.querySelector('.loading:not([hidden]), .skeleton, .busy') && !/正在读取|加载中|Loading…|Reading/.test(document.querySelector('.shell').innerText), undefined, { timeout: 6000 }).catch(() => undefined);
  await drawn(page);
};

const busy = async (page) => {
  await run(page, 'indicator.add', { id: 'lib:ema', name: 'EMA' });
  await run(page, 'indicator.add', { id: 'lib:rsi', name: 'RSI' });
  await until(page, () => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().length === 2 && m.list().every((i) => m.raw(i.key)); });
};
const panel = (id) => async (page) => {
  await page.evaluate((x) => window.__chartwick.panels.open(x), id);
};
const shut = async (page) => {
  await closeMenus(page);
  for (let i = 0; i < 4 && (await page.locator('.dialog, .popover').count()) > 0; i++) await page.keyboard.press('Escape');
  await page.evaluate(() => { for (const x of ['right', 'bottom']) window.__chartwick.panels.close(x); });
};
const cmd = (id, sel, arg) => async (page) => {
  await run(page, id, arg);
  if (sel) await page.waitForSelector(sel);
};

const line = async (page) => {
  await page.evaluate(() => {
    const c = window.__chartwick.chart();
    const m = c.plugin('drawings');
    const at = (back) => { const b = c.data.bars.at(-back); return { t: b.time, p: b.high }; };
    const d = { ...m.blank('trendline', 'main'), points: [at(30), at(8)] };
    m.add([d]);
    m.select([d.id]);
  });
  await until(page, () => window.__chartwick.chart().plugin('drawings').selected.length === 1);
};
const press = async (page, touch, target, id) => (touch ? longPress(page, await spot(page, target, id, true)) : rightClick(page, await spot(page, target, id)));
const top = (sel) => async (page) => {
  await page.click(sel);
  await page.waitForSelector('.menu-pop, .menu-sheet, .popover');
};
const charts = async (page, id, n) => {
  await run(page, 'layout.grid', { id });
  // A phone makes only the one that is looked at.
  await until(page, (want) => { const l = window.__chartwick.workspace.all(); return l.length === (innerWidth < 700 ? 1 : want) && l.every((c) => c.data.length > 0); }, n);
};

/** What there is to see: a name, how to get there, and what has to be taken back after it. */
const VIEWS = [
  ['chart', async () => undefined],
  ['chart-busy', busy],
  ['menu-chart', (page, touch) => press(page, touch, 'chart.empty')],
  ['menu-indicator', async (page, touch) => press(page, touch, 'indicator', await page.evaluate(() => window.__chartwick.chart().plugin('indicators').list()[0].key))],
  ['menu-price-axis', (page, touch) => press(page, touch, 'chart.priceAxis')],
  ['menu-intervals', top('.interval-menu')],
  ['menu-types', top('.type-btn')],
  ['drawing', line],
  ['drawing-settings', async (page) => { await line(page); await run(page, 'drawing.settings', { ids: await page.evaluate(() => window.__chartwick.chart().plugin('drawings').selected.slice()) }); await page.waitForSelector('.dialog'); }, (page) => run(page, 'drawing.removeAll')],
  ['replay', async (page) => { await page.evaluate(() => { const c = window.__chartwick.chart(); return window.__chartwick.commands.run('replay.fromHere', { chart: c, time: c.data.bars.at(-30).time }); }); await until(page, () => window.__chartwick.chart().replay && document.querySelector('.chart-strip *')); }, async (page) => { await run(page, 'replay.exit'); await until(page, () => { const c = window.__chartwick.chart(); return c.replay === null && c.data.length > 0; }); }],
  ['four-charts', (page) => charts(page, '4', 4), (page) => charts(page, '1', 1)],
  ['watchlist', panel('watchlist')],
  ['details', panel('details')],
  ['alerts', panel('alerts')],
  ['objects', panel('objects')],
  ['data', panel('data')],
  ['depth', panel('depth')],
  ['pine', panel('pine')],
  ['tester', panel('tester')],
  ['paper', panel('paper')],
  ['search', cmd('symbol.search', '.search-dialog .search-row')],
  ['search-place', async (page) => { await run(page, 'symbol.search'); await page.click('.search-place'); await page.waitForSelector('[data-item="place.exchange"]'); }],
  ['palette', cmd('app.palette', '.search-dialog .command-row')],
  ['compare', cmd('symbol.search', '.search-dialog', { mode: 'compare' })],
  ['indicators', cmd('indicator.add', '.dialog')],
  ['chart-settings', cmd('chart.settings', '.dialog')],
  ...['status', 'scales', 'canvas', 'trading', 'events'].map((tab) => [`chart-settings-${tab}`, cmd('chart.settings', '.dialog', { tab })]),
  ['indicator-settings', async (page) => { const key = await page.evaluate(() => window.__chartwick.chart().plugin('indicators').list()[0].key); await run(page, 'indicator.settings', { ids: [key] }); await page.waitForSelector('.dialog'); }],
  ['alert-new', cmd('alert.create', '.dialog')],
  ['order', cmd('paper.order', '.paper-ticket')],
  ['interval', cmd('chart.interval', '.dialog, .popover')],
  ['go-to', cmd('chart.goTo', '.dialog')],
  ['keys', cmd('app.keys', '.dialog')],
  ['layouts', cmd('layout.list', '.dialog, .popover')],
  ['markets', cmd('markets.start')],
  ['markets-screener', cmd('markets.screener')],
  ['markets-calendar', cmd('markets.calendar')],
  ['markets-close', cmd('markets.close')],
];

/** Every view on four screens, looked at by the rules of `rough` and photographed for the eye. */
export default async function (t) {
  const found = [];
  await t.step('the menu of an indicator offers all it has, in English and with no window opened before', async () => {
    const page = await t.open();
    await start(page, 'US:TEST', '1D');
    await run(page, 'indicator.removeAll');
    await run(page, 'indicator.add', { id: 'lib:ema', name: 'EMA' });
    const key = await page.evaluate(() => window.__chartwick.chart().plugin('indicators').list()[0].key);
    let grey = ['?'];
    for (const end = Date.now() + 8000; grey.length > 0 && Date.now() < end; ) {
      await rightClick(page, await spot(page, 'indicator', key));
      grey = await page.evaluate(() => Array.from(document.querySelectorAll('.menu-pop .menu-item:disabled, .menu-pop .menu-item[aria-disabled="true"]'), (e) => e.dataset.item));
      await closeMenus(page);
    }
    t.equal(grey.join(), '', 'greyed out');
    await run(page, 'indicator.removeAll');
    await page.context().close();
  });
  for (const [name, o] of [
    ['desk-dark', { viewport: DESKTOP }],
    ['desk-light-zh', { viewport: DESKTOP, theme: 'light', lang: 'zh-CN' }],
    ['phone-dark-zh', { viewport: PHONE, touch: true, lang: 'zh-CN' }],
    ['phone-light', { viewport: PHONE, touch: true, theme: 'light' }],
  ]) {
    await t.step(name, async () => {
      const page = await t.open(o);
      if (!o.theme && (await page.$(':root[data-theme="light"]'))) await run(page, 'app.theme');
      await start(page, 'US:TEST', '1D');
      await run(page, 'indicator.removeAll');
      for (const [view, go, back] of VIEWS) {
        try {
          await go(page, Boolean(o.touch));
          await calm(page);
          await t.shot(page, `${name}-${view}`);
          for (const x of await rough(page, Boolean(o.touch))) found.push(`${name} ${view}: ${x}`);
        } catch (err) {
          found.push(`${name} ${view}: NOT REACHED ${String(err.message).split('\n')[0]}`);
        }
        await shut(page);
        await back?.(page);
      }
      await run(page, 'indicator.removeAll');
      await page.context().close();
    });
  }
  t.save('found.txt', found.join('\n'));
  t.equal(found.length, 0, `things that look wrong, all of them in found.txt: ${found.slice(0, 5).join(' | ')}; there are`);
}

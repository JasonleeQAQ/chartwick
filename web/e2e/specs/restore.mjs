import { damaged, fullLayout, random } from '../../src/testing/layouts.ts';
import { run } from '../chart.mjs';
import { PHONE, until } from '../lib.mjs';
import { clickEvery, longPress, readMenu, rightClick, spot } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

/** The symbols the fixture server has bars for. */
const known = (doc) => JSON.parse(JSON.stringify(doc).replaceAll('CME_MINI:ES1!', 'US:NVDA').replaceAll('TVC:GOLD', 'US:MSFT').replaceAll('TVC:SPX', 'US:TEST'));
const put = (page, kind, id, data) =>
  page.evaluate(async ([k, i, d]) => {
    const now = await fetch(`/api/docs/${k}`).then((r) => r.json());
    const rev = now.docs.find((x) => x.id === i)?.rev ?? 0;
    const r = await fetch(`/api/docs/${k}/${encodeURIComponent(i)}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rev, data: d }) });
    if (!r.ok) throw new Error(await r.text());
  }, [kind, id, data]);
const get = (page, kind, id) => page.evaluate(async ([k, i]) => (await (await fetch(`/api/docs/${k}/${encodeURIComponent(i)}`)).json()).data, [kind, id]);
/** Everything there: each chart has bars or says why not, and what is loaded later has come. */
const settled = (page) =>
  page.waitForFunction(() => {
    const w = window.__chartwick?.workspace;
    const cells = [...document.querySelectorAll('.cell')].filter((x) => !x.hidden);
    return w && cells.length > 0 && cells.every((x) => x.querySelector('.cell-notice.error:not([hidden])') || (x.querySelector('canvas') && x.querySelector('.cell-notice').hidden));
  });
const open = async (page, url, id) => {
  await page.goto('about:blank');
  const start = Date.now();
  await page.goto(`${url}/#layout=${id}`);
  await settled(page);
  return Date.now() - start;
};
const sorted = (o) => Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1));
const told = (page) => page.locator('.toast:has(.toast-action)');
const rows = (page) => page.locator('.left-list li').evaluateAll((l) => l.map((x) => x.querySelector('.left-text span').textContent));

/** Nothing that is stored may keep the page from opening, and what cannot be restored is not lost. */
export default async function (t) {
  const { url } = t.server;
  let page = await t.open();
  // A symbol or a script nobody has is refused by the server, and the browser reports that.
  t.expected.push(/status of (400|404|422|500|502)/);
  const whole = known(fullLayout());
  let usual = 0;

  await t.step('a whole layout opens and has nothing to say', async () => {
    await put(page, 'layout', 'whole', whole);
    usual = await open(page, url, 'whole');
    await page.waitForTimeout(1200);
    t.equal(await told(page).count(), 0, 'messages');
    t.equal(await page.evaluate(() => window.__chartwick.commands.enabled('layout.left')), false, 'the command');
    await t.shot(page, 'whole');
  });

  const hurt = structuredClone(whole);
  hurt.grid = '2v';
  hurt.later = { kept: true };
  Object.assign(hurt.charts[0], { type: 'hologram', session: 'overnight' });
  hurt.charts[0].settings.canvas.marginTop = 1e9;
  hurt.charts[0].indicators[0].styles.items['plot:0'].color = 'no colour';
  hurt.charts[0].indicators.splice(1, 0, { key: 'none', note: 'has no id' });
  hurt.charts[1].compares = 'US:MSFT';
  hurt.sync.time = 'yes';

  await t.step('a damaged one opens without the damaged parts, says so, and stores them again', async () => {
    await put(page, 'layout', 'hurt', hurt);
    await open(page, url, 'hurt');
    await told(page).waitFor();
    await t.shot(page, 'told');
    t.equal(await page.evaluate(() => [window.__chartwick.chart().type, window.__chartwick.chart().plugin('indicators').list().length]), ['candles', 4], 'the rest is there');
    // Something else changes, and all of it is stored.
    await run(page, 'chart.interval', { tf: '1h' });
    await until(page, async () => (await (await fetch('/api/docs/layout/hurt')).json()).data.charts[0].tf === '1h');
    const now = await get(page, 'layout', 'hurt');
    const [a, b] = [now.charts[0], hurt.charts[0]];
    t.equal([a.type, a.session, a.settings.canvas.marginTop, a.indicators.length, a.indicators[0].styles.items['plot:0'].color, a.indicators[1]], ['hologram', 'overnight', 1e9, 5, 'no colour', b.indicators[1]], 'what could not be restored');
    t.equal([now.charts[1].compares, now.sync.time, now.later], ['US:MSFT', 'yes', { kept: true }], 'the other chart and the layout');
  });

  await t.step('the list of it: remove one, change one, remove all', async () => {
    await page.click('.toast-action');
    await page.waitForSelector('.left-dialog');
    const all = await rows(page);
    t.equal(all.length, 7, `rows: ${all.join(' | ')}`);
    await t.shot(page, 'list');
    await page.keyboard.press('Escape');
    const menus = { chart: async () => rightClick(page, await spot(page, 'chart.empty')), name: () => page.click('[data-open="layouts"]', { button: 'right' }) };
    const seen = { failures: [], disabled: [], clicked: [] };
    for (const [name, open] of Object.entries(menus)) {
      await clickEvery(t, page, name, open, { 'layout.left': { after: async () => { await page.waitForSelector('.left-dialog'); await page.keyboard.press('Escape'); await page.waitForSelector('.left-dialog', { state: 'detached' }); } } }, seen, ['layout.left']);
    }
    t.equal([seen.failures, seen.clicked.length], [[], 2], 'from the menus');
    await run(page, 'layout.left');
    await page.locator('.left-list li', { hasText: 'Chart type' }).locator('.btn').click();
    await until(page, async () => (await (await fetch('/api/docs/layout/hurt')).json()).data.charts[0].type === 'candles');
    t.equal((await rows(page)).length, 6, 'one less');
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__chartwick.chart().settings.update({ canvas: { marginTop: 15 } }));
    await until(page, async () => (await (await fetch('/api/docs/layout/hurt')).json()).data.charts[0].settings.canvas.marginTop === 15);
    await run(page, 'layout.left');
    t.equal((await rows(page)).length, 5, 'what the user has changed is not missing any more');
    await page.click('.left-dialog .btn.danger');
    await page.locator('.dialog .btn.danger').last().click();
    await page.waitForSelector('.left-list', { state: 'detached' });
    await t.shot(page, 'all removed');
    await page.keyboard.press('Escape');
    await until(page, async () => typeof (await (await fetch('/api/docs/layout/hurt')).json()).data.sync.time === 'boolean');
    await open(page, url, 'hurt');
    await page.waitForTimeout(1500);
    t.equal(await told(page).count(), 0, 'messages after that');
  });

  await t.step('strange and randomly damaged layouts', async () => {
    const next = random(7);
    const list = [
      ['a text', 'layout'], ['a number', 5], ['a list', [1, 2]], ['nothing in it', {}], ['charts that are none', { charts: ['a', 7, null] }],
      ['an old one', { v: 1, charts: [{ symbol: 'US:TEST', interval: 'D', studies: ['ema'] }] }],
      ['a new one', { ...whole, version: 99, grid: '32', charts: [{ ...whole.charts[0], tf: '3Q', type: 'hologram', adj: 'inflation' }] }],
      ['a pane twice', { ...whole, charts: [{ ...whole.charts[0], panes: [...whole.charts[0].panes, ...whole.charts[0].panes] }] }],
      ['no panes', { ...whole, charts: [{ ...whole.charts[0], panes: [] }] }],
      ['a scale that is not there', { ...whole, charts: [{ ...whole.charts[0], secondScales: { 'ind:none': { mode: 'log', ratio: 1e300 } } }] }],
      ...Array.from({ length: 16 }, (_, i) => [`random ${i}`, damaged(whole, next)]),
    ];
    const slow = [];
    for (const [name, data] of list) {
      const before = t.problems.length;
      try {
        // Nobody has it open meanwhile: the page would save it, too.
        await page.goto(`${url}/api/state`);
        await put(page, 'layout', 'strange', data);
      } catch (err) {
        console.log(`    the server does not take "${name}": ${err.message.split('\n')[0]}`);
        continue;
      }
      const ms = await open(page, url, 'strange').catch(async (err) => {
        t.save('strange.json', JSON.stringify(data, null, 1));
        throw new Error(`"${name}" did not open: ${err.message}`);
      });
      await page.waitForTimeout(150);
      if (ms > usual + 4000) slow.push(`${name}: ${ms} ms`);
      if (t.problems.length > before) {
        t.save('strange.json', JSON.stringify(data, null, 1));
        throw new Error(`"${name}": ${t.problems.slice(before).join('; ')}`);
      }
    }
    t.equal(slow, [], `slower than usual (${usual} ms)`);
    await t.shot(page, 'strange');
  });

  await t.step('damaged drawings are left out alone, and stay stored', async () => {
    const at = (i) => ({ t: 1_700_000_000 + i * 86_400, p: 100 + i });
    const good = { id: 'good', tool: 'trendline', pane: 'main', points: [at(0), at(30)], style: {}, z: 0, createdAt: 1, sync: 'layout' };
    const items = [good, { ...good, id: 'new', tool: 'hyperline' }, { id: 'torn', tool: 'trendline', points: 'gone' }, { ...good, id: 'odd', style: { color: 5, width: 'wide', dash: {} } }];
    await put(page, 'layout', 'draw', { ...whole, grid: '1', charts: [{ id: 'c1', symbol: 'US:TEST', tf: '1D', type: 'candles', indicators: [] }] });
    await put(page, 'drawings', 'draw~US:TEST', { v: 1, items });
    await open(page, url, 'draw');
    await told(page).waitFor();
    t.equal(await page.evaluate(() => window.__chartwick.chart().plugin('drawings').list().map((d) => d.id)), ['good', 'odd'], 'on the chart');
    await page.click('.toast-action');
    t.equal((await rows(page)).length, 2, `rows: ${await rows(page)}`);
    await page.locator('.left-list li').first().locator('.btn').click();
    await until(page, async () => (await (await fetch('/api/docs/drawings/draw~US:TEST')).json()).data.items.length === 3);
    await page.keyboard.press('Escape');
  });

  // What is told is put together by a part of the page that loads by itself, as the drawings do.
  for (const [what, slow] of [['the drawings', /api\/docs\/drawings\/draw/], ['the list of drawings', /api\/docs\/drawings(\?|$)/], ['the later part of the page', /assets\/later-[^/]*\.js/]]) {
    await t.step(`damaged drawings are told of when ${what} come last`, async () => {
      const late = await page.context().newPage();
      let held = 0;
      await late.route(slow, async (route) => {
        held++;
        await new Promise((r) => setTimeout(r, 2500));
        await route.continue();
      });
      await open(late, url, 'draw');
      await told(late).waitFor();
      t.ok(held > 0, 'nothing was held back');
      t.equal(await late.evaluate(() => window.__chartwick.chart().plugin('drawings').list().map((d) => d.id)), ['good', 'odd'], 'on the chart');
      await late.click('.toast-action');
      t.equal((await rows(late)).length, 1, `rows: ${await rows(late)}`);
      await late.close();
    });
  }

  await t.step('a drawing that throws while it is painted: the others and the bars go on', async () => {
    const at = (i) => ({ t: 1_700_000_000 + i * 86_400, p: 100 + i });
    const base = { pane: 'main', style: {}, createdAt: 1, sync: 'layout' };
    const last = await page.evaluate(() => { const b = window.__chartwick.chart().data.allSourceBars(); return { t: b.at(-20).time, p: b.at(-1).close, from: b.at(-60).time }; });
    const items = [
      { ...base, id: 'icon', tool: 'icon', points: [{ t: last.t, p: last.p }], style: { angle: 30 }, z: 0 },
      { ...base, id: 'line', tool: 'trendline', points: [{ t: last.from, p: last.p * 0.97 }, { t: last.t, p: last.p * 1.02 }], z: 1 },
      { ...base, id: 'box', tool: 'rectangle', points: [{ t: last.from, p: last.p * 0.95 }, { t: last.t, p: last.p }], z: 2 },
    ];
    await put(page, 'drawings', 'draw~US:TEST', { v: 1, items });
    // Turns only what has an angle; the canvas is moved already then.
    const p2 = await page.context().newPage();
    await p2.addInitScript(() => {
      const real = CanvasRenderingContext2D.prototype.rotate;
      CanvasRenderingContext2D.prototype.rotate = function (a) {
        if (!window.whole && Math.abs(a - Math.PI / 6) < 1e-6) throw new Error('No turning.');
        real.call(this, a);
      };
    });
    await open(p2, url, 'draw');
    await told(p2).waitFor();
    t.ok((await told(p2).innerText()).includes('Icon'), await told(p2).innerText());
    // Were the canvas left moved, everything painted after the drawing would be somewhere else.
    await t.shot(p2, 'drawing throws');
    const lost = await p2.evaluate(() => {
      const all = [...document.querySelectorAll('.chart-canvas canvas')].map((c) => c.getContext('2d').getTransform());
      return all.filter((m) => m.e !== 0 || m.f !== 0 || m.b !== 0).length;
    });
    t.equal(lost, 0, 'canvases left moved');
    await p2.click('.toast-action');
    t.equal(await rows(p2), ['Drawing: Icon'], 'the list');
    await p2.evaluate(() => { window.whole = true; });
    await p2.locator('.left-head .btn').click();
    await p2.waitForFunction(() => window.__chartwick.commands.enabled('layout.left') === false);
    await p2.keyboard.press('Escape');
    t.equal(await p2.evaluate(() => window.__chartwick.chart().plugin('drawings').list().map((d) => d.id)), ['icon', 'line', 'box'], 'nothing is gone');
    await t.shot(p2, 'drawing again');
    await p2.close();
  });

  await t.step('damaged panels, a damaged replay and damaged choices of this browser', async () => {
    const p2 = await page.context().newPage();
    await p2.addInitScript(() => {
      if (location.protocol === 'about:') return;
      const bad = ['{"open":', '{"open":{"right":["x"],"bottom":9},"size":{"right":"wide","bottom":1e999},"place":{"watchlist":"left"},"below":{},"share":"half"}', '[1]', '7'];
      const n = Number(sessionStorage.getItem('turn') ?? 0);
      sessionStorage.setItem('turn', String(n + 1));
      for (const k of ['chartwick.panels', ...Object.keys(localStorage).filter((x) => x.startsWith('chartwick.'))]) localStorage.setItem(k, bad[n % bad.length]);
      sessionStorage.setItem('chartwick.replay', ['{"layout":', '{"layout":"draw","leader":"c1","symbol":"US:TEST","tf":"1D","grain":"","time":1e999,"start":5}', '{"layout":"draw","leader":"gone","symbol":"US:TEST","tf":"1D","grain":"","time":1700000000,"start":1700000000}', '7'][n % 4]);
    });
    for (let i = 0; i < 4; i++) {
      await open(p2, url, 'draw');
      t.equal(await p2.evaluate(() => [window.__chartwick.commands.enabled('replay.exit'), document.querySelectorAll('.replay-bar').length]), [false, 0], `replay ${i}`);
      for (const id of ['watchlist', 'details', 'alerts', 'objects', 'data', 'pine', 'paper']) {
        t.ok(await p2.evaluate((x) => (window.__chartwick.panels.open(x), window.__chartwick.panels.isOpen(x)), id), `${id} opens, ${i}`);
        await p2.waitForTimeout(120);
      }
      t.equal(await p2.locator('.panel-failed').count(), 0, `panels that failed, ${i}`);
      await p2.waitForTimeout(200);
    }
    await t.shot(p2, 'damaged browser');
    await p2.close();
    await page.evaluate(() => Object.keys(localStorage).filter((x) => x.startsWith('chartwick.')).forEach((k) => localStorage.removeItem(k)));
  });

  await t.step('templates: what can be used of them is applied', async () => {
    await put(page, 'chart_template', 'bad', { name: 7, type: 'line', typeOptions: { color: 'no colour', width: 3 }, settings: { canvas: { vertGrid: false, fontSize: 'big' } } });
    await put(page, 'indicator_template', 'bad', { name: 'Half', indicators: [{ id: 'lib:ema', key: 'x', visible: true, layer: 'top' }, 5] });
    await put(page, 'indicator_template', 'none', { name: 'None', indicators: 'gone' });
    await put(page, 'drawing_template', 'bad', { tool: 'trendline', name: ['x'], style: 4 });
    await open(page, url, 'draw');
    await page.waitForFunction(() => window.__chartwick.commands.enabled('indicator.template.apply', { id: 'none' }));
    await run(page, 'chart.template.apply', { id: 'bad' });
    t.equal(await page.evaluate(() => { const c = window.__chartwick.chart(); return [c.type, c.typeOptions().width, c.settings.get().canvas.vertGrid, c.settings.get().canvas.fontSize]; }), ['line', 3, false, 12], 'the look');
    await page.waitForSelector('.toast:has-text("bad")');
    await run(page, 'indicator.template.apply', { id: 'bad' });
    const list = () => page.evaluate(() => window.__chartwick.chart().plugin('indicators').list().map((i) => i.id));
    t.equal(await list(), ['lib:ema'], 'the indicators');
    await run(page, 'indicator.template.apply', { id: 'none' });
    t.equal(await list(), ['lib:ema'], 'an empty one takes nothing away');
    await page.waitForSelector('.toast:has-text("None")');
    await t.shot(page, 'templates');
  });

  await t.step('a damaged layout and damaged settings from a backup file', async () => {
    await put(page, 'layout', 'file', hurt);
    const file = await page.evaluate(async () => (await fetch('/api/backup?parts=settings,layouts,templates')).text());
    const x = JSON.parse(file);
    for (const d of x.docs) if (d.kind === 'layout' && d.id === 'whole') d.data = { ...hurt, name: { no: 'name' } };
    t.save('damaged.json', JSON.stringify(x));
    // Preferences of kinds nobody expects
    await page.evaluate(async () => {
      const s = await (await fetch('/api/state')).json();
      const bad = { layoutRecent: 5, chartTypes: { a: 1 }, intervals: 'none', indicatorFavorites: 7, recentSymbols: {}, 'drawing.lastStyle': 3, theme: 4 };
      window.__chartwick.store.update((x) => Object.assign(x.prefs, bad));
      return s.version;
    });
    await until(page, async () => (await (await fetch('/api/state')).json()).prefs.layoutRecent !== undefined);
    await run(page, 'layout.import');
    await page.setInputFiles('.backup-dialog input[type=file], input[type=file]', `${t.out}/damaged.json`).catch(async () => {
      const chooser = page.waitForEvent('filechooser');
      await run(page, 'layout.import');
      await (await chooser).setFiles(`${t.out}/damaged.json`);
    });
    await page.waitForSelector('.backup-dialog .dialog-foot .btn:last-child:not([disabled])');
    await Promise.all([page.waitForEvent('load'), page.click('.backup-dialog .dialog-foot .btn:last-child')]);
    await settled(page);
    await open(page, url, 'whole');
    await told(page).first().waitFor();
    t.equal(await page.evaluate(() => window.__chartwick.workspace.count), 2, 'charts');
    await page.click('[data-open="layouts"]');
    await page.waitForSelector('.layout-list, .menu-pop');
    await t.shot(page, 'from a file');
    await page.keyboard.press('Escape');
  });

  await t.step('one chart that cannot be made leaves the others alone', async () => {
    await put(page, 'layout', 'two', whole);
    await page.addInitScript(() => {
      const Real = window.ResizeObserver;
      window.ResizeObserver = class extends Real {
        observe(el, o) {
          if (!window.whole && el.closest?.('[data-cell="c2"]')) throw new Error('No room.');
          super.observe(el, o);
        }
      };
    });
    await open(page, url, 'two');
    const card = page.locator('[data-cell="c2"] .chart-error-card');
    await card.waitFor();
    await t.shot(page, 'one broken');
    await run(page, 'chart.interval', { tf: '4h' });
    await until(page, async () => (await (await fetch('/api/docs/layout/two')).json()).data.charts[0].tf === '4h');
    t.equal(sorted((await get(page, 'layout', 'two')).charts[1]), sorted(whole.charts[1]), 'the broken one is stored as it was');
    // The active chart is the broken one: bars, panels and menus have none to ask.
    await card.click({ position: { x: 5, y: 5 } });
    for (const id of ['panel.objects', 'panel.data', 'panel.details', 'panel.alerts', 'layout.list']) {
      await run(page, id);
      await page.waitForTimeout(250);
    }
    await page.keyboard.press('Escape');
    const box = await card.boundingBox();
    const menu = async () => { await rightClick(page, { x: box.x + 20, y: box.y + 12 }); };
    t.equal((await readMenu(page, menu)).filter((x) => !x.parent).slice(0, 2).map((x) => x.id), ['layout.again', 'layout.plain'], 'menu');
    const seen = { failures: [], disabled: [], clicked: [] };
    const charts = () => window.__chartwick.workspace.all().length;
    await clickEvery(t, page, 'broken chart', menu, {
      'layout.again': { after: async () => { await card.waitFor(); } },
      'layout.plain': { after: async () => { await card.waitFor(); t.equal(await page.evaluate(charts), 1, 'still broken'); } },
    }, seen, ['layout.again', 'layout.plain']);
    t.equal([seen.failures, seen.clicked.length], [[], 2], 'menu');
    await page.evaluate(() => { window.whole = true; });
    await page.click('[data-cell="c2"] .chart-error-retry');
    await until(page, () => window.__chartwick.workspace.all().length === 2 && window.__chartwick.workspace.all().every((c) => c.data.length > 0));
    await t.shot(page, 'both again');
  });

  await t.step('a start that fails offers a page without the last layout', async () => {
    await page.addInitScript(() => {
      if (location.protocol === 'about:') return;
      if (location.search.includes('empty') || sessionStorage.getItem('fine')) return void sessionStorage.setItem('fine', '1');
      const real = Element.prototype.append;
      Element.prototype.append = function (...x) {
        if (this.classList?.contains('grid')) throw new Error('No grid.');
        real.apply(this, x);
      };
    });
    // What was changed before is stored while the page closes.
    await page.goto(`${url}/api/state`);
    await page.waitForTimeout(500);
    const before = await get(page, 'layout', 'two');
    await page.goto(url);
    await page.waitForSelector('.auth-card');
    await t.shot(page, 'no start');
    t.equal(await page.locator('.auth-card .btn').allInnerTexts(), ['Retry', 'Open without the last layout'], 'what there is to do');
    await page.click('.auth-card .btn:not(.primary)');
    await settled(page);
    const id = await page.evaluate(() => window.__chartwick.workspace.id);
    t.ok(id && id !== 'two' && !(await page.evaluate(() => location.search)), `a new layout: ${id}`);
    await page.waitForTimeout(1500);
    t.equal(await get(page, 'layout', 'two'), before, 'the last one is as it was');
    await page.reload();
    await settled(page);
    t.equal(await page.evaluate(() => window.__chartwick.workspace.id), id, 'after a reload');
    await t.shot(page, 'without it');
  });

  await t.step('on a phone, in Chinese', async () => {
    page = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await put(page, 'layout', 'hurt', { ...hurt, active: 0 });
    await page.addInitScript(() => {
      const Real = window.ResizeObserver;
      window.ResizeObserver = class extends Real {
        observe(el, o) {
          if (el.closest?.('[data-cell="c2"]')) throw new Error('No room.');
          super.observe(el, o);
        }
      };
    });
    await open(page, url, 'hurt');
    await told(page).waitFor();
    await t.shot(page, 'phone told');
    await page.click('.toast-action');
    await page.waitForSelector('.left-dialog');
    await t.shot(page, 'phone list');
    t.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.left-dialog *')].every((e) => e.getBoundingClientRect().right <= innerWidth + 1)), 'nothing sticks out');
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__chartwick.workspace.step(1));
    const card = page.locator('[data-cell="c2"] .chart-error-card');
    await card.waitFor();
    const box = await card.boundingBox();
    await longPress(page, { x: box.x + 30, y: box.y + 20 });
    await page.waitForSelector('[data-item="layout.again"]');
    await t.shot(page, 'phone menu');
  });
}

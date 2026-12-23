import { strategyChecks } from './checks-strategy.mjs';
import { ready, until } from './lib.mjs';
import { tradeChecks } from './checks-trade.mjs';
import { clickItem, copies, dialog, drawn, readMenu } from './menus.mjs';

/** What each entry of the chart's menus has to do. `read` runs in the page. */

const setting = (path) => ({
  read: new Function('', `return window.__chartwick.chart().settings.get().${path}`),
});
const settingRadio = (path) => ({ ...setting(path), radio: true });
const scale = { read: () => window.__chartwick.chart().scales.snapshot(), radio: true };
const panes = { read: () => { const c = window.__chartwick.chart(); return [c.panes.ids(), c.panes.ids().map(c.panes.isCollapsed)]; } };
const indicators = { read: () => window.__chartwick.chart().snapshot().indicators };
const order = { read: () => window.__chartwick.chart().plugin('indicators').stack('main') };
const cells = { read: () => { const l = window.__chartwick.workspace.snapshot(); return [l.grid, l.active, l.charts.slice(0, window.__chartwick.workspace.count).map((c) => [c.id, c.symbol, c.tf])]; } };
const type = { read: () => window.__chartwick.chart().type, radio: true };
const priceIn = (item) => /([\d,]+\.\d+)$/.exec(item.label)?.[1].replace(/,/g, '');
const panel = { read: () => document.querySelector('.dock-right:not([hidden]) .panel:not([hidden])')?.dataset.panel ?? null, undo: false };

export const lists = () => JSON.parse(JSON.stringify(window.__chartwick.store.get().watchlists));

const TYPES = ['candles', 'hollow', 'bars', 'line', 'markers', 'step', 'area', 'baseline', 'columns', 'highlow', 'hlc', 'heikin', 'renko', 'volcandles', 'linebreak', 'kagi', 'pnf', 'range', 'footprint', 'tpo', 'svp'];

const compares = { read: () => window.__chartwick.chart().snapshot().compares ?? null };

/** Picks an average in the dialog and looks at what it averages; `source` runs in the page: the key the source has to have, null for the bars. */
const putOn = (source) => ({
  after: async (page, item) => {
    const list = () => page.evaluate(() => window.__chartwick.chart().plugin('indicators').list());
    const before = await list();
    const want = await page.evaluate(source, before.map((i) => i.key));
    await page.fill('.ind-dialog input', 'EMA');
    await page.click('.ind-row[data-id="lib:ema"]');
    await page.waitForFunction((n) => {
      const m = window.__chartwick.chart().plugin('indicators');
      return m.list().length === n + 1 && m.list().every((i) => m.problem(i.key) || m.result(i.key));
    }, before.length, { timeout: 25_000 });
    const added = (await list()).find((i) => !before.some((b) => b.key === i.key));
    const got = await page.evaluate((k) => { const m = window.__chartwick.chart().plugin('indicators'); return { problem: m.problem(k), last: m.result(k)?.plots[0]?.values.at(-1) }; }, added.key);
    const from = Object.values(added.sources ?? {}).map((s) => s.key);
    if (got.problem || !Number.isFinite(got.last)) throw new Error(`the average shows nothing: ${JSON.stringify(got)}`);
    if (want === null ? from.length > 0 : from.length !== 1 || !want.includes(from[0])) throw new Error(`it takes ${JSON.stringify(from)}, not ${JSON.stringify(want)}`);
    await run(page, 'edit.undo');
    await page.waitForFunction((n) => window.__chartwick.chart().plugin('indicators').list().length === n, before.length);
  },
});
const run = (page, id, arg) => page.evaluate(([x, a]) => window.__chartwick.commands.run(x, a), [id, arg]);
/** Prices in another currency or unit: other numbers, then the symbol as it was. */
const converted = {
  read: () => [window.__chartwick.chart().symbol],
  radio: true,
  undo: false,
  want: (item, before, now) => now[0] !== before[0],
  after: async (page, item, before) => {
    await ready(page);
    await page.evaluate((s) => window.__chartwick.workspace.setSymbol(s), before[0]);
    await page.waitForFunction((s) => window.__chartwick.chart().symbol === s && window.__chartwick.chart().info?.symbol === s, before[0]);
    await ready(page);
  },
};
const drawings = () => window.__chartwick.chart().plugin('drawings').list().map((d) => [d.id, d.tool, d.pane, d.points]);

/** The menu of a compared symbol. */
export const compareChecks = {
  'indicator.add': putOn(() => window.__chartwick.chart().plugin('compare').list().map((s) => `symbol:${s.symbol}`)),
};
/** The menu of the bars. */
export const seriesChecks = { 'indicator.add': putOn(() => null) };

/** Entries that go to a page of the markets: back to where the menu was. */
const leaves = (part) => {
  let tab = null;
  return {
    before: async (page) => { tab = await page.evaluate(() => (document.querySelector('.mk-page') ? localStorage.getItem('chartwick.markets.tab') : null)); },
    after: async (page) => {
      await page.waitForSelector(part);
      await page.evaluate((x) => (x ? window.__chartwick.commands.run('markets.view', { tab: x }) : window.__chartwick.commands.run('markets.close')), tab);
      await page.waitForSelector(part, { state: 'detached' });
    },
  };
};

export const chartChecks = {
  'options.payoff': leaves('.opt-part[data-part="payoff"]'),
  // Of some companies there are no reports: the page says so in place of the table.
  'graphs.add': leaves('.gr .gr-table tbody tr, .gr .gr-notes:not(:empty)'),
  'economy.country': leaves('.ec .ec-figures tr[data-id]'),
  'economy.open': leaves('.ec .ec-table tr[data-code], .ec .mk-notice:not([hidden])'),
  ...tradeChecks,
  ...strategyChecks,
  ...Object.fromEntries(TYPES.map((id) => [`chart.type.${id}`, type])),
  'chart.typeOptions': dialog(''),
  'chart.reset': {
    read: () => window.__chartwick.chart().moved,
    want: (_i, _b, now) => now === false,
    undo: false,
    after: (page) => page.evaluate(() => window.__chartwick.commands.run('chart.pageLeft')),
  },
  'chart.resetPrice': {
    read: () => window.__chartwick.chart().scalesMoved,
    want: (_i, _b, now) => now === false,
    undo: false,
    after: (page) => page.evaluate(() => window.__chartwick.chart().scales.set('main', { auto: false })),
  },
  'chart.resetTime': {
    before: async (page) => {
      await page.evaluate(() => window.__chartwick.commands.run('chart.pageLeft'));
      await page.waitForFunction(() => !window.__chartwick.chart().atLatest);
    },
    read: () => window.__chartwick.chart().atLatest,
    want: (_i, _b, now) => now === true,
    undo: false,
  },
  'chart.latest': {
    before: async (page) => {
      await page.evaluate(() => window.__chartwick.commands.run('chart.pageLeft'));
      await page.waitForFunction(() => !window.__chartwick.chart().atLatest);
    },
    read: () => window.__chartwick.chart().atLatest,
    want: (_i, _b, now) => now === true,
    undo: false,
  },
  'chart.goTo': dialog(''),
  'edit.undo': {
    ...setting('canvas.vertGrid'),
    before: (page) => page.evaluate(() => window.__chartwick.commands.run('chart.grid.vertical')),
    undo: false,
  },
  'edit.redo': {
    ...setting('canvas.vertGrid'),
    before: (page) => page.evaluate(() => { window.__chartwick.commands.run('chart.grid.vertical'); window.__chartwick.commands.run('edit.undo'); }),
  },
  'price.copy': copies((text, item) => text === /[\d,.]+$/.exec(item.label)?.[0].replace(/,/g, '')),
  'symbol.copy': copies((text) => /^[A-Z]+:/.test(text)),
  'symbol.search': dialog('.search-dialog'),
  'chart.interval': dialog(''),
  'symbol.info': dialog('', async (page) => {
    await page.waitForSelector('.info-list dt');
  }),
  'chart.crosshair.lock': {
    read: () => window.__chartwick.chart().lockedTime !== null,
    undo: false,
    after: async (page, item, before, t) => {
      const locked = await page.evaluate(() => { const c = window.__chartwick.chart(); return c.formatTime(c.lockedTime); });
      t.ok(item.label.endsWith(locked), `"${item.label}" locks at ${locked}`);
      const at = () => page.evaluate(() => window.__chartwick.chart().crosshair?.time);
      const want = await page.evaluate(() => window.__chartwick.chart().lockedTime);
      const box = await page.locator('.cell.active .chart-canvas, .grid.single .chart-canvas').first().boundingBox();
      await page.mouse.move(box.x + box.width * 0.2, box.y + 200);
      await drawn(page);
      const a = await at();
      t.equal(a, want, 'the crosshair is not on the locked bar');
      await page.mouse.move(box.x + box.width * 0.4, box.y + 260, { steps: 3 });
      await drawn(page);
      t.ok(a === (await at()), 'the locked line moved with the pointer');
      await page.evaluate(() => window.__chartwick.commands.run('chart.crosshair.lock'));
      await page.mouse.move(box.x + box.width * 0.6, box.y + 260, { steps: 3 });
      await drawn(page);
      t.ok(a !== (await at()), 'the line stayed locked');
    },
  },
  'chart.crosshair': settingRadio('canvas.crosshair'),
  'chart.crosshair.lines': settingRadio('canvas.crosshairLines'),
  'chart.zone': settingRadio('symbol.timezone'),
  'chart.currency': converted,
  'chart.unit': converted,
  'chart.session': {
    read: () => { const c = window.__chartwick.chart(); return [c.session ?? c.info.defaultSession, c.data.length > 0 && c.data.bars.slice(-60).map((b) => b.time % 86400).join() ]; },
    radio: true,
  },
  'chart.template.apply': { ...setting('canvas.vertGrid'), before: (page) => page.evaluate(() => window.__chartwick.chart().settings.get().canvas.vertGrid && window.__chartwick.commands.run('chart.grid.vertical')) },
  'chart.template.defaults': { ...setting('canvas.horzGrid'), before: (page) => page.evaluate(() => window.__chartwick.chart().settings.get().canvas.horzGrid && window.__chartwick.commands.run('chart.grid.horizontal')) },
  'chart.template.save': {
    after: async (page) => {
      await page.fill('.dialog input', 'Second template');
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.querySelector('.toast')?.textContent.includes('Second template'));
    },
  },
  'chart.template.toAll': {
    before: (page) => page.evaluate(() => { const [a, b] = window.__chartwick.workspace.all().map((c) => c.settings.get().canvas.vertGrid); if (a === b) window.__chartwick.commands.run('chart.grid.vertical'); }),
    read: () => window.__chartwick.workspace.all().map((c) => c.settings.get().canvas.vertGrid),
    want: (_i, _b, now) => new Set(now).size === 1,
  },
  'chart.template.delete': {
    after: async (page) => {
      const yes = page.locator('.dialog .btn.danger');
      if (await yes.count()) await yes.click();
    },
  },
  'chart.screenshot.save': {
    click: async (page, open, item, t) => {
      const [file] = await Promise.all([page.waitForEvent('download'), clickItem(page, open, item)]);
      t.ok(file.suggestedFilename().endsWith('.png'), 'no picture was saved');
    },
  },
  'chart.screenshot.copy': {
    before: (page) => page.evaluate(() => navigator.clipboard.writeText('nothing')),
    after: (page) => until(page, async () => (await navigator.clipboard.read())[0].types.includes('image/png'), undefined, { timeout: 5000 }),
  },
  'chart.settings': dialog('.settings-dialog', async (page, item, t) => {
    // Behind the switches of the price scale there is the page of the scales.
    if (item.label.startsWith('More settings')) t.equal(await page.locator('.dialog .settings-tabs [aria-selected="true"]').getAttribute('data-tab'), 'scales', 'page of the settings');
  }),
  'chart.series.hide': { read: () => window.__chartwick.chart().mainSeries().options().visible, undo: false, after: (page) => page.evaluate(() => window.__chartwick.commands.run('chart.series.hide')) },
  'chart.series.order': order,
  'chart.series.copy': {
    before: (page) => page.evaluate(() => localStorage.removeItem('chartwick.compare')),
    after: (page) => page.waitForFunction(() => localStorage.getItem('chartwick.compare')?.includes(window.__chartwick.chart().symbol)),
  },
  'drawing.place': {
    read: drawings,
    want: (item, before, now) => now.length === before.length + 1 && now.at(-1)[1] === (/vertical/i.test(item.label) ? 'vline' : 'hline'),
  },
  'chart.volume': setting('volume.visible'),
  'chart.adj': { read: () => { const c = window.__chartwick.chart(); return [c.adj ?? null, c.data.bars[0]?.open]; } },
  'chart.backAdjust': { read: () => { const c = window.__chartwick.chart(); return [c.adj ?? null, c.data.bars[0]?.open]; } },
  'chart.sessionBreaks': setting('events.sessionBreaks'),
  'chart.watermark': setting('canvas.watermark'),
  'chart.grid.vertical': setting('canvas.vertGrid'),
  'chart.grid.horizontal': setting('canvas.horzGrid'),
  'chart.line.alerts': setting('trading.alertLines'),
  'chart.line.lastPrice': setting('scales.priceLine'),
  'chart.label.lastPrice': setting('scales.lastPrice'),
  ...Object.fromEntries(['symbolName', 'countdown'].map((k) => [`chart.label.${k}`, setting(`scales.${k}`)])),
  ...Object.fromEntries(['prevClose', 'ext', 'bidAsk', 'highLow', 'average'].flatMap((k) => [[`chart.label.${k}`, setting(`scales.${k}Label`)], [`chart.line.${k}`, setting(`scales.${k}Line`)]])),
  'chart.plus': setting('scales.plus'),
  'chart.sessionShade': setting('events.sessionShade'),
  ...Object.fromEntries(['logo', 'market', 'changeColor', 'dayChange', 'folded', 'source', 'wrap'].map((k) => [`chart.status.${k}`, setting(`status.${k}`)])),
  'chart.tooltip': setting('status.tooltip'),
  'chart.cursor': settingRadio('canvas.cursor'),
  ...Object.fromEntries(['marks', 'earnings', 'dividends', 'splits', 'earningsLine', 'economic', 'news'].map((k) => [`chart.events.${k}`, setting(`events.${k}`)])),
  'chart.event.details': { after: async (page) => { await page.waitForSelector('.event-card'); await page.keyboard.press('Escape'); await page.waitForSelector('.event-card', { state: 'detached' }); } },
  'chart.event.goTo': {
    before: (page) => page.evaluate(() => window.__chartwick.commands.run('chart.zoomIn')),
    read: () => { const r = window.__chartwick.chart().lwc.timeScale().getVisibleLogicalRange(); return Math.round((r.from + r.to) / 2); },
    undo: false,
  },
  'chart.zoomBack': { read: () => window.__chartwick.chart().plugin('zoom-area').canGoBack, want: (_i, _b, now) => now === false, undo: false },
  'chart.scale.ratio': {
    after: async (page, _i, _b, t) => {
      await page.fill('.dialog input', '0.5');
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => window.__chartwick.chart().scales.get().ratio === 0.5);
      await page.evaluate(() => window.__chartwick.commands.run('edit.undo'));
      t.ok(await page.evaluate(() => window.__chartwick.chart().scales.get().ratio !== 0.5), 'undo left the ratio');
    },
  },
  'chart.table': dialog('.table-dialog', async (page) => { await page.waitForSelector('.data-table tbody tr'); }),
  'chart.csv': dialog('.csv-dialog'),
  'chart.screenshot.open': {
    click: async (page, open, item, t) => {
      const [tab] = await Promise.all([page.context().waitForEvent('page'), clickItem(page, open, item)]);
      await tab.waitForURL(/^blob:/);
      t.ok(await tab.evaluate(() => document.images[0]?.naturalWidth > 300), 'the new tab has no picture');
      await tab.close();
    },
  },
  'chart.screenshot.link': {
    before: (page) => page.evaluate(() => navigator.clipboard.writeText('nothing')),
    after: async (page) => {
      await until(page, async () => (await navigator.clipboard.readText()).includes('#picture='), undefined, { timeout: 15_000 });
      const link = await page.evaluate(() => navigator.clipboard.readText());
      await page.evaluate((h) => { location.hash = h; }, new URL(link).hash);
      await page.waitForFunction(() => document.querySelector('.picture-dialog img')?.naturalWidth > 300);
      await page.keyboard.press('Escape');
      await page.waitForSelector('.picture-dialog', { state: 'detached' });
    },
  },
  'chart.print': {
    before: (page) => page.evaluate(() => { window.printed = 0; window.print = () => { window.printed = document.querySelector('.print-sheet')?.naturalWidth ?? 0; }; }),
    after: (page) => page.waitForFunction(() => window.printed > 300 && !document.querySelector('.print-sheet')),
  },
  'chart.label.indicatorNames': setting('scales.indicatorNames'),
  'chart.label.indicatorValues': setting('scales.indicatorValues'),
  'chart.label.align': setting('scales.alignLabels'),
  'chart.status.title': setting('status.title'),
  'chart.status.ohlc': setting('status.ohlc'),
  'chart.status.change': setting('status.change'),
  'chart.status.volume': setting('status.volume'),
  'chart.status.indicators': setting('status.indicators'),
  'chart.status.indicatorInputs': setting('status.indicatorInputs'),
  'chart.status.indicatorValues': setting('status.indicatorValues'),
  'chart.scale.priceOnly': setting('scales.scalePriceOnly'),
  'chart.scale.left': setting('scales.side'),
  'chart.scale.right': setting('scales.side'),
  ...Object.fromEntries(['auto', 'lockRatio', 'invert'].map((k) => [`chart.scale.${k}`, { ...scale, radio: false }])),
  ...Object.fromEntries(['normal', 'percent', 'indexed', 'log'].map((k) => [`chart.scale.${k}`, scale])),
  'scale.merge': { read: () => { const c = window.__chartwick.chart(); return [c.scales.hasSecond(), c.settings.get().scales.side]; } },
  'compare.add': dialog('.search-dialog'),
  'compare.paste': compares,
  'compare.removeAll': compares,
  'compare.visible': compares,
  'compare.remove': compares,
  'compare.type': { ...compares, radio: true },
  'compare.move': compares,
  'compare.scale': { ...compares, radio: true },
  'compare.intervals': { ...compares, radio: true },
  'compare.settings': dialog('.settings-dialog'),
  'compare.order': {
    read: () => window.__chartwick.chart().plugin('compare').view('c1').series.seriesOrder(),
    undo: false,
    // Already at that end, it cannot move; so it starts from the other one.
    before: (page, item) => page.evaluate((up) => window.__chartwick.commands.run('compare.order', { ids: ['c1'], dir: up ? 'back' : 'front' }), /front|forward/i.test(item.label)),
  },
  'compare.copy': {
    before: (page) => page.evaluate(() => localStorage.removeItem('chartwick.compare')),
    after: (page) => page.waitForFunction(() => localStorage.getItem('chartwick.compare') !== null),
  },
  'compare.makeMain': { read: () => { const c = window.__chartwick.chart(); return [c.symbol, c.plugin('compare').list().map((s) => s.symbol)]; }, undo: false, after: async (page, _item, [main, [first, ...rest]]) => {
    // They change places.
    await until(page, (want) => { const c = window.__chartwick.chart(); return JSON.stringify([c.symbol, c.plugin('compare').list().map((s) => s.symbol)]) === want; }, JSON.stringify([first, [main, ...rest]]));
    await page.evaluate(() => { window.__chartwick.commands.run('edit.undo'); window.__chartwick.commands.run('edit.undo'); });
    await page.waitForTimeout(600);
  } },
  'pane.up': panes,
  'pane.down': panes,
  'pane.collapse': panes,
  'pane.maximise': { read: () => window.__chartwick.chart().panes.maximisedPane, undo: false, after: (page) => page.evaluate(() => window.__chartwick.chart().panes.maximise(null)) },
  'pane.resetHeights': {
    before: (page) => page.evaluate(() => { const c = window.__chartwick.chart(); c.panes.collapse(c.panes.ids().at(-1), true); }),
    ...panes,
    undo: false,
  },
  'pane.remove': panes,
  'pane.mergeUp': panes,
  'pane.mergeDown': panes,
  'indicator.add': dialog('.ind-dialog', (page) => page.waitForSelector('.ind-row')),
  'indicator.financials': dialog('.ind-dialog', (page) => page.waitForSelector('.ind-row')),
  'details.enlarge': dialog('.dt-dialog'),
  'indicator.paste': indicators,
  'indicator.addOn': putOn((keys) => keys),
  'indicator.template.save': {
    after: async (page) => {
      await page.fill('.dialog input', 'Second set');
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.querySelector('.toast')?.textContent.includes('Second set'));
    },
  },
  'indicator.template.apply': { ...indicators, before: (page) => page.evaluate(() => { const m = window.__chartwick.chart().plugin('indicators'); const last = m.list().at(-1); const n = (last.inputs?.len ?? 70) + 1; m.setInputs(last.key, { ...last.inputs, len: n, length: n, slow: n }); }) },
  'indicator.template.delete': { click: async (page, open, item) => { await clickItem(page, open, item); await page.click('.dialog .btn.danger'); }, after: (page) => page.waitForSelector('.toast') },
  'indicator.hideAll': indicators,
  'indicator.removeAll': indicators,
  'indicator.settings': dialog(''),
  'indicator.visible': indicators,
  'indicator.remove': indicators,
  'indicator.move': indicators,
  'indicator.order': { read: () => { const m = window.__chartwick.chart().plugin('indicators'); return window.__chartwick.chart().panes.ids().map((p) => m.stack(p)); } },
  'indicator.scale': { ...indicators, radio: true },
  'indicator.intervals': { ...indicators, radio: true },
  'indicator.reset': indicators,
  // The scan itself is operated in markets-pine.
  'markets.scanWith': {
    read: () => window.__chartwick.store.get().prefs['markets.scan']?.setup.id ?? '',
    undo: false,
    after: async (page) => {
      await page.waitForSelector('.scan-view');
      await page.evaluate(() => { window.__chartwick.commands.run('markets.close'); window.__chartwick.store.update((s) => { delete s.prefs['markets.scan']; }); });
    },
  },
  'indicator.clone': indicators,
  'indicator.copy': { before: (page) => page.evaluate(() => localStorage.removeItem('chartwick.indicator')), read: () => localStorage.getItem('chartwick.indicator') !== null, undo: false },
  'indicator.favorite': { read: () => window.__chartwick.store.get().prefs.indicatorFavorites ?? [], undo: false },
  'indicator.about': dialog('.about-dialog'),
  'indicator.source': {
    after: async (page) => {
      await page.waitForFunction(() => window.__chartwick.pine()?.script.source.includes('indicator('));
      await page.evaluate(() => window.__chartwick.panels.close('bottom'));
    },
  },
  'alert.create': dialog('', async (page, item, t) => {
    const price = priceIn(item);
    if (price) t.ok((await page.locator('.dialog input').evaluateAll((l) => l.map((x) => x.value))).includes(price), `the editor does not have the price ${price}`);
  }),
  'drawing.objects': { ...panel, after: (page) => page.evaluate(() => window.__chartwick.panels.open('watchlist')) },
  'panel.objects': { ...panel, after: (page) => page.evaluate(() => { const p = window.__chartwick.panels; if (innerWidth <= 1024) p.close('right'); else p.open('watchlist'); }) },
  'watchlist.add': { read: lists },
  'watchlist.addTo': { read: lists, radio: true },
  'watchlist.new': {
    read: lists,
    click: async (page, open, item) => {
      await clickItem(page, open, item);
      await page.fill('.dialog-form input', 'From the chart');
      await page.keyboard.press('Enter');
    },
    want: (_i, before, now) => now.length === before.length + 1 && now.at(-1).sections[0].symbols.length === 1,
  },
  'layout.maximise': { read: () => window.__chartwick.workspace.maximised, undo: false, after: (page) => page.evaluate(() => window.__chartwick.workspace.maximise(false)) },
  ...Object.fromEntries(['symbol', 'interval', 'crosshair', 'time', 'range', 'drawings'].map((k) => [`layout.sync.${k}`, { read: () => ({ ...window.__chartwick.workspace.sync }), undo: false, after: (page, item) => page.evaluate((id) => window.__chartwick.commands.run(id), item.id) }])),
  'layout.move': { ...cells, undo: false },
  'layout.group': { read: () => window.__chartwick.workspace.snapshot().charts.map((c) => c.group ?? null), undo: false, radio: true },
  'note.edit': {
    after: async (page) => {
      await page.fill('.note-dialog textarea', 'Watch the gap');
      await page.click('.note-dialog .btn.primary');
      await page.waitForSelector('.note-dialog', { state: 'detached' });
    },
  },
  'layout.copyTo': { ...cells, undo: false },
  'indicator.toLayout': { read: () => window.__chartwick.workspace.all().map((c) => c.snapshot().indicators.length) },
  'indicator.allToLayout': { read: () => window.__chartwick.workspace.all().map((c) => c.snapshot().indicators.length) },
  'layout.even': { read: () => window.__chartwick.workspace.uneven, undo: false },
  'layout.single': { ...cells, undo: false, want: (_i, _b, now) => now[0] === '1' },
  'layout.closeCell': { ...cells, undo: false, want: (_i, before, now) => now[2].length === before[2].length - 1 },
};

export { readMenu };

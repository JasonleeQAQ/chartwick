import { clickItem, copies } from './menus.mjs';
import { until } from './lib.mjs';
import { openTab, report } from './specs/strategy.mjs';

/** What the entries of the strategy tester have to do. `window.first` is the key of the strategy whose report is open between them. */

const run = (page, id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
export const plain = (read, more = {}) => ({ read, undo: false, ...more });
const indicators = () => window.__chartwick.chart().snapshot().indicators;
const view = () => window.__chartwick.store.get().prefs.strategyView ?? null;
const tab = () => document.querySelector('[data-panel="tester"] .st-tabs .tab.active')?.dataset.tab ?? null;
const files = { click: async (page, open, item, t) => {
  const [file] = await Promise.all([page.waitForEvent('download'), clickItem(page, open, item)]);
  await file.saveAs(`${t.out}/${item.id}${/\.\w+$/.exec(file.suggestedFilename())?.[0] ?? ''}`);
} };
/** Shows the report of the first strategy again. */
export const home = async (page) => {
  await page.evaluate(() => window.__chartwick.commands.run('strategy.open', { chart: window.__chartwick.chart(), ids: [window.first] }));
  await report(page);
};
const onTab = (id) => plain(tab, { before: (page) => openTab(page, id === 'overview' ? 'ratios' : 'overview'), want: (_i, _b, now) => now === id, after: home });
const closeDialog = async (page) => { await page.waitForSelector('.dialog'); await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('.dialog')); };

export const strategyChecks = {
  'strategy.open': plain(() => document.querySelector('[data-panel="tester"]') !== null && !document.querySelector('.dock-bottom').hidden, {
    before: (page) => page.evaluate(() => { if (!document.querySelector('.dock-bottom').hidden) window.__chartwick.panels.toggle('tester'); }),
    want: (_i, _b, now) => now === true,
  }),
  'strategy.settings': { after: closeDialog },
  'strategy.showProperties': onTab('properties'),
  'strategy.optimize': onTab('optimize'),
  'strategy.toTrade': plain(() => document.querySelectorAll('.st-row.selected').length, { before: (page) => openTab(page, 'overview'), want: (_i, _b, now) => now === 1 }),
  'strategy.range': plain(() => [document.querySelector('.st-dates').textContent, document.querySelector('[data-note="deep"]') !== null], { radio: true, after: async (page) => { await run(page, 'strategy.range', { range: 'chart' }); await report(page); } }),
  'strategy.export': files,
  'strategy.exportWorkbook': files,
  'strategy.exportTrades': files,
  'strategy.trials.export': files,
  'strategy.image.save': files,
  'strategy.image.copy': { after: (page) => until(page, async () => (await navigator.clipboard.read()).some((i) => i.types.includes('image/png')), undefined, { timeout: 4000 }) },
  'strategy.add': { after: closeDialog },
  'strategy.select': plain(() => document.querySelector('.st-name span').textContent, { after: home }),
  // Switched back, so that the marks are there for their own menu.
  'strategy.toggle': plain(view, {
    before: (page) => page.evaluate(() => { window.viewBefore = { ...window.__chartwick.store.get().prefs.strategyView }; }),
    after: (page) => page.evaluate(() => {
      const usual = { hold: true, drawdown: true, excursions: false, swings: false, marks: true, names: true, quantities: true, lines: true };
      const now = window.__chartwick.store.get().prefs.strategyView;
      for (const flag of Object.keys(usual)) if ((now[flag] ?? usual[flag]) !== (window.viewBefore[flag] ?? usual[flag])) window.__chartwick.commands.run('strategy.toggle', { flag });
    }),
  }),
  'strategy.view': plain(view, { radio: true }),
  'strategy.order.copy': copies((text) => text.split('\n').length >= 5),
  'strategy.trade.copy': copies((text) => text.length > 40),
  'strategy.trades.copy': copies((text) => text.split('\n').length > 10),
  'strategy.trial.copy': copies((text) => text.split('\n').length > 10),
  'strategy.trade.locate': plain(() => window.__chartwick.chart().visibleBars(), { before: (page) => run(page, 'chart.pageLeft') }),
  'strategy.sort': plain(() => document.querySelector('.st-row [data-column="time"]')?.textContent + document.querySelector('.st-grid-head .sorted')?.textContent, { radio: true, before: (page) => run(page, 'strategy.sort', { column: 'no', dir: 'desc' }) }),
  'strategy.column': plain(() => document.querySelectorAll('.st-grid-head .st-cell').length, { after: (page) => run(page, 'strategy.columns.all') }),
  'strategy.columns.all': plain(() => document.querySelectorAll('.st-grid-head .st-cell').length, { before: (page) => run(page, 'strategy.column', { column: 'fee' }) }),
  'strategy.trial.apply': plain(indicators, { after: async (page) => { await run(page, 'edit.undo'); await page.waitForSelector('.st-optimize .st-row'); } }),
  'panel.tall': plain(() => document.querySelector('.dock-bottom').offsetHeight, { after: (page) => page.evaluate(() => window.__chartwick.panels.setSize('bottom', null)) }),
};

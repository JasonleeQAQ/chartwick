import { plain } from './checks-panels.mjs';
import { clickItem, copies, dialog } from './menus.mjs';

/** What each entry on the tables and logs of scripts has to do. `read` runs in the page. */
const places = () => { const m = window.__chartwick.chart().plugin('indicators'); return m.list().map((i) => window.__chartwick.indicatorEdits().tablesAt(m, i.key)); };
const tableOrder = () => Array.from(document.querySelectorAll('.out-table tbody tr'), (r) => r.textContent);
const showsLog = () => document.querySelector('.dock:not([hidden]) .out .pine-log') !== null;

export const outputChecks = {
  'output.place': {
    read: places,
    radio: true,
    after: async (page, item, before) => {
      if (/below/i.test(item.label)) await page.waitForSelector('.dock:not([hidden]) .out-table td');
      else if (before.includes('below')) await page.waitForSelector('.out-table', { state: 'detached' });
    },
  },
  'output.open': plain(showsLog, { before: async (page) => {
    if (!(await page.evaluate(places)).includes('below')) return page.evaluate(() => window.__chartwick.panels.close('bottom'));
    await page.click('.out-views [data-view="table"]');
    await page.waitForSelector('.out-table td');
  }, after: (page) => page.evaluate(() => document.querySelector('.out-views:not([hidden]) [data-view="table"]')?.click()) }),
  'output.copy': copies((text) => text.includes('\t') && text.includes('Long')),
  'output.copyCell': copies((text, item) => item.label.includes(text)),
  'output.copyMarked': copies((text) => text.length > 0),
  'output.mark': plain(() => window.getSelection().toString(), { after: (page) => page.evaluate(() => window.getSelection().removeAllRanges()) }),
  'output.export': {
    click: async (page, open, item) => {
      const [file] = await Promise.all([page.waitForEvent('download'), clickItem(page, open, item)]);
      if (!file.suggestedFilename().endsWith('.csv')) throw new Error(file.suggestedFilename());
    },
  },
  'output.sort': plain(tableOrder, { radio: true, before: (page, item) => page.evaluate((none) => { const b = document.querySelector('.out-table th.sorted .th-btn'); if (b && !none) { b.click(); if (document.querySelector('.out-table th.sorted')) b.click(); } }, /order/i.test(item.label)) }),
  'output.source': {
    after: async (page) => {
      await page.waitForFunction(() => window.__chartwick.panels.isOpen('pine') && /table\.new/.test(window.__chartwick.pine()?.script.source ?? ''));
      await page.evaluate(() => window.__chartwick.panels.open('output'));
    },
  },
  'indicator.settings': dialog(''),
};

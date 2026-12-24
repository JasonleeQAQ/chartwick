import { dialog } from './menus.mjs';

/** What the entries of paper trading and of the replay have to do in the chart's menus; their own specs go further. */

const again = (page, item) => page.evaluate((id) => window.__chartwick.commands.run(id), item.id);
const pref = (key) => ({ read: new Function('', `return window.__chartwick.store.get().prefs['paper.${key}'] ?? null`), undo: false });
const shown = (key) => ({ read: new Function('', `return window.__chartwick.chart().settings.get().trading.${key}`) });

export const tradeChecks = {
  // The form of a new entry, or that of the first portfolio
  'portfolio.add': dialog('', async (page) => page.waitForSelector('.pf-dialog, .pf-settings')),
  'portfolio.marks': { read: () => window.__chartwick.store.get().prefs['portfolio.marks'] ?? false, undo: false, after: again },
  'paper.at': dialog('', async (page, item) => {
    const text = await page.locator('.dialog').innerText();
    const price = item.label.split('@')[1].trim();
    if (!text.includes(price)) throw new Error(`"${text}" is not about ${price}`);
  }),
  'paper.order': dialog('.paper-ticket'),
  'paper.pair': dialog('', async (page, item) => {
    const text = await page.locator('.dialog').innerText();
    const prices = item.label.match(/\d[\d,]*\.\d+/g) ?? [];
    if (prices.length !== 2 || !prices.every((p) => text.includes(p))) throw new Error(`"${text}" is not about "${item.label}"`);
  }),
  'paper.buttons': { ...pref('buttons'), after: again },
  'paper.spread': { ...pref('spread'), after: again },
  'paper.hide': { ...pref('hide'), after: again },
  'paper.confirm': { ...pref('confirm'), after: again },
  'paper.hotkeys': { ...pref('hotkeys'), after: again },
  'paper.unit': { ...pref('unit'), radio: true },
  'paper.lines.orders': shown('orders'),
  'paper.lines.positions': shown('positions'),
  'paper.marks': shown('executions'),
  'paper.reverseButton': shown('reverse'),
  'paper.align': { ...shown('align'), radio: true },
  'panel.paper': { read: () => window.__chartwick.panels.isOpen('paper'), undo: false, after: (page) => page.evaluate(() => window.__chartwick.panels.close('bottom')) },
  'panel.depth': { read: () => window.__chartwick.panels.isOpen('depth'), undo: false, after: (page) => page.evaluate(() => { const p = window.__chartwick.panels; if (innerWidth <= 1024) p.close('right'); else p.open('watchlist'); }) },
  'replay.fromHere': {
    read: () => window.__chartwick.chart().replay !== null,
    undo: false,
    after: async (page) => {
      await page.waitForSelector('.chart-strip *');
      await page.evaluate(() => window.__chartwick.commands.run('replay.exit'));
      await page.waitForFunction(() => { const c = window.__chartwick.chart(); return c.replay === null && c.data.length > 0; });
      // As it was before: scrolled back.
      await page.evaluate(() => window.__chartwick.commands.run('chart.pageLeft'));
    },
  },
};

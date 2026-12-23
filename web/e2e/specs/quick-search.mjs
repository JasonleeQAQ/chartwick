import { start } from '../chart.mjs';
import { ready, until } from '../lib.mjs';
import { rightClick, spot } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

/** One search for everything, the list of shortcuts, and notes on symbols. */
export default async function (t) {
  const page = await t.open();
  await start(page, 'US:TEST', '1h');
  await page.mouse.move(700, 300);
  const look = async (text) => {
    await page.keyboard.press('Control+k');
    await page.fill('.search-input', text);
  };

  await t.step('typed and entered before the code of the box is there', async () => {
    let hold = 0;
    const late = async (r) => { hold++; await new Promise((done) => setTimeout(done, 900)); await r.continue(); };
    await page.route(/assets\/(search|interval)-[^/]*\.js/, late);
    const shows = ([symbol, tf]) => { const c = window.__chartwick.chart(); return c.symbol === symbol && c.tf === tf && c.data.length > 0; };
    await page.keyboard.type('nvdx', { delay: 20 });
    await page.keyboard.press('Backspace');
    await page.keyboard.type('a');
    await page.keyboard.press('Enter');
    await page.waitForFunction(shows, ['US:NVDA', '1h']);
    await page.waitForFunction(() => !document.querySelector('.dialog'));
    await page.keyboard.type('15', { delay: 20 });
    await page.keyboard.press('Enter');
    await page.waitForFunction(shows, ['US:NVDA', '15m']);
    t.equal(hold, 2, 'files that were late');
    await page.unroute(/assets\/(search|interval)-[^/]*\.js/, late);
    await start(page, 'US:TEST', '1h');
  });

  await t.step('an indicator', async () => {
    await look('bollinger');
    await page.waitForSelector('.search-row[data-indicator]');
    await t.shot(page, 'indicator');
    const id = await page.locator('.search-row[data-indicator]').first().getAttribute('data-indicator');
    await page.locator('.search-row[data-indicator]').first().click();
    await page.waitForFunction((x) => window.__chartwick.chart().plugin('indicators').list().some((i) => i.id === x), id);
    t.equal(await page.locator('.search-dialog').count(), 0, 'open search windows');
  });

  await t.step('a drawing tool', async () => {
    await look('trend line');
    await page.click('.search-row[data-command="drawing.tool.trendline"], .search-row[data-command^="drawing.tool.trend"]');
    t.ok(await page.evaluate(() => window.__chartwick.commands.list().some((c) => c.id.startsWith('drawing.tool.trend') && c.checked?.())), 'the tool is not chosen');
    await page.keyboard.press('Escape');
  });

  await t.step('a setting: the window opens at its line', async () => {
    await look('watermark');
    const row = page.locator('.search-row[data-option="canvas.watermark"]');
    await row.waitFor();
    await t.shot(page, 'setting');
    await row.click();
    const line = page.locator('.settings-dialog .form-row[data-key="canvas.watermark"]');
    await line.waitFor();
    const seen = await line.evaluate((e) => { const r = e.getBoundingClientRect(); const p = e.closest('.settings-pane').getBoundingClientRect(); return r.top >= p.top && r.bottom <= p.bottom && e.contains(document.activeElement); });
    t.ok(seen, 'the line is out of sight or without the focus');
    await t.shot(page, 'setting-open');
    const was = await page.evaluate(() => window.__chartwick.chart().settings.get().canvas.watermark);
    await page.keyboard.press('Space');
    await page.waitForFunction((x) => window.__chartwick.chart().settings.get().canvas.watermark === !x, was);
    await page.keyboard.press('Escape');
  });

  await t.step('a command with the arrow keys and Enter', async () => {
    await look('data window');
    await page.waitForSelector('.search-row.selected[data-command]');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.panel[data-panel="data"]:not([hidden])');
  });

  await t.step('the list of shortcuts is searched by name and by key', async () => {
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('Control+/');
    await page.waitForSelector('.keys-dialog .key-row');
    const rows = () => page.locator('.keys-dialog .key-row:visible').count();
    const all = await rows();
    await page.keyboard.type('zoom');
    const some = await rows();
    t.ok(some > 0 && some < all / 4, `${some} of ${all} rows`);
    await t.shot(page, 'shortcuts');
    await page.fill('.keys-search', 'alt+g');
    t.equal(await rows(), 1, 'rows with Alt+G');
    await page.fill('.keys-search', 'nothing such');
    t.equal(await rows(), 0, 'rows for nonsense');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.keys-dialog', { state: 'detached' });
  });

  await t.step('a note on the symbol', async () => {
    const stored = () => page.evaluate(async () => (await (await fetch('/api/docs/note?full=1')).json()).docs?.map((d) => d.data?.text) ?? []);
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('Alt+n');
    await page.click('.note-dialog .btn:has-text("Insert date and price")');
    await page.keyboard.type('gap above the average');
    const text = await page.inputValue('.note-dialog textarea');
    t.ok(/\d{4}.*\d+\.\d+: gap above the average$/.test(text), `date and price: ${text}`);
    await t.shot(page, 'note');
    await page.keyboard.press('Control+Enter');
    await page.waitForSelector('.note-dialog', { state: 'detached' });
    await until(page, async () => (await (await fetch('/api/docs/note')).json()).docs?.length === 1);
    t.equal(await stored(), [text], 'notes on the server');
    await page.reload();
    await ready(page);
    await rightClick(page, await spot(page, 'chart.empty'));
    await page.click('.menu-item[data-item="note.edit"]:has-text("Edit note")');
    t.equal(await page.inputValue('.note-dialog textarea'), text, 'the note after a reload');
    await page.click('.note-dialog .btn.danger');
    await until(page, async () => ((await (await fetch('/api/docs/note')).json()).docs?.length ?? 0) === 0);
  });
}

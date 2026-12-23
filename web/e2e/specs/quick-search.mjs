import { start } from '../chart.mjs';
import { PHONE, ready, until } from '../lib.mjs';
import { clickItem, longPress, readMenu, rightClick, spot } from '../menus.mjs';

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
    t.ok((await page.locator('.note-dialog textarea').boundingBox()).height > 100, 'one line for a note of nine');
    await page.keyboard.press('Control+Enter');
    await page.waitForSelector('.note-dialog', { state: 'detached' });
    await until(page, async () => (await (await fetch('/api/docs/note')).json()).docs?.length === 1);
    t.equal(await stored(), [text], 'notes on the server');
    await page.reload();
    await ready(page);
    await rightClick(page, await spot(page, 'chart.empty'));
    await page.click('.menu-item[data-item="note.edit"]:has-text("Edit note")');
    t.equal(await page.inputValue('.note-dialog textarea'), text, 'the note after a reload');
    // With the chart as it is now: kept with the note, there after a reload, gone with it.
    const pictures = () => page.evaluate(async () => (await (await fetch('/api/docs/misc')).json()).docs?.filter((d) => d.id.startsWith('img-note-')).length ?? 0);
    await page.click('.note-dialog .btn:has-text("Add picture of the chart")');
    await page.waitForFunction(() => document.querySelector('.note-shot img')?.naturalWidth > 300);
    t.equal(await pictures(), 0, 'stored before it is saved');
    await t.shot(page, 'note-picture');
    await page.click('.note-dialog .btn.primary');
    await page.waitForSelector('.note-dialog', { state: 'detached' });
    t.equal(await pictures(), 1, 'stored');
    await page.reload();
    await ready(page);
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('Alt+n');
    await page.waitForFunction(() => document.querySelector('.note-shot img')?.naturalWidth > 300);
    t.equal(await page.inputValue('.note-dialog textarea'), text, 'the text beside it');
    await page.click('.note-shot-open');
    await page.waitForSelector('.picture-dialog img');
    await t.shot(page, 'note-picture-large');
    const large = await readMenu(page, async () => { await page.click('.picture-view', { button: 'right' }); await page.waitForSelector('.context-menu'); });
    t.equal(large.map((x) => x.id), ['note.picture.copy', 'note.picture.save'], 'menu of the large picture');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.picture-dialog', { state: 'detached' });

    // Every entry of its menu
    const menu = async () => { await page.click('.note-shot img', { button: 'right' }); await page.waitForSelector('.context-menu'); };
    const [open, copy, save, remove] = await readMenu(page, menu);
    t.equal([open, copy, save, remove].map((x) => x?.label), ['Show the picture large', 'Copy the picture', 'Save the picture', 'Remove the picture'], 'menu of a picture');
    await clickItem(page, menu, open);
    await page.waitForSelector('.picture-dialog img');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.picture-dialog', { state: 'detached' });
    await page.evaluate(() => navigator.clipboard.writeText('nothing'));
    await clickItem(page, menu, copy);
    await page.waitForSelector('.toast:has-text("Picture copied")');
    const copied = await page.evaluate(async () => { const [x] = await navigator.clipboard.read(); const b = await createImageBitmap(await x.getType('image/png')); return b.width; });
    t.ok(copied > 300, `the copy is ${copied} wide`);
    const [file] = await Promise.all([page.waitForEvent('download'), clickItem(page, menu, save)]);
    t.ok(/^TEST-1h-\d{4}-.*\.png$/.test(file.suggestedFilename()), file.suggestedFilename());
    await clickItem(page, menu, remove);
    t.equal([await page.locator('.note-shot').count(), await pictures()], [0, 1], 'gone from the note, on the server until it is saved');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.note-dialog', { state: 'detached' });

    // The same note on a phone, light and in Chinese
    const phone = await t.open({ viewport: PHONE, touch: true, lang: 'zh-CN', theme: 'light' });
    await start(phone, 'US:TEST', '1h');
    await phone.evaluate(() => window.__chartwick.commands.run('note.edit'));
    await phone.waitForFunction(() => document.querySelector('.note-shot img')?.naturalWidth > 300);
    await t.shot(phone, 'note-phone');
    const fits = await phone.evaluate(() => [document.querySelector('.note-dialog textarea').offsetHeight > 100, ...Array.from(document.querySelectorAll('.note-dialog .dialog-foot .btn'), (b) => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth; })]);
    t.equal(fits, [true, true, true, true, true], 'the height of the text, and buttons inside the screen');
    const at = await phone.locator('.note-shot img').boundingBox();
    const press = () => longPress(phone, { x: at.x + at.width / 2, y: at.y + at.height / 2 });
    t.equal((await readMenu(phone, press)).map((x) => x.label), ['放大查看', '复制图片', '保存图片', '移除这张图'], 'by long press');
    await press();
    await t.shot(phone, 'note-phone-menu');
    t.equal(await phone.evaluate(() => String(getSelection())), '', 'the long press marked a text');
    await phone.context().close();

    await page.keyboard.press('Alt+n');
    await page.waitForSelector('.note-shot');
    await page.click('.note-dialog .btn.danger');
    await until(page, async () => ((await (await fetch('/api/docs/note')).json()).docs?.length ?? 0) === 0);
    await until(page, async () => ((await (await fetch('/api/docs/misc')).json()).docs ?? []).every((d) => !d.id.startsWith('img-note-')));
  });
}

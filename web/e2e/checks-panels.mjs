import { readFileSync } from 'node:fs';
import { chartChecks, lists } from './checks.mjs';
import { clickItem, copies, dialog } from './menus.mjs';

/** What each entry of the menus beside the charts has to do. */

export const alertsNow = async () => (await (await fetch('/api/alerts')).json()).alerts.map((a) => [a.id, a.enabled, a.level]);
export const layouts = () => { const w = window.__chartwick.workspace; return [w.id, w.list().map((l) => [l.id, l.name])]; };
const active = () => { const s = window.__chartwick.store.get(); return s.watchlists.find((w) => w.id === s.activeWatchlist).sections; };

/** The page only has the rows near the visible ones, so their number says little. */
const openHeadings = () => Array.from(document.querySelectorAll('.wl-sec-toggle'), (b) => b.getAttribute('aria-expanded'));
const viewOf = () => window.__chartwick.store.get().prefs['watch.view'] ?? null;
const plainView = (page) => page.evaluate(() => window.__chartwick.store.update((s) => { delete s.prefs['watch.view']; }));
const pickedRows = () => document.querySelectorAll('.wl-row.picked').length;

/** Types a name into the dialog and confirms it. */
const named = (name, read) => ({
  read,
  undo: false,
  click: async (page, open, item) => {
    await clickItem(page, open, item);
    await page.fill('.dialog-form input', name);
    await page.keyboard.press('Enter');
  },
});
/** Confirms the question that follows. */
const confirmed = (read, more = {}) => ({
  read,
  undo: false,
  click: async (page, open, item) => {
    await clickItem(page, open, item);
    await page.click('.dialog .btn.danger');
  },
  ...more,
});
export const plain = (read, more = {}) => ({ read, undo: false, ...more });

export const run = (page, id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);
const symbolNow = () => window.__chartwick.chart().symbol;
export const openPine = (page) => page.evaluate(() => window.__chartwick.panels.open('pine')).then(() => page.waitForFunction(() => window.__chartwick.pine() !== null));
const source = () => window.__chartwick.pine().script.source;
const scriptName = () => window.__chartwick.pine().script.name;
const selected = () => window.getSelection().toString().length;
const caret = (page, line) => page.evaluate((n) => window.__chartwick.pine().goTo(n), line);
const undoText = (page) => page.evaluate(() => window.__chartwick.pine().text('undo'));
/** An entry before may have left a script that is not saved. */
const saved = (page) => page.evaluate(() => window.__chartwick.pine() && window.saveScript());
/** A new script, saved like a user does it. */
export const saveAs = async (page, name) => {
  await page.evaluate((n) => window.__chartwick.pine().reset(`//@version=6\nindicator("${n}")\nplot(close)\n`, n), name);
  await run(page, 'pine.save');
  await page.fill('.dialog input', name);
  // The list of scripts is read again: the menus know the new one then.
  await Promise.all([page.waitForResponse((r) => new URL(r.url()).pathname === '/api/indicators'), page.click('.dialog .btn.primary')]);
  await page.waitForFunction((n) => !document.querySelector('.dialog') && window.__chartwick.pine().script.id !== null && window.__chartwick.pine().script.name === n, name);
};
const drawer = () => window.__chartwick.pine().openTab;

/** The copy of an alert opens in the dialog once it is made. */
export const closeEditor = async (page) => {
  await page.waitForSelector('.alert-dialog');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.alert-dialog', { state: 'detached' });
};

export const isBelow = () => document.querySelector('.dt-below') !== null && !document.querySelector('.dt-below').hidden;

const chartsPref = () => window.__chartwick.store.get().prefs['markets.charts'] ?? { on: false, span: '3M', shape: 'line', with: ['volume', 'sma.50', 'sma.200'], across: 0, down: 0 };
/** How the screener shows its result; put back as it was */
const chartsCheck = plain(chartsPref, {
  radio: true,
  after: async (page, _item, before) => {
    if ((await page.evaluate(chartsPref)).on !== before.on) await run(page, 'markets.charts');
    await run(page, 'markets.chartsSpan', { span: before.span });
    await run(page, 'markets.chartsShape', { shape: before.shape });
    const { with: extra = [] } = await page.evaluate(chartsPref);
    for (const id of ['volume', 'sma.50', 'sma.200', 'ema.50', 'ema.200']) if (extra.includes(id) !== before.with.includes(id)) await run(page, 'markets.chartsWith', { id });
    await run(page, 'markets.chartsTiles', { across: before.across, down: before.down });
    await page.waitForFunction(() => document.querySelector('.mk-grid:not(.busy) .mk-row'));
  },
});

const displayPref = () => window.__chartwick.store.get().prefs['markets.display'] ?? {};
/** What is shown of a row; put back as it was */
const displayCheck = plain(displayPref, {
  radio: true,
  after: async (page, _item, before) => {
    const shown = { logo: true, name: true, kind: false, currency: false, money: 'USD', ...before };
    const now = { logo: true, name: true, kind: false, currency: false, money: 'USD', ...(await page.evaluate(displayPref)) };
    for (const part of ['logo', 'name', 'kind', 'currency']) if (now[part] !== shown[part]) await run(page, 'markets.display', { part });
    await run(page, 'markets.money', { money: shown.money });
  },
});

const pref = (key) => new Function('', `return window.__chartwick.store.get().prefs['${key}'] ?? null`);
export const forget = (key) => (page) => page.evaluate((k) => window.__chartwick.store.update((s) => { delete s.prefs[k]; }), key);
export const checks = {
  'markets.display': displayCheck,
  'markets.money': displayCheck,
  // What is typed there is in markets-conditions.
  'markets.columnOwn': dialog(''),
  'markets.charts': chartsCheck,
  'markets.chartsSpan': chartsCheck,
  'markets.chartsShape': chartsCheck,
  'markets.chartsWith': chartsCheck,
  'markets.chartsTiles': chartsCheck,
  'markets.saveColumns': dialog(''),
  'markets.beside': { after: async (page) => { await page.waitForSelector('.screen-side .mk-row'); await run(page, 'markets.screener'); await page.waitForSelector('.mk-page .mk-grid:not(.busy) .mk-row'); } },
  // --- The two bars
  'bar.hide': plain(pref('bars.top'), { after: forget('bars.top') }),
  'bar.part': plain(() => [window.__chartwick.store.get().prefs['bars.top'] ?? [], window.__chartwick.store.get().prefs['bars.status'] ?? []], { after: async (p) => { await forget('bars.top')(p); await forget('bars.status')(p); } }),
  'bar.all': plain(() => document.querySelectorAll('.bar-off[data-part]').length, { want: (_i, _b, now) => now === 0 }),
  'bar.interval': plain(pref('intervals'), { after: forget('intervals') }),
  'bar.intervals.reset': plain(pref('intervals'), { want: (_i, _b, now) => now === null }),
  'bar.type': plain(pref('chartTypes'), { after: forget('chartTypes') }),
  ...chartChecks,
  // --- Watchlist
  'watchlist.open': plain(symbolNow, { before: (page) => page.evaluate(() => window.__chartwick.workspace.setSymbol('US:TEST')) }),
  'symbol.openTab': {
    click: async (page, open, item, t) => {
      const [tab] = await Promise.all([page.context().waitForEvent('page'), clickItem(page, open, item)]);
      await tab.waitForFunction(() => window.__chartwick?.chart()?.data.length > 0);
      const got = await tab.evaluate(() => [window.__chartwick.workspace.loose, new URLSearchParams(location.hash.slice(1)).get('symbol') === window.__chartwick.chart().symbol]);
      t.equal(got, [true, true], 'the new tab');
      await tab.close();
    },
  },
  'layout.openInNewCell': plain(() => window.__chartwick.workspace.count, { after: (page) => run(page, 'layout.single') }),
  'layout.openIn': plain(() => window.__chartwick.workspace.places().map((c) => c.symbol), { after: (page) => page.evaluate(() => ['TVC:SPX', 'US:MSFT'].forEach((x, i) => window.__chartwick.workspace.openInCell(x, i))) }),
  'watchlist.move': plain(lists, { radio: true, after: (page) => page.evaluate(() => window.restoreLists()) }),
  'watchlist.shift': plain(lists, { after: (page) => page.evaluate(() => window.restoreLists()) }),
  'watchlist.label': { ...named('My label', lists), after: (page) => page.evaluate(() => window.restoreLists()) },
  'watchlist.addSymbol': dialog('.search-dialog'),
  'watchlist.section.here': { ...named('From here', lists), after: (page) => page.evaluate(() => window.restoreLists()) },
  'watchlist.sort': plain(active, { after: (page) => page.evaluate(() => window.restoreLists()) }),
  'watchlist.remove': plain(lists, { after: (page) => page.evaluate(() => window.restoreLists()) }),
  'watchlist.section.toggle': plain(openHeadings, { after: (page) => run(page, 'watchlist.section.toggle', { section: 1 }) }),
  'watchlist.section.closeAll': plain(() => document.querySelectorAll('.wl-row').length, { want: (_i, _b, now) => now === 0, after: (page) => run(page, 'watchlist.section.openAll') }),
  'watchlist.section.openAll': plain(openHeadings, { before: (page) => run(page, 'watchlist.section.toggle', { section: 2 }) }),
  'watchlist.section.move': plain(active, { after: (page) => page.evaluate(() => window.restoreLists()) }),
  'watchlist.section.rename': { ...named('Renamed', active), after: (page) => page.evaluate(() => window.restoreLists()) },
  'watchlist.section.add': { ...named('Fresh section', active), after: (page) => page.evaluate(() => window.restoreLists()) },
  'watchlist.section.delete': plain(active, { after: (page) => page.evaluate(() => window.restoreLists()) }),
  'watchlist.section.select': plain(pickedRows, { want: (_i, _b, now) => now > 0, after: (page) => run(page, 'watchlist.selectNone') }),
  'watchlist.select': plain(pickedRows, { want: (_i, _b, now) => now === 1, after: (page) => run(page, 'watchlist.selectNone') }),
  'watchlist.selectAll': plain(pickedRows, { after: (page) => run(page, 'watchlist.selectNone') }),
  'watchlist.selectNone': plain(pickedRows, { before: (page) => run(page, 'watchlist.selectAll'), want: (_i, _b, now) => now === 0 }),
  'watchlist.compare': {
    read: () => window.__chartwick.chart().plugin('compare').list().map((c) => c.symbol),
    before: (page) => page.evaluate(() => window.__chartwick.workspace.setSymbol('US:TEST')),
  },
  'watchlist.favorite': plain(() => window.__chartwick.store.get().prefs['watch.favorites'] ?? [], { after: (page, item) => (item.checked === 'true' ? undefined : page.evaluate(() => window.__chartwick.store.update((s) => { s.prefs['watch.favorites'] = []; }))) }),
  'watchlist.openDialog': dialog('.wl-dialog'),
  'markets.list': { after: async (page) => { await page.waitForSelector('.wt-row'); await run(page, 'markets.close'); await page.waitForSelector('.wt', { state: 'detached' }); } },
  'watchlist.switch': plain(() => { const s = window.__chartwick.store.get(); return s.prefs['watch.flagList'] ?? s.activeWatchlist; }, { radio: true, after: (page) => page.evaluate(() => window.restoreLists()) }),
  'watchlist.new': { ...named('Another list', lists), after: (page) => page.evaluate(() => window.restoreLists()) },
  'watchlist.rename': { ...named('New name', lists), after: (page) => page.evaluate(() => window.restoreLists()) },
  'watchlist.copy': { ...named('A copy', lists), after: (page) => page.evaluate(() => window.restoreLists()) },
  'watchlist.clear': confirmed(active, { want: (_i, _b, now) => now.every((s) => s.symbols.length === 0), after: (page) => page.evaluate(() => window.restoreLists()) }),
  'watchlist.delete': confirmed(lists, { after: (page) => page.evaluate(() => window.restoreLists()) }),
  'watchlist.addTo': plain(lists, { radio: true, after: (page) => page.evaluate(() => window.restoreLists()) }),
  'watchlist.add': plain(lists, { after: (page) => page.evaluate(() => window.restoreLists()) }),
  'watchlist.export': {
    click: async (page, open, item, t) => {
      const [file] = await Promise.all([page.waitForEvent('download'), clickItem(page, open, item)]);
      await file.saveAs(`${t.out}/list.txt`);
    },
  },
  'watchlist.flag': plain(() => window.__chartwick.store.get().prefs['watch.flags'] ?? {}, { after: (page) => page.evaluate(() => window.__chartwick.store.update((s) => { s.prefs['watch.flags'] = {}; })) }),
  'watchlist.column': plain(viewOf, { after: plainView }),
  'watchlist.column.move': plain(viewOf, { after: plainView }),
  'watchlist.column.hide': plain(viewOf, { after: plainView }),
  'watchlist.moveTo': plain(lists, { after: (page) => page.evaluate(() => window.restoreLists()) }),
  'watchlist.copySymbols': copies((text) => text.split(',').length > 1 && !/[\s]/.test(text)),
  'watchlist.paste': plain(lists, { before: (page) => page.evaluate(() => navigator.clipboard.writeText('NYSE:F, NYSE:GM')), after: (page) => page.evaluate(() => window.restoreLists()) }),
  'note.all': dialog('.note-all'),
  'watchlist.group': plain(viewOf, { radio: true, after: plainView }),
  'watchlist.part': plain(viewOf, { after: plainView }),
  'watchlist.table': plain(() => document.querySelector('.wl-cards') !== null, { after: plainView }),
  'details.enlarge': dialog('.dt-dialog'),
  'details.below': plain(isBelow, { after: (page) => run(page, 'details.below') }),
  'watchlist.order': plain(() => document.querySelector('.wl-head.on .wl-order')?.dataset.order ?? null, { after: (page) => run(page, 'watchlist.order.reset') }),
  'watchlist.import': plain(lists, {
    click: async (page, open, item, t) => {
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), clickItem(page, open, item)]);
      t.save('import.txt', '###Imported,NASDAQ:AAPL,US:MSFT');
      await chooser.setFiles(`${t.out}/import.txt`);
      await page.waitForSelector('.wl-import-result strong');
      await page.click('.dialog .btn.primary');
    },
    after: (page) => page.evaluate(() => window.restoreLists()),
  }),
  // --- Alerts
  'alert.open': plain(symbolNow, { before: (page) => page.evaluate(() => window.__chartwick.workspace.setSymbol('US:AAPL')) }),
  'alert.edit': dialog(''),
  'alert.toggle': plain(alertsNow),
  'alert.clone': plain(alertsNow, { after: closeEditor }),
  'alert.locate': { after: (page) => page.waitForSelector('.dock-right [data-panel="alerts"]:not([hidden])') },
  'alert.delete': plain(alertsNow, { after: (page) => page.evaluate(() => window.makeAlert()) }),
  'alert.resumeAll': plain(alertsNow, { before: (page) => page.evaluate(() => window.pauseOne()) }),
  'alert.pauseAll': plain(alertsNow, { after: (page) => run(page, 'alert.resumeAll') }),
  'alert.deleteInactive': confirmed(alertsNow, { before: (page) => page.evaluate(() => window.pauseOne()), after: (page) => page.evaluate(() => window.makeAlert()) }),
  'alert.log.export': {
    click: async (page, open, item, t) => {
      const [file] = await Promise.all([page.waitForEvent('download'), clickItem(page, open, item)]);
      t.ok(/\.csv$/.test(file.suggestedFilename()), `the log comes as ${file.suggestedFilename()}`);
    },
  },
  'alert.log.copy': copies((text) => text.length > 5),
  'alert.log.clear': confirmed(() => document.querySelectorAll('[data-panel="alerts"] .alert-card[data-log]').length),
  // --- Layouts
  'layout.open': plain(layouts, {
    radio: true, after: (page) => page.evaluate(() => window.__chartwick.workspace.open(window.home)) }),
  'layout.rename': named('Renamed layout', layouts),
  'layout.clone': { ...named('Cloned layout', layouts), after: (page) => page.evaluate(() => window.__chartwick.workspace.open(window.home)) },
  'layout.new': { ...named('Fresh layout', layouts), after: (page) => page.evaluate(() => window.__chartwick.workspace.open(window.home)) },
  'layout.save': { after: (page) => page.waitForSelector('.toast:has-text("is saved")') },
  'layout.autosave': plain(() => window.__chartwick.workspace.autosave, { after: (page) => run(page, 'layout.autosave') }),
  'layout.favorite': plain(() => window.__chartwick.store.get().prefs.layoutFavs ?? [], { after: (page, _item, before) => page.evaluate((x) => window.__chartwick.store.update((s) => { s.prefs.layoutFavs = x; }), before) }),
  'layout.list': { after: async (page) => { await page.waitForSelector('.layout-list'); await page.keyboard.press('Escape'); await page.waitForSelector('.layout-list', { state: 'detached' }); } },
  'app.tabTitle': plain(() => document.title),
  'app.tabColor': plain(() => [sessionStorage.getItem('chartwick.tabColor'), document.querySelector('link[rel="icon"]').href], {
    // Unlinked already, there would be nothing to do.
    before: (page, item) => run(page, 'app.tabColor', item.label === 'Not linked' ? { color: 'cyan' } : {}),
  }),
  'layout.copyLink': copies((text) => /#layout=[\w-]+$/.test(text)),
  'layout.openTab': {
    click: async (page, open, item, t) => {
      const [tab] = await Promise.all([page.context().waitForEvent('page'), clickItem(page, open, item)]);
      await tab.waitForFunction(() => window.__chartwick?.chart()?.data.length > 0);
      t.ok(new URL(tab.url()).hash === '', 'the address still names the layout');
      await tab.close();
    },
  },
  'layout.export': {
    click: async (page, open, item, t) => {
      const [file] = await Promise.all([page.waitForEvent('download'), clickItem(page, open, item)]);
      await file.saveAs(`${t.out}/layout.json`);
      t.equal(Object.keys(JSON.parse(readFileSync(`${t.out}/layout.json`, 'utf8'))).slice(0, 2), ['format', 'version'], 'the file begins with');
    },
  },
  'layout.import': {
    click: async (page, open, item, t) => {
      const file = await page.evaluate(async () => (await fetch(`/api/backup?layout=${window.home}`)).text());
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), clickItem(page, open, item)]);
      t.save('one-layout.json', file);
      await chooser.setFiles(`${t.out}/one-layout.json`);
      await page.waitForSelector('.backup-plan [data-part="layouts"]');
      await page.keyboard.press('Escape');
      await page.waitForSelector('.backup-plan', { state: 'detached' });
    },
  },
  'layout.delete': confirmed(layouts),
  'layout.reload': { read: () => window.__chartwick.chart().data.length > 0, undo: false },
  // --- Panels
  'panel.toggle': plain(() => document.querySelector('.dock-right').hidden, { after: (page) => page.evaluate(() => window.__chartwick.panels.open('watchlist')) }),
  'panel.resetSize': plain(() => document.querySelector('.dock-right').offsetWidth, { before: (page) => page.evaluate(() => window.__chartwick.panels.setSize('right', 420)) }),
  // --- Pine editor
  'pine.cut': plain(source, { before: (page) => run(page, 'pine.selectAll'), want: (_i, _b, now) => now === '', after: undoText }),
  'pine.copy': { ...copies((text) => text.includes('indicator(')), before: async (page) => { await page.evaluate(() => navigator.clipboard.writeText('nothing')); await run(page, 'pine.selectAll'); } },
  'pine.paste': plain(source, {
    // A right click into a selection keeps it, and pasting would then replace it.
    before: async (page) => { await caret(page, 1); await page.evaluate(() => navigator.clipboard.writeText('/*pasted*/')); },
    // Where the right click put the caret, as in any other editor.
    want: (_i, before, now) => now.includes('/*pasted*/') && now.replace('/*pasted*/', '') === before,
    after: undoText,
  }),
  'pine.selectAll': plain(selected, { before: (page) => caret(page, 1) }),
  'pine.toggleComment': plain(source, { before: (page) => caret(page, 3), want: (_i, before, now) => now.length === before.length + 3, after: undoText }),
  'pine.find': { after: async (page) => { await page.waitForSelector('.pine-text .cm-search'); await page.keyboard.press('Escape'); } },
  'pine.format': plain(source, { before: (page) => page.evaluate(() => { const e = window.__chartwick.pine(); e.reset(`${e.script.source}x=1+2\n`, e.script.name); }), want: (_i, _b, now) => now.includes('x = 1 + 2'), after: undoText }),
  'pine.changeAllOccurrences': { after: async (page) => { await page.waitForFunction(() => document.querySelectorAll('.pine-text .cm-cursor').length > 1); await caret(page, 1); } },
  'pine.goToDefinition': plain(() => document.querySelector('.pine-position').textContent),
  'pine.reference': { after: async (page) => { await page.waitForSelector('.pine-ref:not([hidden]) .pine-ref-item[open]'); await page.click('.pine-ref-head .icon-btn'); } },
  'pine.run': { after: (page) => page.waitForSelector('.pine-status.ok') },
  'pine.save': {
    click: async (page, open, item) => {
      const own = await page.evaluate(() => window.__chartwick.pine().script.id);
      await clickItem(page, open, item);
      if (!own) await page.click('.dialog .btn.primary');
    },
    after: (page) => page.waitForFunction(() => window.__chartwick.pine().script.id !== null && !window.__chartwick.pine().script.dirty),
  },
  'pine.saveAs': named('Saved under a name', scriptName),
  'pine.rename': named('Renamed script', scriptName),
  'pine.history': { ...dialog('.pine-history', (page) => page.waitForSelector('.pine-version[aria-selected="true"]')), before: saved },
  'pine.openDialog': plain(scriptName, {
    before: async (page) => { await saved(page); await page.evaluate(() => window.__chartwick.pine().reset('//@version=6\nindicator("x")\nplot(close)\n', 'x')); },
    click: async (page, open, item) => {
      await clickItem(page, open, item);
      const row = page.locator('.pine-open .pine-script').first();
      const id = await row.getAttribute('data-id');
      await row.click();
      await page.waitForFunction((x) => !document.querySelector('.dialog') && window.__chartwick.pine().script.id === x, id);
    },
  }),
  'pine.duplicate': plain(() => window.__chartwick.pine().script.id, { before: saved, want: (_i, _b, now) => now === null }),
  'pine.new': plain(source, { before: (page) => page.evaluate(() => window.__chartwick.pine().reset('//@version=6\nindicator("x")\nplot(close)\n', 'x')) }),
  'pine.open': plain(scriptName, { before: (page) => page.evaluate(() => window.__chartwick.pine().reset('//@version=6\nindicator("x")\nplot(close)\n', 'x')) }),
  'pine.discard': confirmed(source, { before: (page) => page.evaluate(() => window.__chartwick.pine().text('deleteLine')) }),
  'pine.delete': confirmed(async () => [window.__chartwick.pine()?.script.id, (await (await fetch('/api/scripts')).json()).scripts.length], { before: saved }),
  'pine.console.toggle': plain(drawer, { want: (_i, _b, now) => now === 'console', after: (page) => page.evaluate(() => window.__chartwick.pine().drawer(null)) }),
  'pine.palette': dialog('.search-dialog', (page) => page.waitForSelector('.command-row[data-command="pine.format"]')),
  ...Object.fromEntries(['window', 'tab'].map((k) => [`pine.detach.${k}`, {
    click: async (page, open, item, t) => {
      const [other] = await Promise.all([page.context().waitForEvent('page'), clickItem(page, open, item)]);
      await other.waitForSelector('.dock.is-full .pine-text .cm-content');
      if (k === 'window') await t.shot(other, 'pine-window');
      await other.close();
      await openPine(page);
    },
  }])),
  'pine.copySource': copies((text) => /(indicator|strategy|library)\(/.test(text)),
  'pine.renameScript': named('Renamed in the list', async () => (await (await fetch('/api/scripts')).json()).scripts.map((s) => s.name)),
  'pine.log.copy': copies((text) => text.length > 3),
  'pine.log.copyAll': copies((text) => text.split('\n').length > 1),
  'pine.log.bar': plain(() => window.__chartwick.chart().visibleTimeRange(), { before: (page) => run(page, 'chart.latest') }),
  'pine.log.line': plain(() => document.querySelector('.pine-position').textContent, { before: (page) => caret(page, 1) }),
  'pine.log.ofLine': plain(() => document.querySelector('.pine-log-line')?.hidden, { want: (_i, _b, now) => now === false, after: (page) => page.click('.pine-log-line') }),
  'pine.log.clear': plain(() => document.querySelectorAll('.pine-row.log').length, { want: (_i, _b, now) => now === 0 }),
};

/** Functions in the page that put lists and alerts back where a check needs them. */
export const serverHelpers = (page) =>
  page.evaluate(() => {
    /** The text in the editor becomes a saved script. */
    window.saveScript = async () => {
      const e = window.__chartwick.pine();
      if (e.script.id) return;
      const s = await (await fetch('/api/scripts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: e.script.name, source: e.script.source }) })).json();
      e.load({ id: s.id, name: s.name, source: s.source, own: true });
    };
    const { store, workspace } = window.__chartwick;
    window.home = workspace.id;
    const s = store.get();
    const second = { id: 'wl-second', name: 'Second list', sections: [{ name: 'ONE', symbols: [] }] };
    // A page before may have left it: the server refuses the same id twice.
    const kept = JSON.stringify([...s.watchlists.filter((w) => w.id !== second.id), second]);
    const first = s.activeWatchlist;
    window.restoreLists = () => store.update((x) => { x.watchlists = JSON.parse(kept); x.activeWatchlist = first; delete x.prefs['watch.flagList']; });
    window.restoreLists();
    const json = (path, method, body) => fetch(path, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }).then((r) => r.json());
    window.makeAlert = (level = 6300, symbol = 'TVC:SPX') => json('/api/alerts', 'POST', { symbol, kind: 'price', condition: 'crossing', level, frequency: 'once', note: 'made by the test', expiresAt: 0, enabled: true });
    window.dropLast = async () => { const l = (await json('/api/alerts', 'GET')).alerts.sort((a, b) => a.createdAt - b.createdAt); await json(`/api/alerts/${l.at(-1).id}`, 'DELETE'); };
    window.pauseOne = async () => { const a = (await json('/api/alerts', 'GET')).alerts[0]; await json(`/api/alerts/${a.id}`, 'PUT', { ...a, enabled: false }); };
  });

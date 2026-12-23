import { alertsNow, checks, closeEditor, openPine, plain, run, saveAs, serverHelpers } from '../checks-panels.mjs';
import { ready } from '../lib.mjs';
import { clickEvery, rightClick, spot } from '../menus.mjs';

export const serverArgs = ['-tick', '0'];

/** Every menu beside the charts: watchlist, alerts, layouts, panel buttons, Pine editor. */
export default async function (t) {
  const page = await t.open();
  const seen = { clicked: [], disabled: [], failures: [] };
  const on = (selector, n = 0) => async () => {
    await page.locator(selector).nth(n).click({ button: 'right' });
    await page.waitForSelector('.menu-pop');
  };
  const every = (name, open, own = {}, only = undefined) => t.step(name, () => clickEvery(t, page, name, open, { ...checks, ...own }, seen, only));
  const picture = async (name, open) => {
    await open();
    await t.shot(page, `menu-${name}`);
    await page.keyboard.press('Escape');
  };

  await serverHelpers(page);

  await picture('watch-row', on('.wl-row', 1));
  await every('watchlist.row', on('.wl-row', 1));
  await run(page, 'layout.openInNewCell', { symbol: 'US:MSFT' });
  // Row 0 is in neither chart, so each place shows something new.
  await picture('watch-row-two-charts', on('.wl-row', 0));
  await every('watchlist.row, two charts', on('.wl-row', 0), {}, ['layout.openIn']);
  await run(page, 'layout.single');
  await every('watchlist.section', on('.wl-sec-header', 1));
  await picture('watch-header', on('.wl-cols'));
  await every('watchlist.header', on('.wl-cols'));
  await run(page, 'watchlist.section.closeAll');
  // Groups by what the symbols are: nothing in the list itself changes.
  await run(page, 'watchlist.section.openAll');
  await run(page, 'watchlist.group', { group: 'industry' });
  await page.waitForFunction(() => document.querySelectorAll('.wl-sec-header').length > 3 && !document.querySelector('.wl-sec-name').textContent.includes('Not known'));
  const industries = { after: (p) => p.evaluate(() => window.__chartwick.store.update((s) => { s.prefs['watch.view'] = { group: 'industry' }; })) };
  const closedOnes = () => document.querySelectorAll('.wl-sec-toggle[aria-expanded="false"]').length;
  const openAgain = { after: (p) => run(p, 'watchlist.section.openAll') };
  await picture('watch-industry', on('.wl-sec-header', 1));
  await every('watchlist.group', on('.wl-sec-header', 1), {
    ...Object.fromEntries(['watchlist.column', 'watchlist.group', 'watchlist.part', 'watchlist.table'].map((id) => [id, { ...checks[id], ...industries }])),
    'watchlist.section.toggle': plain(closedOnes, { want: (_i, _b, now) => now === 1, ...openAgain }),
    'watchlist.section.closeAll': plain(() => document.querySelectorAll('.wl-row').length, { want: (_i, _b, now) => now === 0, ...openAgain }),
  });
  await run(page, 'watchlist.section.closeAll');
  await every('watchlist.group, all closed', on('.wl-sec-header', 1), { 'watchlist.section.openAll': plain(closedOnes, { want: (_i, _b, now) => now === 0 }) }, ['watchlist.section.openAll']);
  await page.evaluate(() => window.__chartwick.store.update((s) => { delete s.prefs['watch.view']; }));
  await run(page, 'watchlist.section.closeAll');
  await every('watchlist.section, all closed', on('.wl-sec-header', 1), {}, ['watchlist.section.openAll']);

  // Several: the entries delete and pause some of them.
  for (const level of [20000, 20100, 20200, 20300]) await page.evaluate((l) => window.makeAlert(l, 'TVC:SPX'), level);
  await page.evaluate(() => window.__chartwick.panels.open('alerts'));
  await page.waitForSelector('.alert-card[data-alert]');
  await picture('alert-row', on('.alert-card[data-alert]'));
  await every('alert.item', on('.alert-card[data-alert]'));
  for (const id of ['alert.resumeAll', 'alert.deleteInactive']) {
    await page.evaluate(() => window.pauseOne());
    await page.waitForFunction((x) => window.__chartwick.commands.enabled(x), id);
    await every(`alert.item, one paused: ${id}`, on('.alert-card[data-alert]'), {}, [id]);
  }

  await page.evaluate(async () => {
    const c = window.__chartwick.chart();
    const r = c.scales.api('main').getVisibleRange();
    await window.makeAlert(Math.round((r.from + (r.to - r.from) * 0.8) * 100) / 100, c.symbol);
  });
  await page.waitForTimeout(500);
  const line = async () => rightClick(page, await spot(page, 'alertLine'));
  await picture('alert-line', line);
  await every('alertLine', line, {
    'alert.delete': plain(alertsNow),
    'alert.clone': plain(alertsNow, { after: (p) => closeEditor(p).then(() => p.evaluate(() => window.dropLast())) }),
  });

  await picture('panel-tab', on('.rail .panel-btn'));
  await page.evaluate(() => window.__chartwick.panels.open('watchlist'));
  await every('panel.tab', on('.rail [data-panel-button="watchlist"]'));
  // The tab of a closed panel, and that of the upper one of two.
  const open = () => JSON.stringify([window.__chartwick.panels.current('right'), window.__chartwick.panels.below]);
  const back = (below) => (p) => p.evaluate((b) => { const { panels } = window.__chartwick; panels.setBelow(null); panels.open('watchlist'); panels.setBelow(b); }, below);
  await every('panel.tab (closed)', on('.rail [data-panel-button="alerts"]'), { 'panel.toggle': plain(open, { after: back(null) }), 'panel.below': plain(open, { after: back(null) }) });
  await page.evaluate(() => window.__chartwick.panels.setBelow('objects'));
  await every('panel.tab (two)', on('.rail [data-panel-button="watchlist"]'), { 'panel.toggle': plain(open, { after: back('objects') }), 'panel.swap': plain(open, { after: back('objects') }) });
  await page.evaluate(() => window.__chartwick.panels.setBelow(null));

  await page.evaluate(() => window.__chartwick.panels.open('watchlist'));
  await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:TEST'));
  await ready(page);
  await picture('layout-tab', on('.layout-btn'));
  await every('layout.tab', on('.layout-btn'));

  await openPine(page);
  await page.waitForSelector('.pine-text .cm-content');
  await page.evaluate(() => window.__chartwick.panels.setSize('bottom', 420));
  await page.evaluate(async () => {
    const e = window.__chartwick.pine();
    e.reset('//@version=6\nindicator("Menus")\nlen = input.int(5)\nif bar_index % 50 == 0\n    log.info("bar {0}", bar_index)\nplot(ta.sma(close, len))\n', 'Menus');
    await window.saveScript();
  });
  // On a word in the last line; entries before may have opened another script.
  const word = (wanted) => async () => {
    const at = await page.evaluate((wanted) => {
      const line = Array.from(document.querySelectorAll('.pine-text .cm-line')).find((l) => /^(\/\/ )?plot\(/.test(l.textContent));
      const name = line.textContent.includes(wanted) ? wanted : 'plot';
      const walk = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const i = n.textContent.indexOf(name);
        if (i < 0) continue;
        const r = document.createRange();
        r.setStart(n, i);
        r.setEnd(n, i + name.length);
        const b = r.getBoundingClientRect();
        return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      }
      return null;
    }, wanted);
    await page.mouse.click(at.x, at.y, { button: 'right' });
    await page.waitForSelector('.menu-pop');
  };
  await picture('pine', word('len'));
  await every('pine.editor, a word of the language', word('sma'), {}, ['pine.reference']);
  await every('pine.editor text', word('len'));
  await page.evaluate(() => { const e = window.__chartwick.pine(); e.goTo(3); e.text('deleteLine'); });
  await every('pine.editor, changed', on('.pine-status'), {}, ['pine.discard']);
  await page.evaluate(() => { window.__chartwick.pine().reset('//@version=6\nindicator("Menus")\nif bar_index % 50 == 0\n    log.info("bar {0}", bar_index)\nplot(close)\n', 'Menus'); return window.saveScript(); });
  await every('pine.editor bar', on('.pine-status'));
  for (const name of ['OLDER', 'NEWER']) await saveAs(page, name);
  await every('pine.editor bar, recent scripts', on('.pine-status'), {}, ['pine.open']);
  await every('pine.editor text, recent scripts', word('close'), {}, ['pine.open']);

  await page.evaluate(() => { const e = window.__chartwick.pine(); e.reset('//@version=6\nindicator("Menus")\nif bar_index % 50 == 0\n    log.info("bar {0}", bar_index)\nplot(close)\n', 'Menus'); e.drawer('console'); return e.run(); });
  await page.waitForSelector('.pine-row.log');
  // The newest row is in view: scrolling closes menus.
  const newest = on('.pine-row.log:last-child');
  await picture('console', newest);
  await every('pine.console', newest);
  await page.evaluate(() => { const e = window.__chartwick.pine(); e.reset('//@version=6\nindicator("Menus")\nplot(closs)\n', 'Menus'); e.drawer('problems'); });
  await page.waitForSelector('.pine-row.error');
  await every('pine.problem', on('.pine-row.error'));

  await page.evaluate(() => window.saveScript());
  const listed = async () => {
    if ((await page.locator('.pine-open').count()) === 0) await run(page, 'pine.openDialog');
    await page.locator('.pine-script').first().click({ button: 'right' });
    await page.waitForSelector('.menu-pop');
  };
  await picture('script', listed);
  await every('pine.script', listed, {
    'pine.open': { after: (p) => p.waitForFunction(() => window.__chartwick.pine().script.id !== null) },
    'indicator.add': plain(() => window.__chartwick.chart().snapshot().indicators.length),
  });

  t.save('clicked.txt', [...seen.clicked, '', 'Greyed out:', ...seen.disabled].join('\n'));
  console.log(`  ${seen.clicked.length} entries clicked, ${seen.disabled.length} greyed out`);
  if (seen.failures.length > 0) throw new Error(`${seen.failures.length} entries failed:\n    ${seen.failures.join('\n    ')}`);
}

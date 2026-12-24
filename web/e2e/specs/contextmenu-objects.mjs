import { checks, layouts, plain, run, serverHelpers } from '../checks-panels.mjs';
import { ready } from '../lib.mjs';
import { clickEvery } from '../menus.mjs';
import { prepare } from './contextmenu.mjs';

/** Menus of things that stand for others: the object tree, stored layouts, a chart that failed, alerts that went off. */
export default async function (t) {
  const page = await t.open();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await serverHelpers(page);
  await prepare(page);
  const seen = { clicked: [], disabled: [], failures: [] };
  const on = (selector) => async () => {
    await page.locator(selector).first().click({ button: 'right' });
    await page.waitForSelector('.menu-pop');
  };
  const every = (name, open, own = {}, only = undefined) => t.step(name, () => clickEvery(t, page, name, open, { ...checks, ...own }, seen, only));
  const picture = async (name, open) => {
    await open();
    await t.shot(page, `menu-${name}`);
    await page.keyboard.press('Escape');
  };
  const tree = (id) => async () => {
    await page.evaluate(() => window.__chartwick.panels.open('objects'));
    await on(`.tree-row[data-object="${id}"]`)();
  };

  await picture('tree-indicator', tree('ind-2'));
  await every('objectTree.item (RSI)', tree('ind-2'));
  await every('objectTree.item (main series)', tree('main'));
  // With the bars in front, the entries that were greyed out have something to do.
  await run(page, 'chart.series.order', { dir: 'front' });
  await every('objectTree.item (main series, in front)', tree('main'), {}, ['chart.series.order']);
  await every('objectTree.item (EMA, behind the bars)', tree('ind-1'), {}, ['indicator.order']);
  await run(page, 'edit.undo');

  await run(page, 'layout.clone', { id: await page.evaluate(() => window.home) });
  await page.fill('.dialog input', 'Another layout');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__chartwick.workspace.name === 'Another layout');
  await page.evaluate(() => window.__chartwick.workspace.open(window.home));
  await ready(page);
  const stored = (name) => async () => {
    await page.keyboard.press('Escape');
    if ((await page.locator('.layout-row').count()) === 0) await page.click('.layout-btn');
    await page.locator('.layout-row', { hasText: name }).first().click({ button: 'right' });
    await page.waitForSelector('.context-menu');
  };
  await picture('layout-item', stored('Another layout'));
  const home = (p) => p.evaluate(() => window.__chartwick.workspace.open(window.home));
  await every('layout.item', stored('Another layout'), {
    'layout.rename': { ...checks['layout.rename'], after: (p) => p.evaluate(() => { const w = window.__chartwick.workspace; return window.__chartwick.layoutEdits().renameLayout(w.list().find((l) => l.name === 'Renamed layout').id, 'Another layout'); }) },
    'layout.open': plain(layouts, { after: home }),
  });
  await page.keyboard.press('Escape');

  t.expected.push(/status of (400|404|502)/);
  const none = (r) => r.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"no bars of this interval"}' });
  await page.route('**/api/bars?*', none);
  await page.evaluate(() => window.__chartwick.workspace.setInterval('45m'));
  await page.waitForSelector('.cell-notice.error .chart-error-card');
  await t.step('indicators keep their names without bars', () =>
    page.waitForFunction(() => {
      const names = Array.from(document.querySelectorAll('.legend-row[data-row] .legend-title'), (e) => e.textContent);
      return names.includes('RSI') && !document.body.innerText.includes('lib:');
    }, undefined, { timeout: 10_000 }));
  await t.shot(page, 'error-card');
  await every('layout.cell', on('.chart-error-title'), {
    'layout.reload': plain(() => window.reloads, {
      before: (p) => p.evaluate(() => {
        window.reloads = 0;
        window.stopCounting?.();
        window.stopCounting = window.__chartwick.chart().events.on('status', (s) => (window.reloads += s.state === 'loading' ? 1 : 0));
      }),
      after: (p) => p.waitForSelector('.cell-notice.error .chart-error-card'),
    }),
  });
  await page.unroute('**/api/bars?*', none);
  await page.evaluate(() => window.__chartwick.workspace.setInterval('1h'));
  await ready(page);

  /** The price goes through an alert. */
  const goOff = async () => {
    await page.evaluate(async () => {
      const c = window.__chartwick.chart();
      const level = c.data.bars.at(-1).close;
      await window.makeAlert(level, c.symbol);
      window.__chartwick.panels.open('alerts');
      for (const by of [0.999, 1.001]) {
        await fetch('/__fixture/price', { method: 'POST', body: JSON.stringify({ symbol: c.symbol, price: level * by }) });
        await new Promise((r) => setTimeout(r, 400));
      }
    });
    await page.click('[data-panel="alerts"] [role="tab"]:nth-child(2)');
    await page.waitForSelector('.alert-card[data-log]', { timeout: 60_000 });
  };
  await goOff();
  await picture('alert-log', on('.alert-card[data-log]'));
  await every('alert.logRow', on('.alert-card[data-log]'), {
    'alert.open': plain(() => window.opened, {
      before: (p) => p.evaluate(() => {
        window.opened = 0;
        window.stopOpened?.();
        window.stopOpened = window.__chartwick.chart().events.on('status', () => (window.opened += 1));
        return window.__chartwick.workspace.setSymbol('US:AAPL');
      }).then(() => p.evaluate(() => (window.opened = 0))),
      after: (p) => p.waitForFunction(() => window.__chartwick.chart().symbol === 'US:TEST'),
    }),
    'alert.log.remove': plain(() => document.querySelectorAll('.alert-card[data-log]').length, { want: (_i, before, now) => now === before - 1, after: goOff }),
    'alert.log.clear': {
      ...checks['alert.log.clear'],
      read: () => document.querySelectorAll('.alert-card[data-log]').length,
    },
  });

  t.save('clicked.txt', [...seen.clicked, '', 'Greyed out:', ...seen.disabled].join('\n'));
  console.log(`  ${seen.clicked.length} entries clicked, ${seen.disabled.length} greyed out`);
  if (seen.failures.length > 0) throw new Error(`${seen.failures.length} entries failed:\n    ${seen.failures.join('\n    ')}`);
}

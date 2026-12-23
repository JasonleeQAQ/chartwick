import { chartChecks, seriesChecks } from '../checks.mjs';
import { ready } from '../lib.mjs';
import { clickEvery, rightClick, spot } from '../menus.mjs';

// Nothing moves by itself: a point found on the chart is still the same thing when it is clicked.
export const serverArgs = ['-tick', '0'];

const run = (page, id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);

export async function prepare(page) {
  await page.evaluate(() => window.__chartwick.workspace.setSymbol('US:TEST'));
  await page.evaluate(() => window.__chartwick.workspace.setInterval('1h'));
  await page.waitForTimeout(300);
  await ready(page);
  await run(page, 'indicator.removeAll');
  for (const [id, name] of [['lib:ema', 'EMA'], ['lib:rsi', 'RSI'], ['lib:macd', 'MACD']]) await run(page, 'indicator.add', { id, name });
  await page.waitForFunction(() => {
    const m = window.__chartwick.chart().plugin('indicators');
    return m.list().length === 3 && m.list().every((i) => m.result(i.key));
  });
  await page.waitForTimeout(300);
}

/** Right-clicks every kind of object on a chart and clicks every entry of its menu. */
export default async function (t) {
  const page = await t.open();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await prepare(page);
  const seen = { clicked: [], disabled: [], failures: [] };
  const at = (target, id) => async () => rightClick(page, await spot(page, target, id));
  const every = (name, open, own = {}) => t.step(name, () => clickEvery(t, page, name, open, { ...chartChecks, ...own }, seen));
  const picture = async (name, open) => {
    await open();
    await t.shot(page, `menu-${name}`);
    await page.keyboard.press('Escape');
  };

  await run(page, 'chart.pageLeft');
  await page.evaluate(async () => window.__chartwick.commands.run('chart.template.save'));
  await page.fill('.dialog input', 'First template');
  await page.keyboard.press('Enter');
  await run(page, 'chart.pageRight');

  // So that there is something to paste.
  await run(page, 'indicator.copy', { ids: ['ind-1'] });
  await picture('empty', at('chart.empty'));
  await run(page, 'chart.pageLeft');
  await every('chart.empty', at('chart.empty'));
  await picture('series', at('chart.series'));
  await every('chart.series', at('chart.series'), seriesChecks);
  await page.evaluate(() => window.__chartwick.chart().scales.set('main', { auto: false }));
  await picture('price-axis', at('chart.priceAxis'));
  await every('chart.priceAxis', at('chart.priceAxis'));
  await picture('time-axis', at('chart.timeAxis'));
  await every('chart.timeAxis', at('chart.timeAxis'));
  await run(page, 'chart.reset');
  await picture('indicator', at('indicator', 'ind-1'));
  await every('indicator (EMA)', at('indicator', 'ind-1'));
  await every('indicator (RSI)', at('indicator', 'ind-2'));
  const rsi = await page.evaluate(() => window.__chartwick.chart().panes.ids()[1]);
  await picture('pane', at('chart.pane', rsi));
  await every('chart.pane', at('chart.pane', rsi));

  const row = (sel) => async () => {
    await page.locator(sel).first().hover();
    await page.locator(sel).first().click({ button: 'right' });
    await page.waitForSelector('.menu-pop');
  };
  const more = (sel) => async () => {
    await page.locator(sel).first().hover();
    await page.locator(`${sel} [data-action="more"]`).first().click();
    await page.waitForSelector('.menu-pop');
  };
  await every('legend.symbol', row('.legend-main .legend-title'));
  await picture('legend-more', more('.legend-main'));
  await every('legend.indicator (MACD)', row('.legend-row[data-row="ind-3"] .legend-title'));
  await every('legend.indicator, by its ⋯', more('.legend-row[data-row="ind-1"]'));

  console.log(`  ${seen.clicked.length} entries clicked, ${seen.disabled.length} greyed out`);
  t.save('clicked.txt', [...seen.clicked, '', 'Greyed out:', ...seen.disabled].join('\n'));
  if (seen.failures.length > 0) throw new Error(`${seen.failures.length} entries failed:\n    ${seen.failures.join('\n    ')}`);
}

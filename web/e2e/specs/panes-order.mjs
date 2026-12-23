import { ready, until } from '../lib.mjs';

/** Panes the user has put into another order than their indicators were added in: the page opens again, and with that order. */
export default async function (t) {
  const page = await t.open();
  const panes = () => page.evaluate(() => window.__chartwick.chart().panes.ids());
  const drawn = () => page.evaluate(() => window.__chartwick.chart().panes.ids().map((id) => window.__chartwick.chart().panes.rect(id)?.top ?? -1));
  const run = (id, arg) => page.evaluate(([c, a]) => window.__chartwick.commands.run(c, a), [id, arg]);
  const again = async (what) => {
    const want = await panes();
    // The layout is saved a moment after the change.
    await page.waitForTimeout(2500);
    for (let i = 0; i < 3; i++) {
      await page.reload();
      await ready(page);
      await until(page, (n) => window.__chartwick.chart().panes.ids().length === n, want.length);
      t.equal(await panes(), want, `${what}: the order after opening again`);
      const tops = await drawn();
      t.ok(tops.every((y, k) => y >= 0 && (k === 0 || y > tops[k - 1])), `${what}: from top to bottom: ${tops}`);
    }
  };

  await t.step('two panes, the lower one moved up', async () => {
    for (const [id, name] of [['lib:rsi', 'RSI'], ['lib:macd', 'MACD']]) await run('indicator.add', { id, name });
    await until(page, () => window.__chartwick.chart().panes.ids().length === 3);
    const [, , last] = await panes();
    await run('pane.up', { pane: last });
    t.equal((await panes())[1], last, 'moved');
    await again('two');
    await t.shot(page, 'two');
  });

  await t.step('four panes, turned round', async () => {
    for (const [id, name] of [['lib:cci', 'CCI'], ['lib:atr', 'ATR']]) await run('indicator.add', { id, name });
    await until(page, () => window.__chartwick.chart().panes.ids().length === 5);
    const own = (await panes()).slice(1);
    for (let i = 1; i < own.length; i++) for (let k = 0; k < i; k++) await run('pane.up', { pane: own[i] });
    t.equal((await panes()).slice(1), own.reverse(), 'turned round');
    await again('four');
    await t.shot(page, 'four');
  });

  await t.step('the prices below a pane', async () => {
    const [, first] = await panes();
    await run('pane.up', { pane: first });
    await again('prices');
  });
}

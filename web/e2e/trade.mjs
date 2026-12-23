// Helpers of the replay and paper trading specs.

/** A point on the active chart: over the bar `back` from the last, `dy` below the top of the pane, or at `price`. */
export const spot = (page, { back = 10, dy, price, axis = false }) =>
  page.evaluate(
    ([b, y, p, ax]) => {
      const c = window.__chartwick.chart();
      const r = c.root.getBoundingClientRect();
      const pane = c.panes.rects()[0];
      const x = ax ? pane.left + pane.width + 20 : pane.left + c.time.logicalToX(c.data.length - 1 - b);
      const at = p === null ? y : c.mainSeries().priceToCoordinate(p);
      return { x: r.left + x, y: r.top + pane.top + at };
    },
    [back, dy ?? 100, price ?? null, axis],
  );

/** Right click, or a long press, until the menu is there. */
export async function menuAt(page, at, touch = false) {
  if (!touch) await page.mouse.click(at.x, at.y, { button: 'right' });
  else {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] });
    await page.waitForSelector('.menu');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(350);
  }
  await page.waitForSelector('.menu');
}

/** An entry of an open menu by its command, and by text where a command has several. */
export const menuItem = (page, id, text) => {
  const l = page.locator(`.menu [data-item="${id}"]`);
  return (text ? l.filter({ hasText: text }) : l).first();
};

export const run = (page, id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);

/** The paper account in use, or that of the replay, as the server has it. */
export const account = (page, kind = 'paper') =>
  page.evaluate(async (k) => {
    // A change of the machine's network drops requests under way; the app asks again, and so does this.
    const get = async (path) => (await fetch(path).catch(() => fetch(path))).json();
    const list = (await get('/api/paper/accounts')).accounts.filter((a) => a.kind === k);
    const chosen = k === 'paper' ? (await get('/api/state')).prefs?.paperAccount : '';
    return list.find((a) => a.id === chosen) ?? list[0];
  }, kind);

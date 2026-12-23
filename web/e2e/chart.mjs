import { ready } from './lib.mjs';
import { drawn } from './menus.mjs';

/** Helpers that operate a chart and read back what it has drawn. */

export const run = (page, id, arg) => page.evaluate(([i, a]) => window.__chartwick.commands.run(i, a), [id, arg]);

/** Shows a symbol and an interval in the active chart, and waits for the bars and the symbol's facts. */
export async function start(page, symbol, tf) {
  await page.evaluate(([s, x]) => { window.__chartwick.workspace.setSymbol(s); window.__chartwick.workspace.setInterval(x); }, [symbol, tf]);
  await page.waitForFunction(([s, x]) => { const c = window.__chartwick.chart(); return c.symbol === s && c.tf === x && c.info?.symbol === s; }, [symbol, tf]);
  await ready(page);
  await drawn(page);
}

/** The newest `n` bars fill the chart. */
export async function zoomTo(page, n) {
  await page.evaluate((k) => { const c = window.__chartwick.chart(); const l = c.data.length; c.lwc.timeScale().setVisibleLogicalRange({ from: l - k, to: l + 1 }); }, n);
  await drawn(page);
  await drawn(page);
}

export const view = (page) =>
  page.evaluate(() => {
    const c = window.__chartwick.chart();
    const r = c.lwc.timeScale().getVisibleLogicalRange();
    const t = c.visibleTimeRange();
    return { from: r.from, to: r.to, tf: c.tf, first: t.from, last: t.to, n: c.data.length, latest: c.atLatest, spacing: c.lwc.timeScale().options().barSpacing };
  });

/**
 * Colours [r, g, b] in the picture of the chart. A point is {bar, price, dx, dy}: the middle of a display
 * bar (its index) at a price, moved by some pixels. Without `price`, `y` is the height in the main pane.
 */
export const colours = (page, points) =>
  page.evaluate((list) => {
    const c = window.__chartwick.chart();
    const shot = c.lwc.takeScreenshot(true, false);
    const ctx = shot.getContext('2d');
    const { left } = c.panes.rect('main');
    const at = (p) => {
      const x = Math.round(c.lwc.timeScale().logicalToCoordinate(p.bar) + left + (p.dx ?? 0));
      const y = Math.round((p.price === undefined ? p.y : c.panes.priceToY('main', p.price)) + (p.dy ?? 0));
      return Array.from(ctx.getImageData(x, y, 1, 1).data.slice(0, 3));
    };
    return list.map(at);
  }, points);

/** '#rrggbb' or 'rgba(…)' over a background, as [r, g, b]. */
export function over(css, back = [0, 0, 0]) {
  const m = /^#(..)(..)(..)$/.exec(css);
  const [r, g, b, a = 1] = m ? m.slice(1).map((x) => parseInt(x, 16)) : css.match(/[\d.]+/g).map(Number);
  return [r, g, b].map((v, i) => Math.round(v * a + back[i] * (1 - a)));
}
export const near = (a, b, by = 6) => a.every((v, i) => Math.abs(v - b[i]) <= by);

export const DARK = over('#131722');

/** A thin line does not fill its pixels: its colour is there in part, over the background. A fill beside it is fainter. */
export function smoothed(got, line, back = DARK) {
  const way = line.map((v, i) => v - back[i]);
  const part = got.reduce((s, v, i) => s + (v - back[i]) * way[i], 0) / way.reduce((s, v) => s + v * v, 0);
  return part > 0.3 && near(got, back.map((v, i) => v + way[i] * part), 20);
}

// --- Dialogs with options ---------------------------------------------------------------

/** One control of an open settings dialog: `nth` counts the controls in the row of `key`. */
const control = (page, key, nth = 0) => page.locator(`.dialog .form-row[data-key="${key}"] .form-controls > *`).nth(nth);

/** Changes a field like a user does. Colours are typed into the picker. */
export async function setField(page, key, value, nth = 0) {
  const el = control(page, key, nth);
  const kind = await el.evaluate((e) => (e.matches('select') ? 'select' : e.matches('.check') ? 'check' : e.matches('.swatch') ? 'colour' : e.matches('.segments') ? 'segments' : e.querySelector('[type=range]') ? 'range' : 'number'));
  if (kind === 'select') await el.selectOption(String(value));
  else if (kind === 'check') await el.setChecked(value);
  else if (kind === 'segments') await el.locator('.segment').nth(value).click();
  else if (kind === 'range') await el.locator('input').fill(String(value));
  else if (kind === 'number') {
    const input = (await el.evaluate((e) => e.matches('input'))) ? el : el.locator('input');
    await input.fill(String(value));
    await input.press('Tab');
  } else {
    await el.click();
    await page.fill('.color-pop .color-hex', value);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.color-pop', { state: 'detached' });
  }
  await drawn(page);
}

export async function openSettings(page, tab) {
  await page.click('.topbar [data-command="chart.settings"]');
  await page.waitForSelector('.dialog.settings-dialog');
  if (tab) await openTab(page, tab);
}
export const openTab = (page, id) => page.click(`.dialog .settings-tabs [data-tab="${id}"]`);
export async function closeDialog(page, button = 'OK') {
  await page.locator('.dialog .dialog-foot').getByRole('button', { name: button, exact: true }).click();
  await page.waitForSelector('.dialog', { state: 'detached' });
  await drawn(page);
}

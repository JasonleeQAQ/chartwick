import { drawn } from './menus.mjs';

/** Puts 'A:X,Y B!:Z' (section A with X and Y, B closed) into the open list, the only one. */
export async function use(page, text) {
  await page.evaluate((text) => {
    const sections = text.split(' ').map((part) => {
      const [name, list] = part.split(':');
      return { name: name.replace('!', ''), symbols: list.split(',').filter(Boolean).map((s) => ({ symbol: `US:${s}`, display: s })), ...(name.endsWith('!') ? { collapsed: true } : {}) };
    });
    window.__chartwick.store.update((s) => {
      s.watchlists = [{ id: 'l1', name: 'Mine', sections }];
      s.activeWatchlist = 'l1';
    });
  }, text);
  await drawn(page);
}

/** The open list in the same words. */
export const shown = (page) =>
  page.evaluate(() => {
    const s = window.__chartwick.store.get();
    return s.watchlists
      .find((w) => w.id === s.activeWatchlist)
      .sections.map((x) => `${x.name}${x.collapsed ? '!' : ''}:${x.symbols.map((y) => y.symbol.slice(3)).join(',')}`)
      .join(' ');
  });

export async function center(page, selector) {
  const b = await page.locator(selector).first().boundingBox();
  return { x: b.x + b.width / 3, y: b.y + b.height / 2, b };
}

/** Drags with the mouse to a height inside another line (0 = its top, 1 = its bottom). */
export async function dragTo(page, from, to, part, during) {
  const a = await center(page, from);
  const { b } = await center(page, to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + 3, a.y + 8, { steps: 3 });
  await page.mouse.move(a.x + 6, b.y + b.height * part, { steps: 8 });
  await drawn(page);
  await during?.();
  await page.mouse.up();
  await drawn(page);
}

export const longList = (page, n) =>
  page.evaluate((n) => {
    window.__chartwick.store.update((s) => {
      const symbols = Array.from({ length: n }, (_, i) => ({ symbol: `US:Q${i}`, display: `Q${i}` }));
      s.watchlists = [{ id: 'long', name: 'Long', sections: [0, 1, 2, 3].map((k) => ({ name: `Part ${k + 1}`, symbols: symbols.slice((k * n) / 4, ((k + 1) * n) / 4) })) }];
      s.activeWatchlist = 'long';
    });
  }, n);

/** A full list takes no more, and says so. */
export async function limits(t, page) {
  await longList(page, 1000);
  await drawn(page);
  await page.evaluate(() => window.__chartwick.commands.run('watchlist.add', { symbol: 'US:AAPL' }));
  await page.waitForSelector('.toast');
  t.ok((await page.locator('.toast').last().textContent()).includes('1,000'), 'the limit is not named');
  t.equal(await page.evaluate(() => window.__chartwick.store.get().watchlists[0].sections.reduce((n, s) => n + s.symbols.length, 0)), 1000, 'symbols');
}

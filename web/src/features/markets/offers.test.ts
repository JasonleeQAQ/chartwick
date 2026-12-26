// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';

const list = { markets: [{ market: 'hk', count: 3, source: 'made up', date: '2026-01-31', indices: [], industries: [], sectors: false }] };
const reply = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
});

it('begins with the market of the last visit only while that is offered', async () => {
  localStorage.setItem('chartwick.markets.market', 'hk');
  vi.stubGlobal('fetch', vi.fn(async () => reply({ markets: [] })));
  // The code may be there before the answer.
  const { market } = await import('./market');
  await (await import('./offers')).offers.load();
  expect(market.id).toBe('stocks');
  expect(localStorage.getItem('chartwick.markets.market')).toBe('hk');

  vi.resetModules();
  vi.stubGlobal('fetch', vi.fn(async () => reply(list)));
  const again = await import('./market');
  await (await import('./offers')).offers.load();
  expect(again.market.id).toBe('hk');
});

it('asks once, and again after a question that failed', async () => {
  const ask = vi.fn(async () => reply({ error: 'no' }, 500));
  vi.stubGlobal('fetch', ask);
  const { offers } = await import('./offers');
  await offers.load();
  expect(offers.ids()).toEqual([]);
  ask.mockImplementation(async () => reply(list));
  await offers.load();
  await offers.load();
  expect([offers.ids(), ask.mock.calls.length]).toEqual([['hk'], 2]);
});

it('keeps the market of a saved screen that is not offered now', async () => {
  const saved = { id: 's-1', version: 1, data: { name: 'Mine', market: 'hk', screen: {} } };
  vi.doMock('../../core/docs', () => ({ docs: { list: async () => [saved], onChange: () => undefined, put: vi.fn(), del: vi.fn() } }));
  const { screens } = await import('./screens');
  await screens.load();
  expect(screens.list()).toEqual([]);
  expect(screens.get('s-1')?.data.market).toBe('hk');
  vi.doUnmock('../../core/docs');
});

const full = { markets: [{ ...list.markets[0], indices: [{ id: 'first', name: 'First Index' }], industries: ['Banks', 'Made-up Machines'], sectors: true }] };
const filters = { index: ['first'], industries: ['Made-up Machines'], sectors: ['tech'] };

/** A saved screen of Hong Kong, and what is written of it, while the server answers the first question with `first` and the next ones with the list */
async function withScreen(first: () => Response, ask?: string) {
  const put = vi.fn(async (_kind: string, _id: string, data: Record<string, unknown>) => void (doc.data = data));
  const doc = { id: 's-1', version: 1, data: { name: 'Mine', market: 'hk', screen: filters, ...(ask ? { ask } : {}) } as Record<string, unknown> };
  vi.doMock('../../core/docs', () => ({ docs: { list: async () => [structuredClone(doc)], onChange: () => undefined, put, del: vi.fn() } }));
  const fetch = vi.fn(async () => reply(full));
  fetch.mockImplementationOnce(async () => first());
  vi.stubGlobal('fetch', fetch);
  const { offers } = await import('./offers');
  const { screens } = await import('./screens');
  await offers.load();
  await screens.load();
  expect(offers.ids()).toEqual([]);
  return { offers, screens, put, doc };
}
const failed = (): Response => reply({ error: 'no' }, 500);

it('keeps the filters of a saved screen that was read before the list was there', async () => {
  const { offers, screens, put, doc } = await withScreen(failed);
  await offers.load();
  expect(offers.ids()).toEqual(['hk']);
  // As for an alert on it: one without `ask` is written again.
  await screens.ready('s-1');
  expect(put).toHaveBeenCalledTimes(1);
  expect(doc.data).toMatchObject({ market: 'hk', screen: filters });
  const ask = new URLSearchParams(doc.data.ask as string);
  expect([ask.get('index'), ask.get('industry'), ask.get('sector')]).toEqual(['first', 'Made-up Machines', 'tech']);
  await screens.ready('s-1');
  expect(put).toHaveBeenCalledTimes(1);

  await screens.rename('s-1', 'Other');
  expect(doc.data).toMatchObject({ name: 'Other', market: 'hk', screen: filters });
  expect(screens.get('s-1')?.data.screen).toMatchObject(filters);
  vi.doUnmock('../../core/docs');
});

it('keeps the filters of a saved screen while there is no list at all', async () => {
  const { screens, doc } = await withScreen(() => reply({ markets: [] }));
  await screens.ready('s-1');
  await screens.rename('s-1', 'Other');
  expect(doc.data).toMatchObject({ name: 'Other', market: 'hk', screen: filters });
  vi.doUnmock('../../core/docs');
});

it('keeps the filters and the index of the page itself while there is no list', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => failed()));
  const { offers } = await import('./offers');
  const { market } = await import('./market');
  const { prefs } = await import('../../core/store');
  const { heat, screen } = await import('./state');
  market.set('hk');
  prefs.set('markets.screen.hk', filters);
  prefs.set('markets.heat.hk', { set: 'first' });
  screen.set({ q: 'a' });
  expect(screen.get()).toMatchObject({ ...filters, q: 'a' });
  heat.set({ group: 'none' });
  expect(heat.get()).toMatchObject({ set: '300', group: 'none' });
  offers.set(full.markets);
  expect(screen.get()).toMatchObject({ ...filters, q: 'a' });
  expect(heat.get()).toMatchObject({ set: 'first', group: 'none' });
  // Another choice counts, and what the list does not have is left out as before.
  heat.set({ set: '100' });
  expect(heat.get().set).toBe('100');
  offers.set([{ ...full.markets[0]!, indices: [] }]);
  expect(screen.get().index).toEqual([]);
});

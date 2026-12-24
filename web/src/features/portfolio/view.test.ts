// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import type { Holding, Report, Tx } from './types';

const h = (symbol: string, more: Partial<Holding> = {}): Holding => ({ symbol, short: false, name: `${symbol} Inc`, kind: 'stock', currency: 'USD', point: 1, qty: '10', average: 90, cost: 900, ownCost: 900, price: 100, priceOn: '2026-12-15', traded: false, rate: 1, value: 1000, realised: 5, ownRealised: 5, income: 2, fees: 1, in: 900, out: 0, before: 990, dayIn: 0, dayOut: 0, first: '2026-01-05', last: '2026-01-05', yearly: null, ...more });
const txs: Tx[] = [
  { id: 't1', type: 'buy', date: '2026-01-05', seq: 1, symbol: 'US:A', qty: '10', price: '90' },
  { id: 't2', type: 'buy', date: '2026-01-05', seq: 2, symbol: 'US:B', qty: '10', price: '90', note: '<b>mine</b>' },
];
const days = Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(2026, 0, 5 + i)).toISOString().slice(0, 10));
const span = { from: days[0], days: 30, return: 0.1, yearly: null, money: 0.09, moneyYear: null, gain: 200, benchmark: 0.05, deviation: 0.2, sharpe: 1.1, perYear: 252, fall: { depth: -0.1, peak: days[3], bottom: days[5], end: '' } };
const report = (id: string): Report => ({
  id, rev: 1, asOf: 0, currency: 'USD', from: days[0], to: days[29], cash: true, free: 50, value: 2050, invested: 1850, before: 2000, dayIn: 0, dayOut: 0, fees: 2,
  holdings: [h('US:A'), h('US:B'), h('US:C', { qty: '0', value: 0, cost: 0 })],
  benchmark: { symbol: 'TVC:SPX', name: 'S&P 500', currency: 'USD', converted: false, total: false, known: true },
  series: { t: days, value: days.map((_, i) => 1000 + i), invested: days.map(() => 1000), growth: days.map((_, i) => 1 + i / 100), benchmark: days.map((_, i) => 1 + i / 200) },
  spans: [{ id: '1M', ...span }, { id: 'All', ...span }],
  years: [{ year: 2026, months: [0.1, ...Array.from({ length: 11 }, () => null)], total: 0.1, benchmark: 0.05 }],
  rates: [{ currency: 'EUR', pairs: ['FX:EURUSD'], rate: 1.1, on: days[29] }],
  problems: [{ tx: 't2', code: 'too_much', held: '5', counted: 'part' } as unknown as Report['problems'][number]],
  gaps: [{ symbol: 'US:A', from: days[2], to: days[4], why: 'gap', used: 'close', price: 90, of: days[1] }],
  offers: [{ key: 'k', kind: 'dividend', symbol: 'US:A', date: days[9], held: '10', short: false, amount: '2.5', each: '0.25', currency: 'USD' }],
  pending: [], failed: ['US:B'], unsplit: ['US:B'], lowered: ['US:A'], sources: ['Fixture'],
});

let asked = '';
vi.mock('./api', () => ({ check: async () => ({ problems: [] }), getReport: async (id: string) => ((asked = id), report(id)) }));
vi.mock('../../net/api', async (original) => ({
  ...(await original<object>()),
  getSymbolInfos: async (s: string[]) => s.map((symbol) => ({ symbol, currency: 'USD', name: symbol, exchange: 'NYSE', industry: symbol === 'US:A' ? 'Semiconductors' : '' })),
  putDoc: async (_k: string, id: string, _rev: number, data: unknown) => ({ id, rev: 1, updatedAt: 0, data }),
  listDocs: async () => [],
}));

const soon = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
vi.mock('../../chart/events/source', async (original) => ({
  ...(await original<object>()),
  getEvents: async () => ({ status: 'ok', events: [{ kind: 'earnings', date: soon, forecast: 1.5, expected: true }, { kind: 'dividend', date: soon, paid: soon, amount: 0.25, currency: 'USD' }, { kind: 'split', date: soon, ratio: '2:1' }] }),
}));

const { createPortfolio } = await import('./view');
const { portfolios } = await import('./store');
const { blank } = await import('./settings');
const { setLook, TABS, PLOTS, GROUPS, SHAPES } = await import('./desk');
const { commands } = await import('../../core/commands');
const { shown } = await import('./current');

const KEY = /\b(pf|mkt|kind)\.[a-z]/;

it('every tab draws with every choice, without a key in place of a text, and gives its table', async () => {
  const page = createPortfolio({ plain: () => undefined } as never);
  document.body.append(page.el);
  await vi.waitFor(() => expect(page.el.querySelector('.pf-empty h2')).not.toBeNull());
  const id = portfolios.create(blank({ name: 'Mine', txs }));
  setLook({ id });
  await vi.waitFor(() => expect(page.el.querySelector('[data-figure="value"]')).not.toBeNull());
  expect(asked).toBe(id);
  const frame = (): Promise<unknown> => new Promise((ok) => setTimeout(ok, 60));
  for (const tab of TABS) {
    setLook({ tab, closed: true });
    await frame();
    for (const plot of tab === 'performance' ? PLOTS : tab === 'breakdown' ? GROUPS : [null]) {
      if (plot && tab === 'performance') setLook({ plot: PLOTS.find((x) => x === plot) });
      for (const shape of tab === 'breakdown' ? SHAPES : [null]) {
        if (shape) setLook({ shape, group: GROUPS.find((x) => x === plot) });
        await frame();
        expect(page.el.textContent, `${tab} ${plot} ${shape}`).not.toMatch(KEY);
      }
    }
    const x = shown()?.table();
    expect(x?.rows.length, tab).toBeGreaterThan(0);
    for (const r of x?.rows ?? []) expect(r).toHaveLength(x?.head.length ?? 0);
  }
  expect(page.el.querySelector('b b')).toBeNull(); // the note is a text
  for (const [id_, sel] of [['portfolio.offers', '.pf-offers li'], ['portfolio.edit', '.pf-settings'], ['portfolio.import', '.pf-import'], ['portfolio.tx.add', '.pf-form']]) {
    commands.run(id_);
    await vi.waitFor(() => expect(document.querySelector(sel), id_).not.toBeNull());
    expect(document.querySelector('.dialog')?.textContent, id_).not.toMatch(KEY);
    for (const b of document.querySelectorAll<HTMLElement>('.dialog .btn')) if (/^(Cancel|Close)$/.test(b.textContent ?? '')) b.click();
    await frame();
  }
  page.destroy();
  expect(commands.get('portfolio.tx.add')).toBeUndefined();
});

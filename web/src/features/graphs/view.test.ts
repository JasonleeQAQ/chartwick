// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { commands } from '../../core/commands';
import { contextMenus, type ContextEntry } from '../../core/contextmenu';
import { prefs } from '../../core/store';
import type { Statements } from '../../panels/details/api';
import type { Status } from '../markets/status';
import type { PlotData } from '../strategy/plot';
import { registerGraphs } from './commands';
import { source } from './data';
import { graphs } from './state';
import { createGraphs } from './view';

let drawn: PlotData;
vi.mock('../strategy/plot', () => ({ createPlot: () => ({ el: document.createElement('div'), set: (d: PlotData) => void (drawn = d), image: () => null, destroy: () => undefined }) }));
vi.mock('./data', () => ({ onNews: () => () => undefined, refresh: () => undefined, source: { statements: vi.fn(), market: () => ({}), prices: () => ({ currency: 'USD', t: [1_790_000_000], c: [50] }) } }));

const year = new Date().getUTCFullYear();
const sheet: Statements = {
  currency: 'USD', period: 'TTM', quarterly: true, source: 'SEC', ends: [`${year - 2}-01-31`, `${year - 1}-01-31`, `${year}-01-31`], filed: [`${year - 2}-03-01`, `${year - 1}-03-01`, `${year}-03-01`],
  rows: { TOTAL_REVENUE: [1e9, 2e9, 4e9], NET_INCOME: [-1e8, 1e8, 3e8], NET_MARGIN: [-10, 5, 7.5] },
};
let page: ReturnType<typeof createGraphs>;
let off: () => void;
const status = { plain: vi.fn() } as unknown as Status;
beforeEach(() => {
  vi.mocked(source.statements).mockReturnValue({ asOf: 1, data: sheet });
  off = registerGraphs();
  graphs.suggest('US:MU');
  page = createGraphs(status);
});
afterEach(() => {
  page.destroy();
  off();
  prefs.set('graphs.view', undefined);
});
const texts = (sel: string): string[] => Array.from(page.el.querySelectorAll(sel), (e) => (e.textContent ?? '').trim());

it('shows two figures of the company of the chart at first, each in a colour of its own', () => {
  expect(texts('.gr-chip')).toEqual(['MU', 'Revenue', 'Net income']);
  expect(texts('tbody th')).toEqual(['MU Revenue', 'MU Net income']);
  expect(drawn.panes.map((p) => p.series.map((s) => [s.color, s.dash]))).toEqual([[['--gr-1', []], ['--gr-2', []]]]);
  expect(texts('[data-key="US:MU|TOTAL_REVENUE"] td').slice(1)).toEqual(['4.00B USD', `Jan ’${String(year).slice(2)}`, '+100.0%', '+300.0%', '+99.9%']);
  expect(prefs.get<unknown>('graphs.view', undefined)).toBeUndefined();
});
it('gives the colour to the company and the stroke to the figure as soon as there are two', () => {
  graphs.set({ symbols: [{ id: 'US:MU', slot: 0 }, { id: 'US:A', slot: 1 }] });
  expect(drawn.panes[0].series.map((s) => [s.color, s.dash?.length])).toEqual([['--gr-1', 0], ['--gr-1', 2], ['--gr-2', 0], ['--gr-2', 2]]);
  commands.run('graphs.apart');
  expect(drawn.panes.map((p) => [p.title, p.series.length, p.series[1].dash])).toEqual([['Revenue · USD', 2, []], ['Net income · USD', 2, []]]);
  commands.run('graphs.line', 'US:A|NET_INCOME');
  expect(drawn.panes.map((p) => p.series.length)).toEqual([2, 1]);
  commands.run('graphs.remove', { symbol: 'US:MU' });
  expect(drawn.panes[0].series.map((s) => s.color)).toEqual(['--gr-2']);
});
it('says which lines a scale cannot show', () => {
  commands.run('graphs.scale', 'percent');
  expect(texts('.gr-notes p')).toEqual(['It begins at zero or with a loss, so no change can be measured: MU Net income.']);
  expect(drawn.panes[0].series[0].y).toEqual([0, 100, 300]);
  expect(drawn.tip(drawn.n - 1).rows[0].value).toBe('4.00B USD · +300.0%');
  commands.run('graphs.scale', 'log');
  expect(texts('.gr-notes p')[0]).toContain('Zero and less');
  expect(drawn.panes[0].format?.(9)).toBe('1B');
});
it('puts the price in a pane of its own, and with the others when they are measured by their beginning', () => {
  commands.run('graphs.price');
  expect(drawn.panes.map((p) => p.title)).toEqual(['Revenue, Net income · USD', 'Share price · USD']);
  commands.run('graphs.scale', 'indexed');
  expect(drawn.panes).toHaveLength(1);
});
it('does not hold a tenth figure', () => {
  for (const id of ['EBITDA', 'GROSS_PROFIT', 'NET_MARGIN', 'TOTAL_ASSETS', 'TOTAL_DEBT', 'FREE_CASH_FLOW', 'GOODWILL', 'NET_DEBT']) commands.run('graphs.figure', id);
  expect(graphs.get().figures).toHaveLength(9);
  expect(page.el.querySelector<HTMLButtonElement>('[data-act="figure"]')?.disabled).toBe(true);
  expect(texts('.gr-notes p')[0]).toContain('MU does not report: EBITDA, Gross profit');
});
it('has a command behind every entry of its menus', () => {
  const ids = (items: Array<ContextEntry | false | null | undefined>): string[] => items.flatMap((e) => (!e || typeof e === 'string' ? [] : 'submenu' in e ? ids((e as { submenu: ContextEntry[] }).submenu) : [(e as { command: string }).command]));
  const own = (target: 'graphs.chart' | 'graphs.item', data?: unknown): string[] => contextMenus.sections({ target, data, x: 0, y: 0, origin: 'mouse' }).flatMap((s) => ids(s.items as ContextEntry[])).filter((id) => id.startsWith('graphs.'));
  const all = [...own('graphs.chart'), ...own('graphs.item', { symbol: 'US:MU', figure: 'TOTAL_REVENUE', value: '1' })];
  expect(all.length).toBeGreaterThan(18);
  expect(all.filter((id) => !commands.get(id))).toEqual([]);
});
it('takes companies and figures from the menus of other places', async () => {
  const go = vi.fn();
  const gone = commands.register([{ id: 'markets.view', title: 'x', category: 'view', run: go }]);
  commands.run('graphs.add', { symbols: ['US:A', 'BITSTAMP:BTCUSD', 'US:B'], figures: ['Net margin %'] });
  await vi.waitFor(() => expect(go).toHaveBeenCalledTimes(1));
  expect(graphs.get().symbols.map((e) => e.id)).toEqual(['US:A', 'US:B']);
  expect(graphs.get().figures.map((e) => e.id)).toEqual(['TOTAL_REVENUE', 'NET_INCOME', 'NET_MARGIN']);
  commands.run('graphs.add', { symbols: ['US:MU'] });
  await vi.waitFor(() => expect(go).toHaveBeenCalledTimes(2));
  expect(graphs.get().symbols.map((e) => e.id)).toEqual(['US:A', 'US:B', 'US:MU']);
  expect(go).toHaveBeenCalledWith({ tab: 'graphs' });
  gone();
});

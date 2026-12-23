// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commands } from '../../core/commands';
import { contextMenus, isItem, type MenuTarget } from '../../core/contextmenu';
import { setLang } from '../../core/i18n';
import type { AlertCondition, AlertItem } from '../../net/types';
import { companyCondition, companyText, figureGroups, figureName, figureText, ofField, settleCompany, toField, unitOf } from './company';
import { CompanyBook, factLines, type CompanyReply } from './company-facts';
import { columnOf, detailItems, registerCompanyMenus } from './company-menu';
import { complete, draftOf, inputOf, isAlone, opsFor, problemOf, showsTf } from './draft';
import { alertSummary } from './format';

afterEach(() => {
  setLang('en');
  vi.useRealTimers();
});

const pe = (value?: number): AlertCondition => ({ left: { type: 'figure', figure: 'pe' }, op: 'less', right: { type: 'value', value } });
const eps: AlertCondition = { left: { type: 'report', figure: 'eps' }, op: 'greater', right: { type: 'forecast' } };
const alert = (c: AlertCondition, more: Partial<AlertItem> = {}): AlertItem => ({
  id: 'a', name: '', symbol: 'US:ACME', conditions: [c], trigger: 'every', message: '', notify: { popup: true }, enabled: true, createdAt: 0, updatedAt: 0, armedAt: 0, status: 'active', type: 'company', ...more,
});
const reply = (more: Partial<CompanyReply> = {}): CompanyReply => ({ symbol: 'US:ACME', covered: true, figures: {}, read: { eps: true, revenue: true }, forecasts: { eps: false, revenue: false }, ...more });

describe('conditions on a company', () => {
  it('has the sides and operators that go with it', () => {
    expect(opsFor(pe(30))).toEqual(['crossing', 'crossing_up', 'crossing_down', 'greater', 'less']);
    expect(opsFor(eps)).toEqual(['greater', 'less']);
    expect(isAlone(pe(30))).toBe(true);
    // From a price: neither its value nor its operator says anything of a company.
    expect(settleCompany({ left: eps.left, op: 'moving_up_pct', right: { type: 'price' }, bars: 5, tf: '1D' })).toEqual(eps);
    // There is no forecast of the revenue.
    expect(settleCompany({ left: { type: 'report', figure: 'revenue' }, op: 'less', right: { type: 'forecast' } }).right).toEqual({ type: 'value' });
    expect(companyCondition({ type: 'figure', figure: 'roe.t' })).toEqual({ left: { type: 'figure', figure: 'roe.t' }, op: 'crossing', right: { type: 'value' } });
  });

  it('stays the same object when nothing is missing', () => {
    const c = pe(30);
    expect(complete(c, () => null, 200)).toBe(c);
    expect(complete({ ...c, tf: '1D' }, () => null, 200)).toEqual(c);
  });

  it('is sent without what only prices have', () => {
    const before = alert(pe(30), { tf: '1D', session: 'extended', adj: 'splits', cooldownSec: 3600 });
    const d = { ...draftOf(before), trigger: 'once_per_bar' as const };
    expect(showsTf(d)).toBe(false);
    expect(inputOf(d, before)).toMatchObject({ tf: '', session: '', adj: '', trigger: 'every', cooldownSec: 3600 });
    expect(inputOf(d)).toMatchObject({ trigger: 'every', cooldownSec: 0, enabled: true });
    expect(problemOf(d, 0)).toBeNull();
    expect(problemOf({ ...d, conditions: [pe()] }, 0)).toBe('alert.err.value');
  });
});

describe('figures in words', () => {
  it('names them with their unit', () => {
    expect(alertSummary(alert(pe(25)))).toBe('P/E Less Than 25');
    expect(companyText(eps)).toBe('Reported EPS Greater Than the forecast');
    expect(companyText({ left: { type: 'figure', figure: 'cap' }, op: 'crossing_up', right: { type: 'value', value: 4e12 } })).toBe('Market value Crossing Up $4.00T');
    expect(companyText({ left: { type: 'figure', figure: 'roe.t' }, op: 'greater', right: { type: 'value', value: 20 } })).toBe('ROE · 12 m Greater Than 20%');
    expect(figureText(-1.25, 'share')).toBe('-$1.25');
    expect(figureText(undefined, 'money')).toBe('—');
  });

  it('takes money in thousands of millions, in Chinese in hundreds of millions', () => {
    expect([toField(3.41e12, 'money'), ofField(3410, 'money'), toField(1.8, 'percent')]).toEqual([3410, 3.41e12, 1.8]);
    setLang('zh');
    expect([toField(3.41e12, 'money'), ofField(34100, 'money')]).toEqual([34100, 3.41e12]);
    expect(figureText(3.41e12, 'money')).toBe('34,100 亿美元');
  });

  it('offers each figure once, the chosen one with its period', () => {
    const all = figureGroups('roe.y').flatMap((g) => g.items);
    expect(new Set(all.map((x) => x.value)).size).toBe(all.length);
    expect(all.filter((x) => x.value.startsWith('roe.'))).toEqual([{ value: 'roe.y', label: 'ROE' }]);
    for (const x of all) expect([x.value, figureName(x.value)]).not.toEqual([x.value, x.value]);
    expect(unitOf({ type: 'figure', figure: 'cash.q' })).toBe('money');
    expect(unitOf({ type: 'report', figure: 'eps' })).toBe('share');
  });
});

describe('what is known of a company', () => {
  it('tells the figure, or why there is none', () => {
    expect(factLines(reply({ figures: { pe: { value: 29.87, end: '2026-09-30', source: 'SEC, Sina' } } }), pe(), 'US:ACME')).toEqual(['ACME now: 29.87 (to 2026-09-30 · SEC, Sina)']);
    expect(factLines(reply({ figures: { pe: { why: 'loss' } } }), pe(), 'US:ACME')[0]).toContain('lost money');
    expect(factLines(reply({ figures: { pe: { why: 'reading' } } }), pe(), 'US:ACME')[0]).toContain('Reading');
    expect(factLines(reply({ covered: false }), pe(), 'CRYPTO:BTCUSDT')[0]).toContain('US stocks only');
  });

  it('says when no forecast is known, and which one there is', () => {
    const last = { date: '2026-10-28', value: 1.85, forecast: 1.77, source: 'Nasdaq' };
    expect(factLines(reply({ eps: last, next: { date: '2027-01-28', guessed: true } }), eps, 'US:ACME')).toEqual([
      'Last report, 2026-10-28: $1.85 (forecast $1.77 · Nasdaq)', 'Next report: about 2027-01-28', expect.stringContaining('No forecast'),
    ]);
    expect(factLines(reply({ next: { date: '2027-01-28', forecast: 2.1 } }), eps, 'US:ACME')).toEqual(['Next report: 2027-01-28, forecast $2.1']);
  });

  it('asks again while the server reads, and has the number filled in when it comes', async () => {
    vi.useFakeTimers();
    const answers = [reply({ figures: { pe: { why: 'reading' } } }), reply({ figures: { pe: { value: 29.874 } } })];
    const draw = vi.fn();
    const ask = vi.fn(async () => answers[Math.min(ask.mock.calls.length, 2) - 1]);
    const book = new CompanyBook(draw, ask);
    const el = book.lines(pe(), 'US:ACME', false);
    await vi.advanceTimersByTimeAsync(10);
    expect(el.textContent).toContain('Reading');
    expect(draw).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000);
    expect(draw).toHaveBeenCalledTimes(1);
    expect(book.fill(pe(), 'US:ACME', false).right?.value).toBe(29.9);
    // Neither what somebody has emptied nor one for a whole list
    expect(book.fill(pe(NaN), 'US:ACME', false).right?.value).toBeNaN();
    expect(book.fill(pe(), 'US:ACME', true).right?.value).toBeUndefined();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ask).toHaveBeenCalledTimes(2);
    book.close();
  });

  it('says of a list what its first stock has, and nothing of one without the figure', async () => {
    vi.useFakeTimers();
    const lines = async (r: CompanyReply): Promise<number> => {
      const book = new CompanyBook(vi.fn(), async () => r);
      const el = book.lines(pe(), 'US:ACME', true);
      expect(el.querySelectorAll('[data-fact]').length).toBe(0);
      await vi.advanceTimersByTimeAsync(10);
      book.close();
      return el.querySelectorAll('[data-fact]').length;
    };
    expect(await lines(reply({ figures: { pe: { value: 29.8 } } }))).toBe(1);
    for (const why of ['reading', 'none']) expect(await lines(reply({ figures: { pe: { why } } }))).toBe(0);
  });

  it('goes on asking for as long as it says that it reads, after a while less often', async () => {
    vi.useFakeTimers();
    const ask = vi.fn(async () => reply({ figures: { pe: { why: 'reading' } } }));
    const book = new CompanyBook(vi.fn(), ask);
    book.lines(pe(), 'US:ACME', false);
    await vi.advanceTimersByTimeAsync(200_000);
    const soon = ask.mock.calls.length;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(ask.mock.calls.length - soon).toBe(10);
    book.close();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(ask.mock.calls.length - soon).toBe(10);
  });
});

describe('the way to them', () => {
  const plot = (Item: string, Period = 'TTM') => ({ id: 'lib:financials', inputs: { Item, Period } });

  it('knows the figure behind a line on the chart', () => {
    expect(columnOf(plot('Price to earnings'))).toBe('pe');
    expect(columnOf(plot('Revenue', 'FQ'))).toBe('revenue.q');
    expect(columnOf(plot('Total assets', 'TTM'))).toBeUndefined();
    expect(columnOf({ id: 'lib:dividend_yield' })).toBe('divYield');
  });

  it('offers what a value of the details shows', () => {
    const labels = (block: string, item: Parameters<typeof detailItems>[2], symbol = 'US:ACME') => detailItems(symbol, block, item).flatMap((x) => (x && 'command' in x ? [x.arg] : []));
    expect(labels('financials', { plots: [plot('Revenue', 'FQ')] })).toEqual([{ symbol: 'US:ACME', company: { type: 'figure', figure: 'revenue.q' } }, { symbol: 'US:ACME', company: { type: 'report', figure: 'revenue' } }]);
    expect(labels('financials', { column: 'ev' })).toEqual([{ symbol: 'US:ACME', company: { type: 'figure', figure: 'ev' } }]);
    expect(labels('earnings', {})).toEqual([{ symbol: 'US:ACME', company: { type: 'report', figure: 'eps' } }]);
    expect(labels('financials', { column: 'ev' }, 'HK:0001')).toEqual([]);
  });

  it('is in the menus on stocks', () => {
    const off = [registerCompanyMenus(), commands.register([{ id: 'alert.create', title: 'alert.new', category: 'alert', run: () => undefined }])];
    const menu = (target: MenuTarget, data: object): string[] => contextMenus.build({ target, data, x: 0, y: 0, origin: 'mouse' }).flatMap((x) => (isItem(x) ? [x.label] : []));
    expect(menu('watchlist.row', { symbol: 'US:ACME', column: 'cap' })).toEqual(['Alert when Market value…']);
    expect(menu('watchlist.row', { symbol: 'US:ACME', column: 'rsi' })).toEqual(['Alert on a figure or report…']);
    expect(menu('markets.stock', { row: { symbol: 'US:ACME' }, column: 'roe.y' })).toEqual(['Alert when ROE · year…']);
    expect(menu('watchTable.row', { symbol: 'US:ACME', tab: 'earnings' })).toEqual(['Alert when EPS is reported…']);
    expect(menu('watchlist.row', { symbol: 'CRYPTO:BTCUSDT' })).toEqual([]);
    expect(menu('watchlist.header', {})).toEqual([]);
    off.forEach((f) => f());
  });
});

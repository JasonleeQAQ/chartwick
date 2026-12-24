import { describe, expect, it } from 'vitest';
import { groupIndicators } from '../../indicators/catalog-groups';
import { FIGURES } from '../../indicators/figures';
import { offers } from '../../indicators/offers';
import { FINANCIALS } from '../../indicators/option-names';
import { readVariant, variantId } from '../../indicators/variants';
import type { IndicatorInfo } from '../../net/types';
import { filingText, kindOfForm } from './forms';
import { plotsOf } from './plots';
import { readDetails } from './settings';
import { figureText, growthAt, rowsOf, yearBefore } from './statement-rows';

describe('statements', () => {
  const ends = ['2024-09-28', '2024-12-28', '2025-03-29', '2025-06-28', '2025-09-27', '2026-09-26'];

  it('compares with the same period a year before, and not with another', () => {
    expect(ends.map((_, i) => yearBefore(ends, i))).toEqual([-1, -1, -1, -1, 0, 4]);
    expect(growthAt(ends, [100, 1, 1, 1, 125, null], 4)).toBe(25);
    expect([growthAt(ends, [-5, 1, 1, 1, 125, 1], 4), growthAt(ends, [null, 1, 1, 1, 125, 1], 4), growthAt(ends, [1, 1, 1, 1, 1, null], 5)]).toEqual([null, null, null]);
    expect(growthAt(ends, [0, 0, 0, 0, 4, -2], 5)).toBe(-150);
  });

  it('shows the parts of a row that is open, and those of a missing one by themselves', () => {
    const rows = { TOTAL_ASSETS: [3], TOTAL_CURRENT_ASSETS: [1], TOTAL_CURRENT_LIABILITIES: [2], GOODWILL: [1] };
    const ids = (open: string[]): string[] => rowsOf('balance', { rows }, open).map((r) => `${r.id}${r.part ? ' part' : ''}${r.open === undefined ? '' : r.open ? ' open' : ' closed'}`);
    expect(ids([])).toEqual(['TOTAL_ASSETS closed', 'GOODWILL', 'TOTAL_CURRENT_LIABILITIES']);
    expect(rowsOf('balance', { rows: { TOTAL_ASSETS: Array<number>(13).fill(1), TOTAL_DEBT: [1, ...Array<null>(12).fill(null)] } }, []).map((r) => r.id)).toEqual(['TOTAL_ASSETS']);
    expect(ids(['TOTAL_ASSETS'])).toEqual(['TOTAL_ASSETS open', 'TOTAL_CURRENT_ASSETS part', 'GOODWILL', 'TOTAL_CURRENT_LIABILITIES']);
  });

  it('writes each kind of figure its own way', () => {
    expect([figureText('money', 478.8e9), figureText('percent', 48.785), figureText('share', 8.9), figureText('money', -9.04e9)]).toEqual(['478.80B', '48.8%', '8.90', '-9.04B']);
  });

  it('says what a filing is', () => {
    const f = { filed: '2026-11-03', url: '' };
    expect(filingText({ ...f, form: '8-K', items: ['2.02', '9.01'] })).toBe('Results');
    expect(filingText({ ...f, form: '10-K/A' })).toBe('Annual report · amended');
    expect(filingText({ ...f, form: '8-K', items: ['6.99'] })).toBe('Current report');
    expect(['10-Q/A', '20-F', '6-K', 'S-8'].map(kindOfForm)).toEqual(['reports', 'reports', 'events', 'others']);
  });

  it('reads settings of any version', () => {
    expect(readDetails({ reports: 'months12', sheet: 'cash', growth: true, open: ['A', 1] })).toMatchObject({ reports: 'months12', sheet: 'cash', growth: true, open: ['A'] });
    expect(readDetails({ sheet: 'x', open: 'y' })).toMatchObject({ reports: 'quarters', sheet: 'overview', growth: false, open: [] });
  });
});

describe('figures as indicators', () => {
  const info = (id: string): IndicatorInfo => ({ id, name: id, short: '', category: 'Financials', kind: 'builtin', pane: 'separate', inputs: [] });

  it('offers the script once for each figure', () => {
    const list = offers([info(FINANCIALS), info('lib:ema')]);
    expect(list).toHaveLength(FIGURES.length + 1);
    expect(new Set(list.map((i) => i.id)).size).toBe(list.length);
    const [[, found]] = groupIndicators(list, '净利润');
    expect(readVariant(found[0].id)).toEqual({ id: FINANCIALS, inputs: { Item: 'Net income' } });
    expect(readVariant(variantId('lib:x', 'Item', 'Net margin %'))).toEqual({ id: 'lib:x', inputs: { Item: 'Net margin %' } });
    expect(readVariant('user:abc')).toEqual({ id: 'user:abc' });
  });

  it('draws the figure that was clicked, of its period', () => {
    expect(plotsOf('FY', 'NET_INCOME', 'NONSENSE')).toEqual([{ id: FINANCIALS, name: 'Net income', inputs: { Item: 'Net income', Period: 'FY' } }]);
  });
});

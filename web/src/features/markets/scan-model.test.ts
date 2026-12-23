import { describe, expect, it } from 'vitest';
import { choose, columnName, conditionWords, meets, NO_LOOK, NO_SETUP, readLook, readSetup, shownColumns, valueText, type ScanColumn, type ScanRow } from './scan-model';
import './scan-messages';

const cols: ScanColumn[] = [
  { key: 'p0', kind: 'number', title: 'RSI' },
  { key: 'p1', kind: 'number', title: 'Average' },
  { key: 'p2', kind: 'number', title: 'Limit' },
  { key: 's0', kind: 'signal', title: 'Buy' },
];
const row = (symbol: string, v: ScanRow['v'], w: ScanRow['w'] = [null, null, null, null], more: Partial<ScanRow> = {}): ScanRow => ({ symbol, t: 0, bars: 640, price: 10, volume: 1, v, w, ...more });
const rows = [
  row('US:A', [70, 60, 50, 0], [50, 55, 50, null]),
  row('US:B', [20, 30, 50, 4], [40, 30, 50, null]),
  row('US:C', [null, 30, 50, null]),
  row('US:D', [45, 40, 50, null], [45, 45, 50, null], { price: 41, prev: 39 }),
  row('US:E', [45, 45, 50, 12], [44, 45, 50, null]),
];
const names = (r: { rows: ScanRow[] }): string => r.rows.map((x) => x.symbol.slice(3)).join('');

describe('the conditions of a scan', () => {
  it('ask for values, crossings and signals', () => {
    const ask = (...where: Parameters<typeof meets>[2][]): string => names(choose(cols, rows, { ...NO_LOOK, where }));
    expect(ask({ col: 'p0', op: 'above', a: 45 })).toBe('A');
    expect(ask({ col: 'p0', op: 'below', a: 'p1' })).toBe('B');
    expect(ask({ col: 'p0', op: 'between', a: 20, b: 45 })).toBe('BDE');
    expect(ask({ col: 'p0', op: 'up', a: 'p1' })).toBe('AD');
    expect(ask({ col: 'p0', op: 'down', a: 30 })).toBe('B');
    expect(ask({ col: 'price', op: 'up', a: 'p1' })).toBe('D');
    expect(ask({ col: 's0', op: 'within', a: 1 })).toBe('A');
    expect(ask({ col: 's0', op: 'within', a: 5 })).toBe('AB');
    expect(ask({ col: 'p0', op: 'known' })).toBe('ABDE');
    expect(ask({ col: 'p0', op: 'above', a: 10 }, { col: 's0', op: 'within', a: 100 })).toBe('ABE');
    // A column the script had before it was changed
    expect(ask({ col: 'p7', op: 'above', a: 10 })).toBe('ABCDE');
  });

  it('leave out what is not known, and say how many', () => {
    expect(meets(cols, rows[2], { col: 'p0', op: 'above', a: 0 })).toBeNull();
    expect(choose(cols, rows, { ...NO_LOOK, where: [{ col: 'p0', op: 'above', a: 0 }] }).unknown).toBe(1);
    // It fails the other condition anyway.
    expect(choose(cols, rows, { ...NO_LOOK, where: [{ col: 'p0', op: 'above', a: 0 }, { col: 'p1', op: 'above', a: 35 }] }).unknown).toBe(0);
    // Without the bar before there is no crossing to speak of.
    expect(meets(cols, rows[4], { col: 'price', op: 'up', a: 5 })).toBeNull();
  });

  it('are told in words', () => {
    expect(conditionWords(cols, { col: 'p0', op: 'above', a: 70 }, '1D')).toBe('> 70');
    expect(conditionWords(cols, { col: 'p0', op: 'up', a: 'p1' }, '1D')).toBe('crosses above Average');
    expect(conditionWords(cols, { col: 's0', op: 'within', a: 5 }, '1W')).toBe('in the last 5 weeks');
  });
});

describe('the table of a scan', () => {
  it('has unknown values last, whichever way it is sorted', () => {
    expect(names(choose(cols, rows, { ...NO_LOOK, sort: 'p0', up: true }))).toBe('BDEAC');
    expect(names(choose(cols, rows, { ...NO_LOOK, sort: 'p0', up: false }))).toBe('ADEBC');
    expect(names(choose(cols, rows, NO_LOOK))).toBe('ABCDE');
    expect(names(choose(cols, rows, { ...NO_LOOK, sort: 'symbol' }))).toBe('EDCBA');
  });

  it('leaves out lines that are the same for all', () => {
    expect(shownColumns(cols, rows, NO_LOOK)).toEqual(['price', 'pct', 'p0', 'p1', 's0']);
    expect(shownColumns(cols, [], NO_LOOK)).toEqual(['price', 'pct', 'p0', 'p1', 'p2', 's0']);
    expect(shownColumns(cols, rows, { ...NO_LOOK, cols: ['p2', 'p9', 'volume'] })).toEqual(['p2', 'volume']);
  });

  it('writes values as the script wants them', () => {
    const f = { format: 'inherit', precision: 2 };
    expect(valueText(cols, f, 'p0', 45.678, '1D')).toBe('45.68');
    expect(valueText([{ ...cols[0], format: 'volume' }], f, 'p0', 2_500_000, '1D')).toBe('2.50M');
    expect(valueText([{ ...cols[0], precision: 0 }], { ...f, format: 'percent' }, 'p0', 45.678, '1D')).toBe('46%');
    expect(valueText(cols, f, 'p0', null, '1D')).toBe('—');
    expect(valueText(cols, f, 's0', 0, '1D')).toBe('today');
    expect(valueText(cols, f, 's0', 3, '1D')).toBe('3 d ago');
  });

  it('names what has no name of its own', () => {
    const two = [...cols, { key: 'p4', kind: 'number' as const, title: 'RSI' }, { key: 'p5', kind: 'number' as const, title: '' }];
    expect(['p0', 'p1', 'p4', 'p5'].map((k) => columnName(two, k))).toEqual(['RSI', 'Average', 'RSI (2)', 'Plot 6']);
  });
});

it('what another version stored is read', () => {
  expect(readSetup(null)).toEqual(NO_SETUP);
  expect(readSetup({ id: 'lib:rsi', tf: '5m', first: 7, inputs: { in_0: 9 } })).toEqual({ id: 'lib:rsi', name: 'lib:rsi', inputs: { in_0: 9 }, tf: '1D', list: '', first: 500 });
  expect(readLook({ where: [{ col: 'p0', op: 'above', a: 'p0' }, { col: 'x', op: 'known' }, { col: 'p1', op: 'between', a: 9, b: 3 }, { col: 's0', op: 'within', a: 0 }, null], sort: 'constructor', up: 1, cols: ['p1', 'p1', 4] })).toEqual({
    where: [{ col: 'p1', op: 'between', a: 3, b: 9 }],
    sort: '',
    up: false,
    cols: ['p1'],
  });
});

// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { TileCell, TileChart, TileTable } from '../../../net/types';
import { keepColumns, keptColumns } from './kept';
import { cellText, chartTexts, columnsOf, nextSort, orderBy, plain, rowsOf, tableTexts, type TileStyle } from './model';
import { ticksOf } from './paint';
import { isWhole, labelsAt, rangeOf, whole, within, zoomed } from './scale';

const style: TileStyle = { decimals: 1, time: { zone: 'America/New_York', date: 'dmy', hour12: true } };
const cells = (...rows: Array<Array<string | number | null | undefined>>): TileCell[] =>
  rows.flatMap((r, row) => r.flatMap((v, col): TileCell[] => (v === undefined ? [] : [{ col, row, ...(v === null ? { na: true } : typeof v === 'number' ? { v } : { text: v }) }])));
const chart = (x: number[], ...plots: Array<Partial<TileChart['plots'][number]>>): TileChart => ({
  yFormat: 'price',
  precision: 2,
  x,
  plots: plots.map((p) => ({ style: 'line', width: 1, y: [], ...p })),
});

describe('cells of a tile', () => {
  it('writes numbers after the head of their column, and times in UTC', () => {
    const noon = Date.UTC(2026, 11, 24, 15, 5);
    expect(['price', 'volume', 'percent', 'date', 'time', 'datetime'].map((f) => cellText({ col: 0, row: 0, v: f.includes('t') && f !== 'percent' ? noon : 1234.567 }, f as 'price', style))).toEqual([
      '1,234.6', '1.2K', '1,234.57%', '24/12/2026', '3:05 PM', '24/12/2026 3:05 PM',
    ]);
  });
  it('shows a number without a head with all its digits', () => {
    expect([0.1 + 0.2, 1234.5, -7, 1e-7].map(plain)).toEqual(['0.3', '1234.5', '-7', '1e-7']);
    expect([cellText(undefined, 'price', style), cellText({ col: 0, row: 0, na: true }, 'price', style), cellText({ col: 0, row: 0, text: '5' }, 'price', style)]).toEqual(['', '∅', '5']);
  });
});

describe('a table of a tile', () => {
  const t: TileTable = {
    cols: 3,
    rows: 5,
    heads: [{ title: 'Name', format: 'price', sortable: true }, { title: 'P/L', format: 'percent', sortable: true }, { title: 'When', format: 'date', hidden: true }],
    cells: cells(['b2', 2], ['b10', -3, 0], [null, null], ['a', 'none'], [undefined, 10]),
  };
  const rows = rowsOf(t);
  it('sorts by what a cell is, and leaves what is empty at the end both ways', () => {
    expect(orderBy(rows, null)).toEqual([0, 1, 2, 3, 4]);
    expect(orderBy(rows, { col: 0, dir: 'asc' })).toEqual([3, 0, 1, 2, 4]);
    expect(orderBy(rows, { col: 0, dir: 'desc' })).toEqual([1, 0, 3, 2, 4]);
    expect(orderBy(rows, { col: 1, dir: 'asc' })).toEqual([1, 0, 4, 3, 2]);
    expect(orderBy(rows, { col: 1, dir: 'desc' })).toEqual([3, 4, 0, 1, 2]);
  });
  it('begins with the largest number or the first word, and ends with the order of the script', () => {
    expect(nextSort(null, 1, rows)).toEqual({ col: 1, dir: 'desc' });
    expect(nextSort({ col: 1, dir: 'desc' }, 1, rows)).toEqual({ col: 1, dir: 'asc' });
    expect(nextSort({ col: 1, dir: 'asc' }, 1, rows)).toBeNull();
    expect(nextSort({ col: 1, dir: 'asc' }, 0, rows)).toEqual({ col: 0, dir: 'asc' });
  });
  it('hides the columns the script or the user wants hidden, but not all', () => {
    expect(columnsOf(t, new Map())).toEqual([0, 1]);
    expect(columnsOf(t, new Map([[2, true], [0, false]]))).toEqual([1, 2]);
    expect(columnsOf(t, new Map([[0, false], [1, false]]))).toEqual([0]);
    expect(tableTexts(t, rows, [1, 0], [1, 2], style)).toEqual([['P/L', 'When'], ['-3.00%', '01/01/1970'], ['2.00%', '']]);
  });
  it('remembers the choice of columns, and forgets it with the last one', () => {
    keepColumns('s|T', new Map([[2, true]]));
    expect(keptColumns('s|T')).toEqual(new Map([[2, true]]));
    expect(keptColumns('s|other').size).toBe(0);
    for (let i = 0; i < 70; i++) keepColumns(`x${i}`, new Map([[0, false]]));
    expect(keptColumns('s|T').size).toBe(0);
    for (let i = 0; i < 70; i++) keepColumns(`x${i}`, new Map());
    expect(localStorage.getItem('chartwick.tileColumns')).toBeNull();
  });
});

describe('a chart of a tile', () => {
  it('takes in the values in sight and the base of columns', () => {
    const c = chart([0, 1, 2, 3], { y: [5, null, 7, 100] }, { style: 'columns', y: [20] });
    expect(rangeOf(c, { from: 1.5, to: 2.5 }).hi).toBeGreaterThan(100); // the line goes there
    const r = rangeOf(chart([0, 1], { y: [10, 20] }), whole(2));
    expect([r.lo, r.hi].map((v) => Number(v.toFixed(3)))).toEqual([9.4, 20.6]);
    expect(rangeOf(chart([0], { style: 'columns', y: [-4] }), whole(1)).hi).toBeGreaterThan(0);
    expect(rangeOf(chart([0], { style: 'area', histbase: 50, y: [40] }), whole(1)).hi).toBeGreaterThan(50);
    expect(rangeOf(chart([], {}), whole(0))).toEqual({ lo: 0, hi: 1 });
    expect(rangeOf(chart([0], { y: [0] }), whole(1))).toEqual({ lo: -1, hi: 1 });
  });
  it('zooms around a place and never past the ends', () => {
    const s = zoomed(whole(100), 0.5, 99.5, 100);
    expect(s).toEqual({ from: 49.5, to: 99.5 });
    expect(zoomed(s, 0.001, 99.5, 100)).toEqual({ from: 96.5, to: 99.5 });
    expect(isWhole(zoomed(s, 9, 60, 100), 100)).toBe(true);
    expect(within({ from: -20, to: 10 }, 100)).toEqual({ from: -0.5, to: 29.5 });
    expect(within({ from: 0, to: 1 }, 1)).toEqual(whole(1));
  });
  it('labels every so many positions, always the same ones', () => {
    expect(labelsAt({ from: 3, to: 44 }, 100, 7)).toEqual([10, 20, 30, 40]);
    expect(labelsAt({ from: 8, to: 49 }, 100, 7)).toEqual([10, 20, 30, 40]);
    expect(labelsAt(whole(3), 3, 0.2)).toEqual([0, 1, 2]);
    expect(labelsAt(whole(3), 3, 100)).toEqual([0]);
  });
  it('writes no number of the axis twice', () => {
    expect(ticksOf({ lo: 0, hi: 2 }, 400, (v) => v.toFixed(0)).map((x) => x.text)).toEqual(['0', '1', '2']);
  });
  it('gives its values as a table', () => {
    const c: TileChart = { ...chart([0, 3_600_000], { title: 'a', y: [1.23456, null] }, { y: [2] }), xFormat: 'time' };
    expect(chartTexts({ title: 'T' }, c, { ...style, time: { zone: 'UTC' } })).toEqual([['x', 'a', 'T 2'], ['00:00', '1.23456', '2'], ['01:00', '', '']]);
  });
});

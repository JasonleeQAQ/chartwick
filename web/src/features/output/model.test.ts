import { describe, expect, it } from 'vitest';
import type { TableCell, TableObject } from '../../net/types';
import { gridOf, MOST, numberOf, orderOf, shownOf, textsOf, toCsv, toTabs } from './model';

const table = (rows: string[][], merges?: TableObject['merges']): TableObject => ({
  position: 'top_right',
  cols: Math.max(...rows.map((r) => r.length)),
  rows: rows.length,
  cells: rows.flatMap((r, row) => r.map((text, col): TableCell => ({ col, row, text, hAlign: 'center', vAlign: 'center', size: 'normal' }))),
  merges,
});

describe('numbers in cells', () => {
  it('reads them as scripts write them', () => {
    const all: Array<[string, number]> = [['12', 12], ['+1.25%', 1.25], ['-3', -3], ['−3.5 %', -3.5], ['1,234.5', 1234.5], ['$3.2B', 3.2e9], ['-$40', -40], ['(4.1)', -4.1], ['▲ 2', 2], ['1.5x', 1.5], ['250 USD', 250], ['.5', 0.5], ['7K', 7000], ['1e-3', 0.001]];
    for (const [text, v] of all) expect(numberOf(text), text).toBeCloseTo(v);
    expect(numberOf('2026-01-02') as number).toBeLessThan(numberOf('2026-01-02 10:30') as number);
  });
  it('leaves words, times and names alone', () => {
    for (const text of ['', '–', 'n/a', 'Jan', '1W', '10:30', 'Q3 2024', '3/5', 'EMA 20', '600519.SH', '1.2.3']) expect(numberOf(text), text).toBeNull();
  });
});

describe('gridOf', () => {
  it('finds a title, the heads and the columns of numbers', () => {
    const g = gridOf(table([['Trades', 'x', 'x'], ['Side', 'P/L', 'Note'], ['Long', '+3', 'a'], ['Short', '-1', 'b'], ['Long', '–', '']], [[0, 0, 2, 0]]));
    expect(g.titles.map((r) => r.map((c) => [c.text, c.colSpan]))).toEqual([[['Trades', 3]]]);
    expect(g.heads?.map((c) => c.text)).toEqual(['Side', 'P/L', 'Note']);
    expect(g.numeric).toEqual([false, true, false]);
    expect(g.sortable).toBe(true);
    expect(orderOf(g, { col: 1, dir: 'asc' })).toEqual([1, 0, 2]);
    expect(orderOf(g, { col: 1, dir: 'desc' })).toEqual([0, 1, 2]);
    expect(orderOf(g, { col: 0, dir: 'desc' })).toEqual([0, 1, 2]);
  });

  it('has no heads where the names stand at the left', () => {
    const g = gridOf(table([['Close', '10'], ['Open', '9'], ['Volume', '7K']]));
    expect(g.heads).toBeNull();
    expect(g.numeric).toEqual([false, true]);
    expect(orderOf(g, { col: 1, dir: 'asc' })).toEqual([1, 0, 2]);
  });

  it('leaves out rows and columns without text', () => {
    const g = gridOf(table([['a', '', 'b'], ['', '', ''], ['c', '', 'd']]));
    expect(textsOf(g)).toEqual([['a', 'b'], ['c', 'd']]);
  });

  it('keeps the order where a cell reaches over rows', () => {
    const g = gridOf(table([['a', '2'], ['x', '1'], ['b', '3']], [[0, 0, 0, 1]]));
    expect(g.body[0][0].rowSpan).toBe(2);
    expect(g.sortable).toBe(false);
    expect(orderOf(g, { col: 1, dir: 'asc' })).toEqual([0, 1, 2]);
    expect(textsOf(g)).toEqual([['a', '2'], ['', '1'], ['b', '3']]);
  });

  it('is empty for a table without cells', () => {
    expect(gridOf({ position: 'top_left', cols: 2, rows: 2, cells: [] })).toMatchObject({ cols: 0, body: [], heads: null });
  });
});

describe('the largest tables a script can have', () => {
  const big = (cols: number, rows: number, merges?: TableObject['merges']): TableObject =>
    table(Array.from({ length: rows }, (_, r) => Array.from({ length: cols }, (_, c) => String(r * cols + c))), merges);
  const pairs = Array.from({ length: 5000 }, (_, i): [number, number, number, number] => [i, 0, i, 1]);

  it.each<[string, TableObject]>([
    ['10,000 columns', big(10_000, 1)],
    ['5,000 columns, each merged', big(5000, 2, pairs)],
    ['5,000 columns with heads', big(5000, 2)],
    ['100 by 100', big(100, 100)],
    ['10,000 rows', big(1, 10_000)],
  ])('%s are worked out at once and shown in part', (_name, t) => {
    const start = performance.now();
    const g = gridOf(t);
    const shown = shownOf(g, orderOf(g, null));
    // It took 2.2 s; now some 20 ms, and a busy machine needs its time.
    expect(performance.now() - start).toBeLessThan(500);
    const cells = shown.body.flat();
    expect(cells.length).toBeLessThanOrEqual(MOST.cells);
    expect(cells.every((c) => c.col + c.colSpan <= MOST.cols)).toBe(true);
    // A copy has all of it.
    expect(textsOf(g).flat().filter(Boolean)).toHaveLength(t.merges ? 5000 : 10_000);
  });

  it('shows the first rows of the order asked for', () => {
    const g = gridOf(big(1, 10_000));
    expect(shownOf(g, orderOf(g, { col: 0, dir: 'desc' })).body[0][0].text).toBe('9999');
  });

  it('cuts merged cells at the edge', () => {
    const g = gridOf(table([Array.from({ length: 150 }, (_, i) => String(i)), Array.from({ length: 150 }, (_, i) => String(i))], [[98, 0, 120, 0]]));
    expect(shownOf(g, [0, 1]).body[0].at(-1)).toMatchObject({ col: 98, colSpan: 2 });
  });
});

describe('text for other programs', () => {
  const rows = [['Name', 'P/L'], ['=1+1', '-3.5%'], ['a "b", c', '+1'], ['two\nlines', '–']];
  it('writes a file, with formulas made harmless and numbers left alone', () => {
    expect(toCsv([rows])).toBe('\ufeffName,P/L\r\n\'=1+1,-3.5%\r\n"a ""b"", c",+1\r\n"two\nlines",–\r\n');
    expect(toCsv([[['a']], [['b']]])).toBe('\ufeffa\r\n\r\nb\r\n');
  });
  it('writes lines for the clipboard', () => {
    expect(toTabs(rows)).toBe("Name\tP/L\n'=1+1\t-3.5%\na \"b\", c\t+1\ntwo lines\t–");
  });
});

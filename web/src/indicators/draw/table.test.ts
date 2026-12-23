import { describe, expect, it, vi } from 'vitest';
import type { TableCell, TableObject } from '../../net/types';
import type { Scope, TipArea } from './place';
import { drawTable, layoutTable, seenTables } from './table';

const cell = (col: number, row: number, text: string, over: Partial<TableCell> = {}): TableCell => ({ col, row, text, hAlign: 'center', vAlign: 'center', size: 'normal', ...over });
const table = (over: Partial<TableObject>): TableObject => ({ position: 'top_left', cols: 2, rows: 2, cells: [], ...over });
const pane = { width: 800, height: 400 };
/** Every letter is 10 px wide */
const measure = (text: string): number => text.length * 10;

describe('layoutTable', () => {
  it('makes columns and rows as large as their largest cell', () => {
    const l = layoutTable(table({ cells: [cell(0, 0, 'ab'), cell(0, 1, 'abcd'), cell(1, 0, 'x')] }), pane, measure);
    expect(l.xs).toEqual([0, 50, 70]);
    expect(l.cells[0].width).toBe(50);
    expect(l.cells[2].left).toBe(50);
    expect(l.cells[0].height).toBeCloseTo(14 * 1.3 + 5);
  });

  it('stands at each of the nine positions', () => {
    const at = (position: string): number[] => {
      const l = layoutTable(table({ position, cols: 1, rows: 1, cells: [cell(0, 0, '', { w: 10, h: 10 })] }), pane, measure);
      return [l.left, l.top];
    };
    expect(at('top_left')).toEqual([6, 6]);
    expect(at('top_center')).toEqual([360, 6]);
    expect(at('top_right')).toEqual([714, 6]);
    expect(at('middle_left')).toEqual([6, 180]);
    expect(at('middle_center')).toEqual([360, 180]);
    expect(at('middle_right')).toEqual([714, 180]);
    expect(at('bottom_left')).toEqual([6, 354]);
    expect(at('bottom_center')).toEqual([360, 354]);
    expect(at('bottom_right')).toEqual([714, 354]);
  });

  it('takes sizes in percent of the pane', () => {
    const l = layoutTable(table({ cols: 1, rows: 1, cells: [cell(0, 0, 'long text here', { w: 5, h: 20 })] }), pane, measure);
    expect([l.width, l.height]).toEqual([40, 80]);
  });

  it('merges cells: the first one covers all, the others are gone, the last grows when needed', () => {
    const cells = [cell(0, 0, 'abcdefghij'), cell(1, 0, 'hidden'), cell(0, 1, 'a'), cell(1, 1, 'b')];
    const l = layoutTable(table({ cells, merges: [[0, 0, 1, 0]] }), pane, measure);
    expect(l.cells.map((c) => c.cell.text)).toEqual(['abcdefghij', 'a', 'b']);
    expect(l.cells[0].width).toBe(110);
    expect(l.xs).toEqual([0, 20, 110]);
  });

  it('leaves room for the frame and the lines between cells, and none for empty columns', () => {
    const l = layoutTable(table({ cols: 3, cells: [cell(0, 0, 'a'), cell(2, 0, 'b')], frame: '#fff', frameWidth: 2, border: '#fff', borderWidth: 1 }), pane, measure);
    expect(l.xs).toEqual([2, 23, 23, 44]);
    expect(l.width).toBe(45);
  });

  it('fills the pane at 100 %, without a margin', () => {
    const l = layoutTable(table({ position: 'bottom_right', cols: 2, rows: 1, cells: [cell(0, 0, '', { w: 50, h: 100 }), cell(1, 0, '', { w: 50 })] }), pane, measure);
    expect([l.left, l.top, l.width, l.height]).toEqual([0, 0, 800, 400]);
  });

  it('knows the places without a cell, for the lines around them, and merged ones as one', () => {
    const cells = [cell(0, 0, 'title'), cell(0, 1, 'a'), cell(1, 2, 'b')];
    const l = layoutTable(table({ rows: 4, cells, merges: [[0, 0, 1, 0]], border: '#fff', borderWidth: 1 }), pane, measure);
    // The title, then two rows of two; the last row has no cell and no height.
    expect(l.places).toHaveLength(5);
    expect(l.places[0].width).toBe(l.width);
  });

  it('shows only the newest of the tables at one place', () => {
    const at = (position: string, text: string, overlay = false): TableObject => table({ position, overlay, cells: text ? [cell(0, 0, text)] : [] });
    const seen = seenTables([at('top_left', 'old'), at('top_left', 'new'), at('top_right', 'other'), at('top_left', 'on the bars', true), at('top_right', '')]);
    expect(seen.map((t) => t.cells[0].text)).toEqual(['new', 'other', 'on the bars']);
  });

  it('draws only the cells in sight of a table with 10,000 columns, and lays it out once', () => {
    let [texts, measured] = [0, 0];
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (o, k: string) => o[k] ?? (k === 'measureText' ? (x: string) => (measured++, { width: 7 * x.length }) : k === 'fillText' ? () => texts++ : () => undefined),
      set: (o, k: string, v) => ((o[k] = v), true),
    });
    const s = { ctx, hpr: 1, vpr: 1, ...pane } as unknown as Scope;
    const t = table({ cols: 10_000, rows: 1, cells: Array.from({ length: 10_000 }, (_, i) => cell(i, 0, `w${i}`, { tc: '#fff' })), position: 'top_left' });
    const start = performance.now();
    const tips: TipArea[] = [];
    drawTable(s, t, tips);
    expect(performance.now() - start).toBeLessThan(500);
    expect(texts).toBeGreaterThan(5);
    expect(texts).toBeLessThan(60);
    expect(tips).toHaveLength(texts + 1);
    const before = measured;
    const picture = { getContext: () => null };
    vi.stubGlobal('document', { createElement: () => picture });
    drawTable(s, t, []);
    vi.unstubAllGlobals();
    expect(measured).toBe(before);
  });
});

import { describe, expect, it } from 'vitest';
import type { TableCell, TableObject } from '../../net/types';
import { layoutTable } from './table';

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
    expect(l.cells[0].height).toBeCloseTo(13 * 1.3 + 5);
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
});

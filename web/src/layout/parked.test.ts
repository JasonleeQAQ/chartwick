import { describe, expect, it } from 'vitest';
import type { ChartCellState } from '../chart/state';
import { UndoStack } from '../core/undo';
import { Parked, putBack, type Parkable } from './parked';

class Fake implements Parkable {
  gone = 0;
  constructor(readonly id: string) {}
  snapshot = (): ChartCellState => ({ id: this.id }) as ChartCellState;
  destroy = (): void => void this.gone++;
}

function setup(n: number, limit = 200) {
  const cells = Array.from({ length: n }, (_, i) => new Fake(`c${i + 1}`));
  const at = { cells: cells.slice(), spare: [], undo: new UndoStack(limit) };
  const parked = new Parked<Fake>(at);
  const close = (c: Fake): void => {
    const before = at.cells.slice();
    const go = (): void => void (at.cells = at.cells.filter((x) => x !== c));
    go();
    parked.push([c], { label: 'close', undo: () => (at.cells = putBack(at.cells, before, [c])), redo: go });
  };
  const other = (): void => at.undo.push({ label: 'other', undo: () => undefined, redo: () => undefined });
  return { cells, at, parked, close, other, ids: () => at.cells.map((c) => c.id).join(' ') };
}

describe('charts that were closed', () => {
  it('come back alive at their place, and the steps before them stay', () => {
    const { cells, at, parked, close, other, ids } = setup(3);
    other();
    close(cells[1]);
    expect(ids()).toBe('c1 c3');
    expect(parked.ids()).toEqual(['c2']);
    at.undo.undo();
    expect(ids()).toBe('c1 c2 c3');
    expect(parked.ids()).toEqual([]);
    expect(at.undo.undoLabel).toBe('other');
    at.undo.redo();
    expect(ids()).toBe('c1 c3');
    expect(cells.map((c) => c.gone)).toEqual([0, 0, 0]);
  });

  it('are let go when no step can bring them back', () => {
    const { cells, at, close, other } = setup(3, 2);
    close(cells[0]);
    other();
    expect(cells[0].gone).toBe(0);
    other();
    expect(cells[0].gone).toBe(1);
    close(cells[1]);
    at.undo.clear();
    expect(cells.map((c) => c.gone)).toEqual([1, 1, 0]);
  });

  it('that are back are not let go with the step that was undone', () => {
    const { cells, at, close, other } = setup(2);
    close(cells[0]);
    at.undo.undo();
    other();
    expect(at.undo.canRedo).toBe(false);
    expect(cells[0].gone).toBe(0);
  });

  it('are not kept without end: the oldest goes with the steps before it', () => {
    const { cells, at, parked, close, other } = setup(12);
    other();
    cells.slice(0, 9).forEach(close);
    expect(cells.slice(0, 10).map((c) => c.gone)).toEqual([1, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(parked.ids()).toHaveLength(8);
    while (at.undo.canUndo) at.undo.undo();
    expect(at.cells.map((c) => c.id)).toEqual(['c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9', 'c10', 'c11', 'c12']);
  });
});

it('puts back as near to the old place as there is one', () => {
  expect(putBack(['a', 'c'], ['a', 'b', 'c'], ['b'])).toEqual(['a', 'b', 'c']);
  expect(putBack(['c'], ['a', 'x', 'b'], ['b'])).toEqual(['c', 'b']);
  expect(putBack(['a', 'b'], ['a', 'b'], ['b'])).toEqual(['a', 'b']);
});

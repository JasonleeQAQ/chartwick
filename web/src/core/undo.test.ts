import { describe, expect, it } from 'vitest';
import { UndoStack } from './undo';

function setup() {
  let clock = 1000;
  const stack = new UndoStack(3, () => clock);
  const box = { v: 0 };
  const set = (to: number, mergeKey?: string): void => {
    const from = box.v;
    box.v = to;
    stack.push({
      label: `set ${to}`,
      mergeKey,
      undo: () => (box.v = from),
      redo: () => (box.v = to),
    });
  };
  return { stack, box, set, tick: (ms: number) => (clock += ms) };
}

describe('undo stack', () => {
  it('undoes, redoes and drops the redo branch on a new change', () => {
    const { stack, box, set } = setup();
    set(1);
    set(2);
    stack.undo();
    expect(box.v).toBe(1);
    stack.redo();
    expect(box.v).toBe(2);
    stack.undo();
    set(9);
    expect(stack.canRedo).toBe(false);
    stack.undo();
    expect(box.v).toBe(1);
  });

  it('collapses quick changes with the same key', () => {
    const { stack, box, set, tick } = setup();
    set(1, 'drag');
    tick(100);
    set(2, 'drag');
    tick(100);
    set(3, 'drag');
    tick(600);
    set(4, 'drag');
    stack.undo();
    expect(box.v).toBe(3);
    stack.undo();
    expect(box.v).toBe(0);
    expect(stack.canUndo).toBe(false);
    stack.redo();
    expect(box.v).toBe(3);
  });

  it('groups entries and undoes them in reverse', () => {
    const { stack, box, set } = setup();
    const order: number[] = [];
    stack.group('both', () => {
      set(1);
      stack.group('inner', () => set(5));
      stack.push({ label: 'log', undo: () => order.push(box.v), redo: () => undefined });
    });
    expect(stack.undoLabel).toBe('both');
    stack.undo();
    expect(order).toEqual([5]);
    expect(box.v).toBe(0);
    expect(stack.canUndo).toBe(false);
  });

  it('does not record what undo itself triggers, and keeps to its limit', () => {
    const { stack, box, set } = setup();
    stack.push({ label: 'x', undo: () => set(7), redo: () => set(8) });
    stack.undo();
    expect(box.v).toBe(7);
    expect(stack.canUndo).toBe(false);
    for (let i = 0; i < 5; i++) set(i);
    let n = 0;
    while (stack.canUndo) {
      stack.undo();
      n++;
    }
    expect(n).toBe(3);
  });

  it('tells steps that nobody can reach any more, each once', () => {
    const stack = new UndoStack(2, () => 0);
    const out: string[] = [];
    const add = (label: string, mergeKey?: string): void => stack.push({ label, mergeKey, undo: () => undefined, redo: () => undefined, drop: () => out.push(label) });
    add('a');
    add('b', 'k');
    add('c', 'k');
    expect(out).toEqual([]);
    add('d');
    expect(out).toEqual(['a']);
    stack.undo();
    add('e');
    expect(out).toEqual(['a', 'd']);
    stack.group('g', () => (add('f'), add('h')));
    expect(out).toEqual(['a', 'd', 'b', 'c']);
    stack.clear();
    expect(out).toEqual(['a', 'd', 'b', 'c', 'e', 'f', 'h']);
  });
});

import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { blockSelection, growBlock, type Block } from './columns';

const state = EditorState.create({ doc: 'aaaaaa\nbb\ncccccc\ndddd', extensions: EditorState.allowMultipleSelections.of(true) });
const text = (b: Block): string[] => blockSelection(state, b).ranges.map((r) => state.sliceDoc(r.from, r.to));
const at = (line: number, col: number): Block => ({ from: { line, col }, to: { line, col } });

describe('columns selected with the keys', () => {
  it('has a range in each line that reaches into the block', () => {
    let b = growBlock(state, at(1, 3), 2, 0);
    b = growBlock(state, b, 0, 2);
    expect(b.to).toEqual({ line: 3, col: 5 });
    // The second line is too short for it.
    expect(text(b)).toEqual(['aa', 'cc']);
  });

  it('keeps its column across a short line, and goes back the way it came', () => {
    let b = growBlock(state, at(1, 5), 1, 0);
    expect(b.to).toEqual({ line: 2, col: 5 });
    b = growBlock(state, b, 1, -1);
    expect(text(b)).toEqual(['a', 'c']);
    b = growBlock(state, growBlock(state, b, -1, 0), -1, 1);
    expect(text(b)).toEqual(['']);
  });

  it('stops at the edges of the text', () => {
    expect(growBlock(state, at(1, 0), -5, -3).to).toEqual({ line: 1, col: 0 });
    expect(growBlock(state, at(3, 6), 9, 9).to).toEqual({ line: 4, col: 6 });
  });

  it('is upside down and right to left when drawn that way', () => {
    const sel = blockSelection(state, { from: { line: 4, col: 4 }, to: { line: 3, col: 2 } });
    expect(sel.ranges.map((r) => [state.sliceDoc(r.from, r.to), r.anchor > r.head])).toEqual([['cc', true], ['dd', true]]);
    expect(sel.main.from).toBe(state.doc.line(3).from + 2);
  });
});

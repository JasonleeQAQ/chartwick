import { EditorSelection, StateEffect, StateField, type EditorState } from '@codemirror/state';
import { EditorView, type Command } from '@codemirror/view';

export interface Corner {
  line: number;
  /** Characters before it; may lie beyond the end of a short line */
  col: number;
}
export interface Block {
  from: Corner;
  to: Corner;
}

const setBlock = StateEffect.define<Block>();

/** The block the keys have drawn, until something else moves the cursor or changes the text. */
export const columnBlock = StateField.define<Block | null>({
  create: () => null,
  update(now, tr) {
    for (const e of tr.effects) if (e.is(setBlock)) return e.value;
    return tr.selection || tr.docChanged ? null : now;
  },
});

const cornerOf = (state: EditorState, pos: number): Corner => {
  const l = state.doc.lineAt(pos);
  return { line: l.number, col: pos - l.from };
};

/** The block after its free corner went `lines` down and `cols` to the right. */
export function growBlock(state: EditorState, b: Block, lines: number, cols: number): Block {
  const line = Math.max(1, Math.min(state.doc.lines, b.to.line + lines));
  let longest = 0;
  for (let n = Math.min(b.from.line, line); n <= Math.max(b.from.line, line); n++) longest = Math.max(longest, state.doc.line(n).length);
  return { from: b.from, to: { line, col: Math.max(0, Math.min(Math.max(longest, b.to.col), b.to.col + cols)) } };
}

/** One range in each line of the block that reaches into it; the newest line is the main one. */
export function blockSelection(state: EditorState, b: Block): EditorSelection {
  const step = b.to.line < b.from.line ? -1 : 1;
  const left = Math.min(b.from.col, b.to.col);
  const ranges = [];
  for (let n = b.from.line; n !== b.to.line + step; n += step) {
    const l = state.doc.line(n);
    if (l.length < left) continue;
    ranges.push(EditorSelection.range(l.from + Math.min(l.length, b.from.col), l.from + Math.min(l.length, b.to.col)));
  }
  if (ranges.length === 0) ranges.push(EditorSelection.cursor(state.doc.line(b.to.line).to));
  return EditorSelection.create(ranges, ranges.length - 1);
}

/** Grows or shrinks the selected columns; `pages` counts in screens. */
export const selectColumns =
  (lines: number, cols: number, pages = 0): Command =>
  (view) => {
    const { state } = view;
    const { main } = state.selection;
    const now = state.field(columnBlock, false) ?? { from: cornerOf(state, main.anchor), to: cornerOf(state, main.head) };
    const page = Math.max(1, Math.floor(view.scrollDOM.clientHeight / view.defaultLineHeight) - 1);
    const next = growBlock(state, now, lines + pages * page, cols);
    const line = state.doc.line(next.to.line);
    view.dispatch({
      selection: blockSelection(state, next),
      effects: [setBlock.of(next), EditorView.scrollIntoView(line.from + Math.min(line.length, next.to.col))],
      userEvent: 'select',
    });
    return true;
  };

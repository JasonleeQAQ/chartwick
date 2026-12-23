import {
  addCursorAbove,
  addCursorBelow,
  copyLineDown,
  copyLineUp,
  cursorDocEnd,
  cursorDocStart,
  cursorMatchingBracket,
  cursorPageDown,
  cursorPageUp,
  deleteLine,
  deleteToLineEnd,
  indentLess,
  indentMore,
  insertTab,
  lineComment,
  lineUncomment,
  moveLineDown,
  moveLineUp,
  redo,
  selectLine,
  toggleLineComment,
  undo,
  undoSelection,
} from '@codemirror/commands';
import { closeCompletion, startCompletion } from '@codemirror/autocomplete';
import { foldAll, foldCode, unfoldAll, unfoldCode } from '@codemirror/language';
import { nextDiagnostic, previousDiagnostic } from '@codemirror/lint';
import { findNext, findPrevious, gotoLine, openSearchPanel, selectNextOccurrence, selectSelectionMatches } from '@codemirror/search';
import { EditorSelection, type EditorState, type StateCommand } from '@codemirror/state';
import type { Command, EditorView, KeyBinding } from '@codemirror/view';
import { showHints } from './assist';
import { selectColumns } from './columns';

/** Selects the word at the cursor, when nothing is selected. */
function selectWord(view: EditorView): boolean {
  const { main } = view.state.selection;
  if (!main.empty) return true;
  const word = view.state.wordAt(main.head);
  if (!word) return false;
  view.dispatch({ selection: word });
  return true;
}

const allOccurrences: Command = (view) => selectWord(view) && selectSelectionMatches(view);

/** Leaves the last selection found by Ctrl+D and goes on to the one after it. */
const skipOccurrence: Command = (view) => {
  const { ranges, mainIndex } = view.state.selection;
  if (!selectNextOccurrence(view)) return false;
  if (ranges.length === 0) return true;
  const now = view.state.selection;
  const skipped = ranges[mainIndex];
  const rest = now.ranges.filter((r) => r.from !== skipped.from || r.to !== skipped.to);
  if (rest.length > 0 && rest.length < now.ranges.length) view.dispatch({ selection: EditorSelection.create(rest, rest.length - 1) });
  return true;
};

const cursorsAtLineEnds: Command = (view) => {
  const { doc, selection } = view.state;
  const out = selection.ranges.flatMap((r) => {
    const [a, b] = [doc.lineAt(r.from).number, doc.lineAt(r.to).number];
    return Array.from({ length: b - a + 1 }, (_, i) => EditorSelection.cursor(doc.line(a + i).to));
  });
  view.dispatch({ selection: EditorSelection.create(out) });
  return true;
};

const insertLineAbove: Command = (view) => {
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  const indent = /^\s*/.exec(line.text)?.[0] ?? '';
  view.dispatch({ changes: { from: line.from, insert: `${indent}\n` }, selection: { anchor: line.from + indent.length }, scrollIntoView: true, userEvent: 'input' });
  return true;
};

const trimLines: StateCommand = ({ state, dispatch }) => {
  const changes = [];
  for (let n = 1; n <= state.doc.lines; n++) {
    const line = state.doc.line(n);
    const end = line.text.trimEnd().length;
    if (end < line.text.length) changes.push({ from: line.from + end, to: line.to });
  }
  if (changes.length > 0) dispatch(state.update({ changes, userEvent: 'delete' }));
  return true;
};

/** Rewrites what is selected, or the word at the cursor. */
const recase = (change: (s: string) => string): Command => (view) => {
  if (!selectWord(view)) return false;
  const { state } = view;
  view.dispatch(state.changeByRange((r) => {
    const insert = change(state.sliceDoc(r.from, r.to));
    return { changes: { from: r.from, to: r.to, insert }, range: EditorSelection.range(r.from, r.from + insert.length) };
  }), { userEvent: 'input' });
  return true;
};

/** Sorts the selected lines. */
const sortLines: Command = ({ state, dispatch }) => {
  const { main } = state.selection;
  const [a, b] = [state.doc.lineAt(main.from), state.doc.lineAt(main.to)];
  if (a.number === b.number) return false;
  const insert = state.sliceDoc(a.from, b.to).split('\n').sort((x, y) => x.localeCompare(y)).join('\n');
  dispatch(state.update({ changes: { from: a.from, to: b.to, insert }, selection: { anchor: a.from, head: a.from + insert.length }, userEvent: 'input' }));
  return true;
};

const PAIRS: Record<string, string> = { '(': ')', '[': ']', '{': '}' };

/** The next larger piece around a selection: word, inside of brackets, with them, line, everything. */
function larger(state: EditorState, from: number, to: number): { from: number; to: number } {
  if (from === to) {
    const w = state.wordAt(from);
    if (w && w.to > w.from) return { from: w.from, to: w.to };
  }
  const text = state.doc.toString();
  const open: number[] = [];
  let depth = 0;
  for (let i = from - 1, n = 0; i >= 0 && n < 5000; i--, n++) {
    if (')]}'.includes(text[i])) depth++;
    else if ('([{'.includes(text[i])) {
      if (depth === 0) {
        open.push(i);
        break;
      }
      depth--;
    }
  }
  if (open.length > 0) {
    const start = open[0];
    let level = 0;
    for (let i = start; i < text.length; i++) {
      if (text[i] === text[start]) level++;
      else if (text[i] === PAIRS[text[start]] && --level === 0) {
        if (i < to) break;
        return start + 1 < from || i > to ? { from: start + 1, to: i } : { from: start, to: i + 1 };
      }
    }
  }
  const [a, b] = [state.doc.lineAt(from), state.doc.lineAt(to)];
  const start = a.from + (/^\s*/.exec(a.text)?.[0].length ?? 0);
  if (start < from || b.to > to) return { from: Math.min(start, from), to: b.to };
  return { from: 0, to: state.doc.length };
}

const before = new WeakMap<EditorView, Array<{ from: number; to: number }>>();

const expandSelection: Command = (view) => {
  const { from, to } = view.state.selection.main;
  const stack = before.get(view) ?? [];
  const last = stack.at(-1);
  // Something else was selected in between.
  const next = larger(view.state, from, to);
  before.set(view, [...(last && last.from >= from && last.to <= to ? stack : []), { from, to }]);
  view.dispatch({ selection: { anchor: next.from, head: next.to } });
  return true;
};

const shrinkSelection: Command = (view) => {
  const stack = before.get(view) ?? [];
  const last = stack.pop();
  const { from, to } = view.state.selection.main;
  if (!last || last.from < from || last.to > to) return false;
  view.dispatch({ selection: { anchor: last.from, head: last.to } });
  return true;
};

const replace: Command = (view) => {
  openSearchPanel(view);
  requestAnimationFrame(() => view.dom.querySelector<HTMLInputElement>('.cm-search [name=replace]')?.focus());
  return true;
};

const hintsHere: Command = (view) => {
  closeCompletion(view);
  view.dispatch({ effects: showHints.of(true) });
  return true;
};

/** Text commands by the name menus and the palette use for them. */
export const TEXT = {
  undo,
  redo,
  comment: toggleLineComment,
  commentAdd: lineComment,
  commentRemove: lineUncomment,
  find: openSearchPanel,
  replace,
  findNext,
  findPrevious,
  goToLine: gotoLine,
  allOccurrences,
  nextOccurrence: selectNextOccurrence,
  skipOccurrence,
  moveUp: moveLineUp,
  moveDown: moveLineDown,
  copyUp: copyLineUp,
  copyDown: copyLineDown,
  deleteLine,
  indent: indentMore,
  outdent: indentLess,
  fold: foldCode,
  unfold: unfoldCode,
  foldAll,
  unfoldAll,
  trim: trimLines,
  upper: recase((s) => s.toUpperCase()),
  lower: recase((s) => s.toLowerCase()),
  sort: sortLines,
  complete: startCompletion,
  hints: hintsHere,
  nextProblem: nextDiagnostic,
  previousProblem: previousDiagnostic,
} satisfies Record<string, Command | StateCommand>;

export type TextCommand = keyof typeof TEXT;

const key = (k: string, run: Command | StateCommand): KeyBinding => ({ key: k, run: run as Command, preventDefault: true });

/** Shortcuts of the text itself; those of the editor around it are in the panel. */
export const textKeys: readonly KeyBinding[] = [
  key('Mod-k Mod-c', lineComment),
  key('Mod-k Mod-u', lineUncomment),
  key('Mod-k Mod-x', trimLines),
  key('Mod-k Mod-d', skipOccurrence),
  key('Mod-k Mod-[', foldAll),
  key('Mod-k Mod-]', unfoldAll),
  key('Mod-k Mod-0', foldAll),
  key('Mod-k Mod-j', unfoldAll),
  key('Mod-Alt-[', foldCode),
  key('Mod-Alt-]', unfoldCode),
  key('Mod-Shift-Enter', insertLineAbove),
  key('Alt-Delete', deleteToLineEnd),
  key('Mod-Shift-k', deleteLine),
  key('Alt-ArrowUp', moveLineUp),
  key('Alt-ArrowDown', moveLineDown),
  key('Shift-Alt-ArrowUp', copyLineUp),
  key('Shift-Alt-ArrowDown', copyLineDown),
  key('Mod-Alt-ArrowUp', addCursorAbove),
  key('Mod-Alt-ArrowDown', addCursorBelow),
  key('Shift-Alt-i', cursorsAtLineEnds),
  key('Shift-Alt-ArrowRight', expandSelection),
  key('Shift-Alt-ArrowLeft', shrinkSelection),
  key('Shift-Mod-Alt-ArrowUp', selectColumns(-1, 0)),
  key('Shift-Mod-Alt-ArrowDown', selectColumns(1, 0)),
  key('Shift-Mod-Alt-ArrowLeft', selectColumns(0, -1)),
  key('Shift-Mod-Alt-ArrowRight', selectColumns(0, 1)),
  key('Shift-Mod-Alt-PageUp', selectColumns(0, 0, -1)),
  key('Shift-Mod-Alt-PageDown', selectColumns(0, 0, 1)),
  key('Ctrl-ArrowUp', cursorDocStart),
  key('Ctrl-ArrowDown', cursorDocEnd),
  key('Ctrl-PageUp', cursorPageUp),
  key('Ctrl-PageDown', cursorPageDown),
  key('Mod-Shift-\\', cursorMatchingBracket),
  key('Mod-g', gotoLine),
  key('F3', findNext),
  key('Shift-F3', findPrevious),
  key('Mod-Alt-f', replace),
  key('Mod-F2', allOccurrences),
  key('Mod-Shift-l', allOccurrences),
  key('Alt-Enter', allOccurrences),
  key('Mod-d', selectNextOccurrence),
  key('Mod-l', selectLine),
  key('Mod-u', undoSelection),
  key('Alt-Space', startCompletion),
  key('Mod-Shift-Space', hintsHere),
  key('F8', nextDiagnostic),
  key('Shift-F8', previousDiagnostic),
  { key: 'Tab', run: (view) => (view.state.selection.ranges.some((r) => !r.empty) ? indentMore(view) : insertTab(view)), shift: indentLess },
];

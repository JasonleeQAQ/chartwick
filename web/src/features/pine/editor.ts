import { closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { bracketMatching, codeFolding, foldGutter, foldService, indentService, indentUnit, StreamLanguage, syntaxTree } from '@codemirror/language';
import { lintGutter, setDiagnostics, type Diagnostic as Mark } from '@codemirror/lint';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, Prec, StateEffect, StateField, type Extension } from '@codemirror/state';
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  gutter,
  GutterMarker,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
  type KeyBinding,
} from '@codemirror/view';
import { t } from '../../core/i18n';
import { said } from '../../core/said';
import type { Diagnostic, LineCost, OwnName } from '../../net/types';
import { h } from '../../ui/dom';
import { assist } from './assist';
import { columnBlock } from './columns';
import type { EditorLook } from './host';
import { chainAt, wordAt } from './lang/scan';
import { pineParser } from './lang/tokens';
import { indentAfter, indentOf, LOOK, STEP, wrapAt } from './lang/wrap';
import { look } from './look';
import { minimap } from './minimap';
import { tellTypes } from './own-types';
import { TEXT, textKeys, type TextCommand } from './text-commands';

const language = StreamLanguage.define(pineParser);

/** The lines above one, as many as matter to it */
const linesAbove = ({ doc }: EditorState, line: number): string[] => (line > 1 ? doc.sliceString(doc.line(Math.max(1, line - LOOK)).from, doc.line(line - 1).to).split('\n') : []);

/** A new line stands as deep as the one before, or a step deeper when that opened a block or a bracket. */
const indentation = indentService.of((ctx, pos) => {
  const line = ctx.state.doc.lineAt(pos);
  const above = linesAbove(ctx.state, line.number);
  if (ctx.simulatedBreak !== null) return indentAfter([...above, line.text.slice(0, pos - line.from)]);
  return pos > line.from ? indentOf(line.text) : indentAfter(above);
});

/** Enter within `x = a + b` puts brackets around the expression, in which it may go on in the next line as it likes. */
const wrapExpression = ({ state, dispatch }: EditorView): boolean => {
  const { main, ranges } = state.selection;
  if (state.readOnly || ranges.length > 1 || !main.empty) return false;
  const { doc } = state;
  const line = doc.lineAt(main.head);
  const w = wrapAt(linesAbove(state, line.number), line.text, main.head - line.from, line.number < doc.lines ? doc.line(line.number + 1).text : undefined);
  if (!w) return false;
  const changes = state.changes([
    { from: line.from + w.open, insert: '(' },
    { from: line.from + w.from, to: line.from + w.to, insert: `${state.lineBreak}${' '.repeat(w.indent)}` },
    { from: line.from + w.close, insert: ')' },
  ]);
  dispatch({ changes, selection: { anchor: changes.mapPos(line.from + w.to, 1) }, scrollIntoView: true, userEvent: 'input' });
  return true;
};

/** In a comment nothing closes by itself, and in a text only the quotes; what is selected goes into brackets anywhere. */
const pairs = Prec.high(
  EditorState.languageData.of((state, pos) => {
    const { name, from, to } = syntaxTree(state).resolveInner(pos, -1);
    if (!state.selection.main.empty) return [];
    if (/comment|meta/.test(name)) return [{ closeBrackets: { brackets: [] } }];
    const inside = name.includes('string') && (pos < to || !/["']$/.test(state.sliceDoc(from, to)));
    return inside ? [{ closeBrackets: { brackets: ['"', "'", '"""', "'''"] } }] : [];
  }),
);

/** Blocks are what stands further in below a line; `//#region` marks its own. */
const folding = foldService.of((state, start, end) => {
  const { doc } = state;
  const first = doc.lineAt(start);
  if (/^\s*\/\/\s*#region\b/.test(first.text)) {
    for (let n = first.number + 1, depth = 1; n <= doc.lines; n++) {
      const l = doc.line(n);
      if (/^\s*\/\/\s*#region\b/.test(l.text)) depth++;
      else if (/^\s*\/\/\s*#endregion\b/.test(l.text) && --depth === 0) return { from: end, to: l.to };
    }
    return null;
  }
  if (!first.text.trim() || /^\s*\/\//.test(first.text)) return null;
  const base = indentOf(first.text);
  let last = 0;
  for (let n = first.number + 1; n <= doc.lines; n++) {
    const l = doc.line(n);
    if (!l.text.trim()) continue;
    if (indentOf(l.text) <= base) break;
    last = l.to;
  }
  return last > end ? { from: end, to: last } : null;
});

// --- Time per line -----------------------------------------------------------------

const setCosts = StateEffect.define<readonly LineCost[] | null>();

class CostMarker extends GutterMarker {
  constructor(
    private readonly ms: number,
    private readonly part: number,
  ) {
    super();
  }
  override eq(o: CostMarker): boolean {
    return o.ms === this.ms && o.part === this.part;
  }
  override toDOM(): Node {
    const el = h('span', { class: 'pine-cost' }, this.part >= 0.001 ? `${(this.part * 100).toFixed(1)}%` : '');
    el.style.setProperty('--part', String(Math.min(1, this.part)));
    el.title = `${this.ms.toFixed(2)} ms`;
    return el;
  }
}

const costs = StateField.define<{ by: Map<number, LineCost>; total: number } | null>({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects) {
      if (!e.is(setCosts)) continue;
      const own = e.value?.filter((c) => !c.file) ?? null;
      return own && { by: new Map(own.map((c) => [c.line, c])), total: (e.value ?? []).reduce((n, c) => n + c.selfMs, 0) };
    }
    // Lines have moved: the numbers would stand at the wrong ones.
    return tr.docChanged ? null : v;
  },
});

const costGutter = gutter({
  class: 'pine-costs',
  lineMarker: (view, line) => {
    const v = view.state.field(costs);
    const c = v?.by.get(view.state.doc.lineAt(line.from).number);
    return v && c ? new CostMarker(c.ms, v.total > 0 ? c.selfMs / v.total : 0) : null;
  },
  lineMarkerChange: (u) => u.startState.field(costs) !== u.state.field(costs),
});

// --- The editor -----------------------------------------------------------------------

export interface EditorHost {
  keys: readonly KeyBinding[];
  onChange(): void;
  onCursor(line: number, col: number, selected: number): void;
  /** Ctrl+click on a word */
  onWord(word: string, line: number): void;
}

export interface Position {
  line: number;
  col: number;
}

/** CodeMirror for Pine: what the panel needs of it. */
export class PineText {
  readonly view: EditorView;
  private readonly readOnly = new Compartment();
  private readonly wrap = new Compartment();
  private wrapped = false;
  private readonly map = new Compartment();
  private mapped = false;
  private readonly base: Extension;

  constructor(parent: HTMLElement, host: EditorHost) {
    this.base = [
      keymap.of([...host.keys, ...textKeys]),
      lintGutter(),
      costs,
      costGutter,
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      history(),
      codeFolding(),
      foldGutter(),
      drawSelection(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      EditorState.tabSize.of(STEP),
      indentUnit.of(' '.repeat(STEP)),
      indentation,
      folding,
      language,
      bracketMatching(),
      pairs,
      closeBrackets(),
      assist(),
      columnBlock,
      rectangularSelection({ eventFilter: (ev) => ev.altKey && ev.shiftKey }),
      EditorView.clickAddsSelectionRange.of((ev) => ev.altKey && !ev.shiftKey),
      crosshairCursor({ key: 'Alt' }),
      highlightActiveLine(),
      highlightSelectionMatches(),
      search({ top: true }),
      look,
      EditorState.phrases.of(phrases()),
      EditorView.contentAttributes.of({ 'aria-label': t('panel.pine'), spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off' }),
      EditorView.domEventHandlers({
        mousedown: (ev, view) => {
          if (!(ev.ctrlKey || ev.metaKey) || ev.button !== 0) return false;
          const pos = view.posAtCoords({ x: ev.clientX, y: ev.clientY });
          if (pos === null) return false;
          const line = view.state.doc.lineAt(pos);
          const w = wordAt(line.text, pos - line.from);
          if (!w) return false;
          ev.preventDefault();
          host.onWord(w.word, line.number);
          return true;
        },
      }),
      EditorView.updateListener.of((u) => {
        parent.classList.toggle('profiled', u.state.field(costs) !== null);
        if (u.docChanged) host.onChange();
        if (u.docChanged || u.selectionSet) {
          const at = this.cursor;
          host.onCursor(at.line, at.col, u.state.selection.ranges.reduce((n, r) => n + r.to - r.from, 0));
        }
      }),
      keymap.of([{ key: 'Enter', run: wrapExpression }, ...closeBracketsKeymap, ...completionKeymap, ...searchKeymap, ...historyKeymap, ...defaultKeymap]),
    ];
    this.view = new EditorView({ parent, state: this.stateOf('', false) });
  }

  private stateOf(doc: string, readOnly: boolean): EditorState {
    return EditorState.create({ doc, extensions: [this.base, this.readOnly.of(lock(readOnly)), this.wrap.of(this.wrapped ? EditorView.lineWrapping : []), this.map.of(this.mapped ? minimap : [])] });
  }

  get text(): string {
    return this.view.state.doc.toString();
  }

  /** Another script: its own undo history. */
  open(text: string, readOnly: boolean, at?: number): void {
    this.view.setState(this.stateOf(text, readOnly));
    // Always a change of the selection: the status line shows where it is.
    this.view.dispatch({ selection: { anchor: Math.min(at ?? 0, this.view.state.doc.length) }, scrollIntoView: true });
  }

  setReadOnly(on: boolean): void {
    this.view.dispatch({ effects: this.readOnly.reconfigure(lock(on)) });
  }

  setLook({ wrap, ruler, map, size }: EditorLook): void {
    this.wrapped = wrap;
    this.mapped = map;
    this.view.dom.parentElement?.classList.toggle('ruled', ruler);
    this.view.dom.style.setProperty('--code-size', `${size}px`);
    this.view.dispatch({ effects: [this.wrap.reconfigure(wrap ? EditorView.lineWrapping : []), this.map.reconfigure(map ? minimap : [])] });
    this.view.requestMeasure();
  }

  /** Changes the whole text as one undo step, touching only what differs. */
  replace(text: string): void {
    const old = this.text;
    if (text === old) return;
    let from = 0;
    while (from < old.length && from < text.length && old[from] === text[from]) from++;
    let end = 0;
    while (end < old.length - from && end < text.length - from && old[old.length - 1 - end] === text[text.length - 1 - end]) end++;
    this.view.dispatch({ changes: { from, to: old.length - end, insert: text.slice(from, text.length - end) }, userEvent: 'input.format' });
  }

  /** Puts text in place of the selection. */
  insert(text: string): void {
    this.view.dispatch(this.view.state.replaceSelection(text), { userEvent: 'input.paste', scrollIntoView: true });
  }

  selected(): string {
    const { state } = this.view;
    return state.selection.ranges.map((r) => state.sliceDoc(r.from, r.to)).join('\n');
  }

  selectAll(): void {
    this.view.dispatch({ selection: { anchor: 0, head: this.view.state.doc.length } });
  }

  get cursor(): Position {
    const { head } = this.view.state.selection.main;
    const line = this.view.state.doc.lineAt(head);
    return { line: line.number, col: head - line.from + 1 };
  }

  /** The name at the cursor, as `ta.sma` */
  word(): string | null {
    const { head } = this.view.state.selection.main;
    const line = this.view.state.doc.lineAt(head);
    return wordAt(line.text, head - line.from)?.word ?? null;
  }

  /** The whole name around the cursor, also behind it: `ta.sma` at its `ta` */
  chain(): string | null {
    const { head } = this.view.state.selection.main;
    const line = this.view.state.doc.lineAt(head);
    return chainAt(line.text, head - line.from)?.word ?? null;
  }

  /** Moves the cursor to a place on the screen, unless it is inside the selection. */
  pointTo(x: number, y: number): void {
    const pos = this.view.posAtCoords({ x, y });
    if (pos === null || this.view.state.selection.ranges.some((r) => !r.empty && pos >= r.from && pos <= r.to)) return;
    this.view.dispatch({ selection: { anchor: pos } });
  }

  goTo(line: number, col = 1): void {
    const { doc } = this.view.state;
    const l = doc.line(Math.max(1, Math.min(line, doc.lines)));
    const pos = Math.min(l.from + Math.max(0, col - 1), l.to);
    this.view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
    this.view.focus();
  }

  run(command: TextCommand): boolean {
    this.view.focus();
    return TEXT[command](this.view);
  }

  mark(errors: readonly Diagnostic[], warnings: readonly Diagnostic[]): void {
    const { doc } = this.view.state;
    const at = (line: number, col: number): number => {
      const l = doc.line(Math.max(1, Math.min(line, doc.lines)));
      return Math.min(l.from + Math.max(0, col - 1), l.to);
    };
    const one = (d: Diagnostic, severity: 'error' | 'warning'): Mark => {
      const from = at(d.line, d.col);
      let to = Math.max(from, at(d.endLine || d.line, d.endCol || d.col));
      if (to === from) to = doc.lineAt(from).from + (wordAt(doc.lineAt(from).text, from - doc.lineAt(from).from)?.to ?? from - doc.lineAt(from).from);
      return { from: Math.min(from, to), to: Math.max(from, to), severity, message: said(d.message, d.zh) };
    };
    // Those of an imported library have no place here.
    const marks = [...errors.filter((d) => !d.file && d.line > 0).map((d) => one(d, 'error')), ...warnings.filter((d) => !d.file && d.line > 0).map((d) => one(d, 'warning'))];
    this.view.dispatch(setDiagnostics(this.view.state, marks.sort((a, b) => a.from - b.from)));
  }

  /** What the check found out of the script's own names */
  know(names: readonly OwnName[]): void {
    this.view.dispatch({ effects: tellTypes(names) });
  }

  showCosts(list: readonly LineCost[] | null): void {
    this.view.dispatch({ effects: setCosts.of(list) });
  }

  destroy(): void {
    this.view.destroy();
  }
}

const lock = (on: boolean): Extension => (on ? [EditorState.readOnly.of(true), EditorView.editorAttributes.of({ class: 'is-readonly' })] : []);

const PHRASES = [
  'Find', 'Replace', 'next', 'previous', 'all', 'match case', 'regexp', 'by word', 'replace', 'replace all', 'close', 'Go to line', 'go', 'current match', 'on line', 'replaced match on line $', 'replaced $ matches', 'Folded lines', 'Unfolded lines', 'to', 'folded code', 'unfold', 'Fold line', 'Unfold line', 'Control character', 'Selection deleted', 'No diagnostics', 'Completions', 'Diagnostics',
];
/** The words of CodeMirror's own panels in the user's language */
const phrases = (): Record<string, string> => Object.fromEntries(PHRASES.map((p) => [p, t(`cm.${p}`)]));

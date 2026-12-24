import { autocompletion, snippetCompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { StateEffect, StateField, type EditorState, type Extension } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { EditorView, hoverTooltip, showTooltip, type Tooltip } from '@codemirror/view';
import { t } from '../../core/i18n';
import type { ReferenceItem } from '../../net/types';
import { h } from '../../ui/dom';
import { bodyOf, docOf } from './lang/own';
import { exportsOf, importedAs, type Exported } from './lang/imports';
import { callAt, chainAt, definitionOf, definitions, wordAt, type Defined } from './lang/scan';
import { KEYWORDS, TYPES } from './lang/tokens';
import { libraries } from './libraries';
import { ownTypes, typeOf } from './own-types';
import { about, reference, signature } from './reference';

// --- Completion ----------------------------------------------------------------

const infoOf = (i: ReferenceItem): HTMLElement =>
  h('div', { class: 'pine-info' }, h('code', null, signature(i) + (i.type && i.type !== 'void' ? ` → ${i.type}` : '')), h('p', null, about(i)));

/** Puts brackets after a function and the cursor between them. */
const call = (name: string) => (view: EditorView, _c: Completion, from: number, to: number): void => {
  const after = view.state.sliceDoc(to, to + 1);
  const insert = after === '(' ? name : `${name}()`;
  view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + name.length + 1 }, userEvent: 'input.complete' });
  if (after !== '(') view.dispatch({ effects: showHints.of(true) });
};

const SNIPPETS: Completion[] = [
  snippetCompletion('if ${condition}\n    ${}', { label: 'if', type: 'keyword', detail: '…', boost: 2 }),
  snippetCompletion('for ${i} = ${0} to ${10}\n    ${}', { label: 'for', type: 'keyword', detail: 'to', boost: 2 }),
  snippetCompletion('for ${x} in ${array}\n    ${}', { label: 'for in', type: 'keyword', detail: '…', boost: 1 }),
  snippetCompletion('while ${condition}\n    ${}', { label: 'while', type: 'keyword', detail: '…', boost: 1 }),
  snippetCompletion('switch ${value}\n    ${case} => ${result}\n    => ${other}', { label: 'switch', type: 'keyword', detail: '…', boost: 1 }),
];

const BUILT_IN = (): Completion[] =>
  reference.items().map((i) => ({
    label: i.name,
    type: i.kind === 'function' ? 'function' : i.kind === 'constant' ? 'constant' : 'variable',
    detail: i.kind === 'function' ? `(${(i.params ?? []).join(', ')})` : i.type,
    info: () => infoOf(i),
    apply: i.kind === 'function' ? call(i.name) : undefined,
  }));

let builtIn: { size: number; list: Completion[] } = { size: 0, list: [] };

function complete(ctx: CompletionContext): CompletionResult | null {
  const line = ctx.state.doc.lineAt(ctx.pos);
  const path = /^\s*import\s+([\w/]*)$/.exec(ctx.state.sliceDoc(line.from, ctx.pos));
  if (path) return ownLibraries(ctx.pos - path[1].length);
  const word = ctx.matchBefore(/[A-Za-z_][\w.]*/);
  if (!word && !ctx.explicit) return null;
  if (noCode(ctx.state, ctx.pos)) return null;
  const from = word?.from ?? ctx.pos;
  if (builtIn.size !== reference.items().length) builtIn = { size: reference.items().length, list: BUILT_IN() };
  const source = ctx.state.doc.toString();
  const own = ownNames(ctx.state, definitions(source), line.number);
  const text = word?.text ?? '';
  const dot = text.lastIndexOf('.');
  const known = dot < 0 || builtIn.list.some((c) => c.label.startsWith(text.slice(0, dot + 1)));
  if (!known) {
    const given = dot > 0 ? exportsAs(source, text.slice(0, dot)) : [];
    if (given.length > 0) return { from: from + dot + 1, validFor: /^\w*$/, options: given.map(exportOption) };
    // Behind a value of the script: what its type can do.
    const seen = new Set<string>();
    const methods = reference.items().filter((i) => i.method && !seen.has(i.name.split('.').at(-1) ?? '') && seen.add(i.name.split('.').at(-1) ?? ''));
    return {
      from: from + dot + 1,
      validFor: /^\w*$/,
      options: methods.map((i) => {
        const name = i.name.split('.').at(-1) ?? i.name;
        return { label: name, type: 'method', detail: `(${(i.params ?? []).slice(1).join(', ')})`, info: () => infoOf(i), apply: call(name) };
      }),
    };
  }
  const at = callAt(source.slice(0, from));
  const params = at && !at.named ? (reference.find(at.name)?.params ?? []) : [];
  return {
    from,
    validFor: /^[\w.]*$/,
    options: [
      ...params.map((p): Completion => ({ label: `${p.replace(/…$/, '')} = `, type: 'property', detail: reference.param(p), boost: 5 })),
      ...own,
      ...(dot < 0 ? SNIPPETS : []),
      ...(dot < 0 ? [...KEYWORDS.filter((k) => !SNIPPETS.some((s) => s.label === k)), ...TYPES].map((k): Completion => ({ label: k, type: 'keyword' })) : []),
      ...builtIn.list,
    ],
  };
}

function ownLibraries(from: number): CompletionResult {
  return {
    from,
    validFor: /^[\w/]*$/,
    options: libraries.all().map((l) => ({ label: `me/${l.name}/${l.version}`, type: 'type', detail: exportsOf(l.source).map((e) => e.name).join(', '), apply: `me/${l.name}/${l.version} as ${l.name}` })),
  };
}

const exportsAs = (source: string, alias: string): Exported[] => {
  const l = importedAs(source, alias, libraries.all());
  return l ? exportsOf(l.source) : [];
};

const exportOption = (e: Exported): Completion => ({
  label: e.name,
  type: e.kind === 'function' ? 'function' : e.kind === 'variable' ? 'constant' : 'type',
  detail: e.kind === 'function' ? `(${(e.params ?? []).join(', ')})` : e.type,
  info: () => exportInfo(e, e.name),
  apply: e.kind === 'function' ? call(e.name) : undefined,
});

const exportInfo = (e: Exported, name: string): HTMLElement =>
  h('div', { class: 'pine-info' }, h('code', null, e.kind === 'function' ? `${name}(${(e.params ?? []).join(', ')})` : name), e.text ? h('p', null, e.text) : null);

/** `lib.f` of an imported library */
function imported(source: string, name: string): Exported | undefined {
  const [alias, last] = name.split('.');
  return last ? exportsAs(source, alias).find((e) => e.name === last) : undefined;
}

/** Is this place, or what ends at it, in a text or a comment? */
const noCode = (state: EditorState, pos: number, side: -1 | 1 = -1): boolean => /string|comment|meta/.test(syntaxTree(state).resolveInner(pos, side).name);

function ownNames(state: EditorState, defs: readonly Defined[], line: number): Completion[] {
  const seen = new Map<string, Defined>();
  for (const d of defs) if (d.line !== line) seen.set(d.name, d);
  return Array.from(seen.values()).map((d) => ({
    label: d.name,
    type: d.kind === 'function' ? 'function' : d.kind === 'variable' ? 'variable' : 'type',
    detail: d.kind === 'function' ? `(${(d.params ?? []).join(', ')})` : (d.kind === 'variable' && typeOf(state, d)) || t('pine.line', { line: d.line }),
    info: () => ownInfo(state, d),
    boost: 3,
    apply: d.kind === 'function' ? call(d.name) : undefined,
  }));
}

// --- Parameter hints ---------------------------------------------------------------

/** true shows them for the call around the cursor, false hides them until asked again */
export const showHints = StateEffect.define<boolean>();

interface Hints {
  on: boolean;
  tip: Tooltip | null;
}

const hints = StateField.define<Hints>({
  create: () => ({ on: false, tip: null }),
  update(v, tr) {
    let { on } = v;
    for (const e of tr.effects) if (e.is(showHints)) on = e.value;
    if (tr.docChanged && tr.isUserEvent('input')) {
      tr.changes.iterChanges((_a, _b, _c, _d, text) => {
        if (/[(,]/.test(text.toString())) on = true;
      });
    }
    if (!on) return v.on || v.tip ? { on: false, tip: null } : v;
    if (on === v.on && !tr.docChanged && !tr.selection) return v;
    const pos = tr.state.selection.main.head;
    const at = callAt(tr.state.sliceDoc(0, pos));
    const def = at && signatureOf(at.name, tr.state);
    if (!at || !def) return { on: false, tip: null };
    const index = at.named ? def.params.findIndex((p) => nameOf(p) === at.named) : Math.min(at.arg, def.params.length - 1);
    return { on, tip: { pos: at.open, above: true, create: () => ({ dom: hintDom(at.name, def, index) }) } };
  },
  provide: (f) => showTooltip.from(f, (v) => v.tip),
});

/** `float x = 1` → `x` */
const nameOf = (p: string): string => /([A-Za-z_]\w*)…?\s*(?:=.*)?$/.exec(p)?.[1] ?? p;

interface Called {
  params: string[];
  text: string;
  /** What is known of a parameter */
  help(name: string): string;
}

function signatureOf(name: string, state: EditorState): Called | null {
  const source = state.doc.toString();
  const own = definitions(source).find((d) => d.kind === 'function' && d.name === name);
  if (own) {
    const doc = docOf(source.split('\n'), own.line);
    return { params: typedParams(state, own), text: doc.text, help: (p) => doc.parts.get(p) ?? '' };
  }
  const lib = imported(source, name);
  if (lib?.kind === 'function') return { params: lib.params ?? [], text: lib.text, help: () => '' };
  const item = reference.find(name);
  if (item?.kind !== 'function') return null;
  return { params: reference.get(name) ? (item.params ?? []) : (item.params ?? []).slice(1), text: about(item), help: (p) => reference.param(p) };
}

/** `x, float y = 1` with the types that the last call was found to give: `float x, float y = 1` */
function typedParams(state: EditorState, f: Defined): string[] {
  return (f.params ?? []).map((p) => {
    const name = nameOf(p);
    const type = /^[A-Za-z_]\w*\s*(?:=.*)?$/.test(p) ? typeOf(state, { name, kind: 'variable', line: f.line, col: 0 }) : '';
    return type ? `${type} ${p}` : p;
  });
}

function hintDom(name: string, { params, text, help: helpOf }: Called, at: number): HTMLElement {
  const now = params[at];
  const help = now ? helpOf(nameOf(now)) : '';
  return h(
    'div',
    { class: 'pine-hints' },
    h('code', null, `${name}(`, params.flatMap((p, i) => [i ? ', ' : '', h('span', { class: i === at ? 'now' : undefined }, p)]), ')'),
    now && help ? h('p', null, h('b', null, nameOf(now)), ` – ${help}`) : null,
    !help && text ? h('p', null, text) : null,
  );
}

// --- Help under the pointer ---------------------------------------------------------

/** What is known of a name of the script itself: its type, what the comment above says, and where it stands. */
function ownInfo(state: EditorState, d: Defined): HTMLElement {
  const lines = state.doc.toString().split('\n');
  const type = typeOf(state, d);
  const doc = docOf(lines, d.line);
  // A parameter or a field is told of by the comment over the whole.
  const text = doc.parts.get(d.name) ?? doc.text;
  const code =
    d.kind === 'function' ? `${d.name}(${typedParams(state, d).join(', ')})${type ? ` → ${type}` : ''}` : d.kind === 'type' ? bodyOf(lines, d.line) : type ? `${type} ${d.name}` : d.name;
  return h(
    'div',
    { class: 'pine-info' },
    h('code', null, code),
    text ? h('p', null, text) : null,
    d.kind === 'function' && doc.returns ? h('p', null, `→ ${doc.returns}`) : null,
    h('p', null, t(`pine.own.${d.kind}`, { line: d.line })),
  );
}

const hover = hoverTooltip((view, pos) => {
  const line = view.state.doc.lineAt(pos);
  if (noCode(view.state, pos, 1)) return null;
  const source = view.state.doc.toString();
  let w = wordAt(line.text, pos - line.from);
  if (!w) return null;
  const own = definitionOf(source, w.word, line.number);
  const chain = chainAt(line.text, pos - line.from);
  // At the `ta` of `ta.sma` the whole name is meant.
  if (!own && chain && reference.get(chain.word)) w = chain;
  const lib = own ? undefined : imported(source, w.word);
  const item = own || lib ? undefined : reference.find(w.word);
  if (!own && !lib && !item) return null;
  return {
    pos: line.from + w.from,
    end: line.from + w.to,
    above: true,
    create: () => ({
      dom: own ? ownInfo(view.state, own) : lib ? exportInfo(lib, w.word) : item ? infoOf(item) : h('div'),
    }),
  };
});

export const assist = (): Extension => [autocompletion({ override: [complete], icons: true, maxRenderedOptions: 80 }), ownTypes, hints, hover];

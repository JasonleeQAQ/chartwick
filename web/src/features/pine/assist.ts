import { autocompletion, snippetCompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { StateEffect, StateField, type Extension } from '@codemirror/state';
import { EditorView, hoverTooltip, showTooltip, type Tooltip } from '@codemirror/view';
import { t } from '../../core/i18n';
import type { ReferenceItem } from '../../net/types';
import { h } from '../../ui/dom';
import { callAt, definitions, wordAt, type Defined } from './lang/scan';
import { KEYWORDS, TYPES } from './lang/tokens';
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
  const word = ctx.matchBefore(/[A-Za-z_][\w.]*/);
  if (!word && !ctx.explicit) return null;
  const before = line.text.slice(0, ctx.pos - line.from);
  if (/^\s*\/\//.test(line.text) || inString(before)) return null;
  const from = word?.from ?? ctx.pos;
  if (builtIn.size !== reference.items().length) builtIn = { size: reference.items().length, list: BUILT_IN() };
  const source = ctx.state.doc.toString();
  const own = ownNames(definitions(source), line.number);
  const text = word?.text ?? '';
  const dot = text.lastIndexOf('.');
  const known = dot < 0 || builtIn.list.some((c) => c.label.startsWith(text.slice(0, dot + 1)));
  if (!known) {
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

const inString = (before: string): boolean => {
  let quote = '';
  for (let i = 0; i < before.length; i++) {
    const c = before[i];
    if (quote && c === '\\') i++;
    else if (quote ? c === quote : c === '"' || c === "'") quote = quote ? '' : c;
  }
  return quote !== '';
};

function ownNames(defs: readonly Defined[], line: number): Completion[] {
  const seen = new Map<string, Defined>();
  for (const d of defs) if (d.line !== line) seen.set(d.name, d);
  return Array.from(seen.values()).map((d) => ({
    label: d.name,
    type: d.kind === 'function' ? 'function' : d.kind === 'variable' ? 'variable' : 'type',
    detail: d.kind === 'function' ? `(${(d.params ?? []).join(', ')})` : t('pine.line', { line: d.line }),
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
    const def = at && signatureOf(at.name, tr.state.doc.toString());
    if (!at || !def) return { on: false, tip: null };
    const index = at.named ? def.params.findIndex((p) => nameOf(p) === at.named) : Math.min(at.arg, def.params.length - 1);
    return { on, tip: { pos: at.open, above: true, create: () => ({ dom: hintDom(at.name, def.params, index, def.text) }) } };
  },
  provide: (f) => showTooltip.from(f, (v) => v.tip),
});

/** `float x = 1` → `x` */
const nameOf = (p: string): string => /([A-Za-z_]\w*)…?\s*(?:=.*)?$/.exec(p)?.[1] ?? p;

function signatureOf(name: string, source: string): { params: string[]; text: string } | null {
  const item = reference.find(name);
  if (item?.kind === 'function') return { params: reference.get(name) ? (item.params ?? []) : (item.params ?? []).slice(1), text: about(item) };
  const own = definitions(source).find((d) => d.kind === 'function' && d.name === name);
  return own ? { params: own.params ?? [], text: '' } : null;
}

function hintDom(name: string, params: readonly string[], at: number, text: string): HTMLElement {
  const now = params[at];
  const help = now ? reference.param(nameOf(now)) : '';
  return h(
    'div',
    { class: 'pine-hints' },
    h('code', null, `${name}(`, params.flatMap((p, i) => [i ? ', ' : '', h('span', { class: i === at ? 'now' : undefined }, p)]), ')'),
    now && help ? h('p', null, h('b', null, nameOf(now)), ` – ${help}`) : null,
    !help && text ? h('p', null, text) : null,
  );
}

// --- Help under the pointer ---------------------------------------------------------

const hover = hoverTooltip((view, pos) => {
  const line = view.state.doc.lineAt(pos);
  if (/^\s*\/\//.test(line.text) || inString(line.text.slice(0, pos - line.from))) return null;
  const w = wordAt(line.text, pos - line.from);
  if (!w) return null;
  const own = definitions(view.state.doc.toString()).find((d) => d.name === w.word);
  const item = own ? undefined : reference.find(w.word);
  if (!own && !item) return null;
  return {
    pos: line.from + w.from,
    end: line.from + w.to,
    above: true,
    create: () => ({
      dom: item
        ? infoOf(item)
        : h('div', { class: 'pine-info' }, h('code', null, own?.kind === 'function' ? `${w.word}(${(own.params ?? []).join(', ')})` : w.word), h('p', null, t(`pine.own.${own?.kind ?? 'variable'}`, { line: own?.line ?? 0 }))),
    }),
  };
});

export const assist = (): Extension => [autocompletion({ override: [complete], icons: true, maxRenderedOptions: 80 }), hints, hover];

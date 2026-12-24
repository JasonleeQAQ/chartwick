import { startOf, tokensOf, type Token } from './tokens';

/** A name the script defines. */
export interface Defined {
  name: string;
  kind: 'function' | 'variable' | 'type' | 'import';
  /** From 1 */
  line: number;
  /** Offset in the line */
  col: number;
  params?: string[];
  /** As written before the name */
  type?: string;
}

const TYPED = String.raw`(?:(?:var|varip|const|simple|series)\s+)*(?:[A-Za-z_][\w.]*(?:<[^=]*>)?(?:\[\])?\s+)?`;
const FN = /^(\s*(?:export\s+)?(?:method\s+)?)([A-Za-z_]\w*)\s*\((.*)\)\s*=>/;
const VAR = new RegExp(String.raw`^(\s*(?:export\s+)?${TYPED})([A-Za-z_]\w*)\s*=(?![=>])`);
const TYPE = /^(\s*(?:export\s+)?(?:type|enum)\s+)([A-Za-z_]\w*)/;
const TUPLE = /^(\s*\[)([^\]]*)\]\s*=/;
const LOOP = /^(\s*for\s+\[?)([A-Za-z_]\w*)(?:\s*,\s*([A-Za-z_]\w*))?/;
const IMPORT = /^(\s*import\s+\w+\/(\w+)\/\d+)(\s+as\s+([A-Za-z_]\w*))?/;

/** `var array<float>` → `array<float>`; what is only a word of how it is kept says nothing. */
const writtenType = (before: string): string | undefined => before.replace(/\b(?:export|var|varip|const|input|simple|series)\b/g, '').trim() || undefined;

/** Is the start of each line inside a text over several lines? Asked only of scripts that have one. */
function inLongText(lines: readonly string[]): boolean[] {
  const st = startOf();
  return lines.map((l) => {
    const inside = st.long !== '';
    tokensOf(l, st);
    return inside;
  });
}

/** Everything a script gives a name, in order of appearance. */
export function definitions(source: string): Defined[] {
  const out: Defined[] = [];
  const lines = source.split('\n');
  const inside = /"""|'''/.test(source) ? inLongText(lines) : null;
  lines.forEach((text, i) => {
    const line = i + 1;
    if (/^\s*(\/\/|$)/.test(text) || inside?.[i]) return;
    const put = (name: string, kind: Defined['kind'], col: number, params?: string[], type?: string): void => void out.push({ name, kind, line, col, params, type });
    let m = FN.exec(text);
    if (m) {
      const params = m[3] ? m[3].split(/,(?![^<]*>)/).map((p) => p.trim()) : [];
      put(m[2], 'function', m[1].length, params);
      let at = text.indexOf('(') + 1;
      for (const p of params) {
        const m = /^(.*?)([A-Za-z_]\w*)\s*(?:=.*)?$/.exec(p);
        if (m) put(m[2], 'variable', text.indexOf(m[2], at + m[1].length), undefined, writtenType(m[1]));
        at = text.indexOf(p, at) + p.length;
      }
      return;
    }
    if ((m = IMPORT.exec(text))) return put(m[4] ?? m[2], 'import', m[4] ? text.lastIndexOf(m[4]) : text.indexOf(m[2]));
    if ((m = TYPE.exec(text))) return put(m[2], 'type', m[1].length);
    if ((m = LOOP.exec(text))) {
      put(m[2], 'variable', m[1].length);
      if (m[3]) put(m[3], 'variable', text.indexOf(m[3], m[1].length + m[2].length));
      return;
    }
    if ((m = TUPLE.exec(text))) {
      let at = m[1].length;
      for (const p of m[2].split(',')) {
        const name = p.trim();
        if (name) put(name, 'variable', text.indexOf(name, at));
        at += p.length + 1;
      }
      return;
    }
    if ((m = VAR.exec(text)) && !/^(if|for|while|switch|else)$/.test(m[2])) put(m[2], 'variable', m[1].length, undefined, writtenType(m[1]));
  });
  return out;
}

/** The nearest definition above a line, else the first one below. */
export function definitionOf(source: string, name: string, line: number): Defined | undefined {
  const all = definitions(source).filter((d) => d.name === name);
  return all.filter((d) => d.line <= line).at(-1) ?? all[0];
}

export interface CallAt {
  name: string;
  /** Which argument the position is in, from 0 */
  arg: number;
  /** Its name, when it is written as `name = …` */
  named?: string;
  /** Offset of the opening bracket in the text */
  open: number;
}

const HISTORY = 40;

/** The call whose brackets surround the end of `before` (the text up to the cursor). */
export function callAt(before: string): CallAt | null {
  const lines = before.split('\n');
  const stack: Array<CallAt & { from: number }> = [];
  let offset = lines.slice(0, Math.max(0, lines.length - HISTORY)).reduce((n, l) => n + l.length + 1, 0);
  let inText = false;
  const state = startOf();
  lines.slice(-HISTORY).forEach((line, i, all) => {
    // A new statement at the left edge ends what was left open above it.
    if (/^[A-Za-z_]/.test(line) && !/^\s*(and|or)\b/.test(line)) stack.length = 0;
    const tokens = tokensOf(line, state);
    tokens.forEach((t, k) => {
      if (t.text === '(' || t.text === '[') stack.push({ name: t.text === '(' ? nameBefore(tokens, k) : '', arg: 0, open: offset + t.from, from: offset + t.from + 1 });
      else if (t.text === ')' || t.text === ']') stack.pop();
      else if (t.text === ',' && stack.length > 0) {
        const top = stack[stack.length - 1];
        top.arg++;
        top.from = offset + t.from + 1;
      }
    });
    const last = tokens.at(-1);
    if (i === all.length - 1) inText = last?.style === 'comment' || last?.style === 'meta' || state.long !== '';
    offset += line.length + 1;
  });
  if (inText) return null;
  const top = stack.at(-1);
  if (!top?.name) return null;
  const named = /^\s*([A-Za-z_]\w*)\s*=(?!=)/.exec(before.slice(top.from))?.[1];
  return { name: top.name, arg: top.arg, named, open: top.open };
}

/** `ta.sma` before its bracket, without type arguments */
function nameBefore(tokens: readonly Token[], k: number): string {
  let i = k - 1;
  while (i >= 0 && tokens[i].style === null) i--;
  if (tokens[i]?.text === '>') {
    while (i >= 0 && tokens[i].text !== '<') i--;
    i--;
  }
  let name = '';
  for (; i >= 0; i--) {
    const { text } = tokens[i];
    if (!/^[A-Za-z_]\w*$|^\.$/.test(text) || tokens[i].style === 'keyword') break;
    if (name && text !== '.' && !name.startsWith('.')) break;
    name = text + name;
  }
  return name;
}

/** The word with its dots around a place in a line, as `ta.sma`; up to the part pointed at. */
export function wordAt(line: string, col: number): { word: string; from: number; to: number } | null {
  let [from, to] = [col, col];
  while (from > 0 && /[\w.]/.test(line[from - 1])) from--;
  while (to < line.length && /\w/.test(line[to])) to++;
  while (from < to && !/[A-Za-z_]/.test(line[from])) from++;
  return to > from ? { word: line.slice(from, to), from, to } : null;
}

/** The same with what comes behind: `ta.sma` also at its `ta`. */
export function chainAt(line: string, col: number): { word: string; from: number; to: number } | null {
  const w = wordAt(line, col);
  if (!w) return null;
  const to = w.to + (/^(?:\.[A-Za-z_]\w*)*/.exec(line.slice(w.to))?.[0].length ?? 0);
  return { word: line.slice(w.from, to), from: w.from, to };
}

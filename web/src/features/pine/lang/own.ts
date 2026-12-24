/** What the comments above a definition say of it, by `//@function`, `//@param` and the like. */
export interface OwnDoc {
  text: string;
  /** Of the parameters of a function or the fields of a type */
  parts: Map<string, string>;
  returns: string;
}

const TAG = /^\s*\/\/\s*@(\w+)\s*(.*)$/;
const ABOUT = new Set(['function', 'variable', 'type', 'enum', 'description']);

/** The comment that ends in the line above `line`, from 1. */
export function docOf(lines: readonly string[], line: number): OwnDoc {
  let first = line - 1;
  while (first > 0 && /^\s*\/\//.test(lines[first - 1])) first--;
  const doc: OwnDoc = { text: '', parts: new Map(), returns: '' };
  let add: ((s: string) => void) | null = null;
  const join = (a: string, b: string): string => (a && b ? `${a} ${b}` : a || b);
  for (const text of lines.slice(first, line - 1)) {
    const m = TAG.exec(text);
    if (!m) {
      add?.(text.replace(/^\s*\/\/\s?/, '').trim());
      continue;
    }
    const [, tag, rest] = m;
    const part = /^([A-Za-z_]\w*)\s*(.*)$/.exec(rest);
    if (ABOUT.has(tag)) add = (s) => (doc.text = join(doc.text, s));
    else if (tag === 'returns') add = (s) => (doc.returns = join(doc.returns, s));
    else if ((tag === 'param' || tag === 'field') && part) {
      add = (s) => void doc.parts.set(part[1], join(doc.parts.get(part[1]) ?? '', s));
      add(part[2]);
      continue;
    } else {
      add = null;
      continue;
    }
    add(rest.trim());
  }
  return doc;
}

/** A type or an enum as it is written, with what stands in it. */
export function bodyOf(lines: readonly string[], line: number, most = 16): string {
  const head = lines[line - 1] ?? '';
  const out = [head.trim()];
  for (let i = line; i < lines.length; i++) {
    const text = lines[i];
    if (!text.trim() || /^\s*\/\//.test(text)) continue;
    if (!/^\s/.test(text)) break;
    if (out.length > most) return `${out.join('\n')}\n    …`;
    out.push(`    ${text.trim()}`);
  }
  return out.join('\n');
}

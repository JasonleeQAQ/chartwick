import { startOf, tokensOf, type Token } from './tokens';

const BEFORE_UNARY = new Set(['(', '[', ',', '=>', '?', ':', '=', ':=', '==', '!=', '<', '>', '<=', '>=', '+', '-', '*', '/', '%', '+=', '-=', '*=', '/=', '%=']);

/**
 * Tidies source without changing what it means: tabs become four spaces, spaces at
 * the ends of lines go, operators and commas get their spaces. The way lines are
 * broken and lined up stays; a line that would come out with other tokens is left as it is.
 */
export function formatPine(source: string): string {
  const out: string[] = [];
  const state = startOf();
  let empty = 0;
  for (const line of source.replace(/\r\n?/g, '\n').split('\n')) {
    const inside = state.long;
    tokensOf(line, state);
    // What stands in a text over several lines is the script's, to the last space.
    const text = inside || state.long ? line : formatLine(line);
    empty = text || inside ? 0 : empty + 1;
    if (empty <= 2) out.push(text);
  }
  // One empty line at the end, never more than two in a row.
  const text = out.join('\n');
  return state.long ? text : text.trimEnd() && `${text.trimEnd()}\n`;
}

function formatLine(line: string): string {
  const indent = /^[ \t]*/.exec(line)?.[0].replace(/\t/g, '    ') ?? '';
  const body = line.trim();
  if (!body) return '';
  if (body.startsWith('//')) return indent + body;
  const tokens = tokensOf(body);
  if (tokens.some((t) => t.style?.includes('invalid'))) return indent + body;
  const out = spaced(tokens);
  return indent + (sameCode(body, out) ? out : body);
}

const sameCode = (a: string, b: string): boolean => {
  const code = (s: string): string => tokensOf(s).filter((t) => t.style !== null).map((t) => t.text).join('\u0000');
  return code(a) === code(b);
};

/** Type lists such as `array<float>`: their brackets are no comparisons. */
function generics(tokens: readonly Token[]): Set<number> {
  const inside = new Set<number>();
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].text !== '<' || i === 0 || tokens[i - 1].style === null || !/^\w+$/.test(tokens[i - 1].text)) continue;
    let depth = 0;
    for (let k = i; k < tokens.length; k++) {
      const { text, style } = tokens[k];
      if (text === '<') depth++;
      else if (text === '>') depth--;
      else if (style !== null && !/^[\w.,[\]]+$/.test(text)) break;
      if (depth > 0) continue;
      const next = tokens[k + 1];
      if (next && (next.text === '(' || next.style === null || next.text === ',' || next.text === ')')) for (let n = i; n <= k; n++) inside.add(n);
      break;
    }
  }
  return inside;
}

function spaced(tokens: readonly Token[]): string {
  const inType = generics(tokens);
  let out = '';
  let last: Token | null = null;
  /** Spaces that stood before the present token */
  let gap = 0;
  tokens.forEach((t, i) => {
    if (t.style === null) {
      gap = t.text.replace(/\t/g, '    ').length;
      return;
    }
    let space = gap > 0 ? 1 : 0;
    if (last) {
      const unary = (last.text === '-' || last.text === '+') && isUnary(tokens, tokens.indexOf(last));
      if (inType.has(i) || inType.has(tokens.indexOf(last))) space = last.text === ',' ? 1 : gap > 0 ? 1 : 0;
      else if (t.style === 'comment') space = Math.max(gap, 1);
      else if (t.text === ',' || t.text === ')' || t.text === ']' || last.text === '(' || last.text === '[') space = 0;
      else if (last.text === ',') space = Math.max(gap, 1);
      else if (unary) space = 0;
      else if (t.style === 'operator') space = Math.max(gap, 1);
      // Values that are lined up below each other stay so.
      else if (last.style === 'operator') space = Math.max(gap, 1);
      else if (t.text === '.' || last.text === '.') space = 0;
      else if (t.text === '(' && last.style?.includes('function')) space = 0;
    }
    out += ' '.repeat(space) + t.text;
    last = t;
    gap = 0;
  });
  return out;
}

function isUnary(tokens: readonly Token[], at: number): boolean {
  for (let i = at - 1; i >= 0; i--) {
    const t = tokens[i];
    if (t.style === null) continue;
    return BEFORE_UNARY.has(t.text) || t.style === 'keyword';
  }
  return true;
}

import { opensBlock, startOf, tokensOf, type PineState } from './tokens';

export const STEP = 4;
/** How many lines above are looked at for what they leave open */
export const LOOK = 100;

export const indentOf = (text: string): number => /^\s*/.exec(text.replace(/\t/g, '    '))?.[0].length ?? 0;

interface Open {
  state: PineState;
  /** The lines whose brackets are still open, the outermost first */
  brackets: number[];
}

/** Goes through the lines, and `each` hears before every one what was open. */
function follow(lines: readonly string[], each?: (i: number, before: Open) => void): Open {
  const open: Open = { state: startOf(), brackets: [] };
  lines.forEach((line, i) => {
    // As for the call around the cursor: a statement at the left edge ends what was left open above.
    if (!open.state.long && /^[A-Za-z_]/.test(line) && !/^(and|or)\b/.test(line)) open.brackets = [];
    each?.(i, { state: { ...open.state }, brackets: open.brackets.slice() });
    for (const { text, style } of tokensOf(line, open.state)) {
      if (style !== 'bracket') continue;
      if ('([{'.includes(text)) open.brackets.push(i);
      else open.brackets.pop();
    }
  });
  return open;
}

/** How far in the line after these stands. */
export function indentAfter(lines: readonly string[]): number {
  if (lines.length === 0) return 0;
  const last = lines[lines.length - 1];
  const at = lines.length - 1;
  let before: Open | undefined;
  const after = follow(lines, (i, open) => i === at && (before = open));
  // Every space of a text over several lines is part of it.
  if (after.state.long) return before?.state.long ? indentOf(last) : 0;
  const inner = after.brackets.at(-1);
  if (inner !== undefined) return indentOf(last) + (inner === at ? STEP : 0);
  // Behind the last bracket the statement ends, and the next one stands where it began.
  const first = before?.brackets[0] ?? at;
  return indentOf(lines[first]) + (opensBlock(lines.slice(first).join(' ')) ? STEP : 0);
}

const ASSIGN = new Set(['=', ':=', '+=', '-=', '*=', '/=', '%=']);
const BLOCK = new Set(['if', 'for', 'while', 'switch', 'else', 'type', 'enum', 'import']);

/** What to put where, so that the expression of a line can go on in the next: all are offsets in that line. */
export interface Wrap {
  open: number;
  close: number;
  /** The spaces that the break takes the place of */
  from: number;
  to: number;
  indent: number;
}

/**
 * A break at `col` of `x = a + b` puts the whole expression into brackets, in which lines may be broken anywhere.
 * null where that is not needed or not meant.
 */
export function wrapAt(before: readonly string[], line: string, col: number, next?: string): Wrap | null {
  const { state, brackets } = follow(before);
  if (state.long || (brackets.length > 0 && !/^[A-Za-z_]/.test(line))) return null;
  // Already goes on in the next line.
  if (next?.trim() && !/^\s*\/\//.test(next) && indentOf(next) > indentOf(line)) return null;
  const code = tokensOf(line, state).filter((t) => t.style !== null && t.style !== 'comment' && t.style !== 'meta');
  if (state.long) return null;
  let depth = 0;
  let assign = -1;
  for (const [i, t] of code.entries()) {
    const end = t.from + t.text.length;
    if (t.style?.includes('invalid') || (t.from < col && col < end)) return null;
    if (t.style === 'bracket') depth += '([{'.includes(t.text) ? 1 : -1;
    // In brackets already: there a line may be broken as it is.
    if (depth < 0 || (depth > 0 && end <= col && (code[i + 1]?.from ?? Infinity) >= col)) return null;
    if (depth > 0) continue;
    if (t.text === '=>' || (t.style === 'keyword' && BLOCK.has(t.text)) || (t.text === ',' && assign >= 0)) return null;
    if (assign < 0 && ASSIGN.has(t.text)) assign = i;
  }
  if (depth !== 0 || assign < 0 || assign === code.length - 1) return null;
  const last = code[code.length - 1];
  const [start, end] = [code[assign + 1].from, last.from + last.text.length];
  if (col < code[assign].from + code[assign].text.length || col >= end) return null;
  let from = Math.max(start, col);
  let to = from;
  while (from > start && /\s/.test(line[from - 1])) from--;
  while (/\s/.test(line[to])) to++;
  return { open: start, close: end, from, to, indent: indentOf(line) + STEP };
}

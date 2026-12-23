import { tokensOf, type Token } from './tokens';

/** Something to look at after a conversion: a line of the new text, and an i18n key. */
export interface ConvertNote {
  line: number;
  key: string;
}

export interface Converted {
  text: string;
  from: number;
  /** Names that were replaced */
  changed: number;
  notes: ConvertNote[];
}

const words = (s: string): string[] => s.trim().split(/\s+/);
const inTo = (ns: string, names: string): Array<[string, string]> => words(names).map((n) => [n, `${ns}.${n}`]);

/** Functions of version 4 and earlier, and where they are now. */
const V4_CALLS = new Map<string, string>([
  ...inTo('ta', 'accdist alma atr barssince bb bbw cci change cmo cog correlation cross crossover crossunder cum dev dmi ema falling highest highestbars hma kc kcw linreg lowest lowestbars macd mfi mom percentile_linear_interpolation percentile_nearest_rank percentrank pivothigh pivotlow range rising rma roc rsi sar sma stdev stoch supertrend swma tr tsi valuewhen variance vwap vwma wma wpr'),
  ...inTo('math', 'abs acos asin atan avg ceil cos exp floor log log10 max min pow random round sign sin sqrt sum tan todegrees toradians'),
  ...inTo('request', 'financial quandl security splits dividends earnings'),
  ...inTo('ticker', 'heikinashi kagi linebreak pointfigure renko'),
  ['study', 'indicator'],
  ['tostring', 'str.tostring'],
  ['tonumber', 'str.tonumber'],
  ['tickerid', 'ticker.new'],
]);
const V4_NAMES = new Map<string, string>([
  ...inTo('color', 'aqua black blue fuchsia gray green lime maroon navy olive orange purple red silver teal white yellow'),
  ['ticker', 'syminfo.ticker'],
  ['tickerid', 'syminfo.tickerid'],
  ['period', 'timeframe.period'],
  ['interval', 'timeframe.multiplier'],
  ['isintraday', 'timeframe.isintraday'],
  ['isdaily', 'timeframe.isdaily'],
  ['isweekly', 'timeframe.isweekly'],
  ['ismonthly', 'timeframe.ismonthly'],
  ['isdwm', 'timeframe.isdwm'],
  ['n', 'bar_index'],
  ['tr', 'ta.tr'],
  ['obv', 'ta.obv'],
  ['vwap', 'ta.vwap'],
  ['accdist', 'ta.accdist'],
]);
const V4_INPUT = new Map([
  ['integer', 'int'],
  ['float', 'float'],
  ['bool', 'bool'],
  ['string', 'string'],
  ['source', 'source'],
  ['symbol', 'symbol'],
  ['resolution', 'timeframe'],
  ['session', 'session'],
  ['color', 'color'],
  ['time', 'time'],
  ['price', 'price'],
]);

export function versionOf(source: string): number {
  const m = /^\s*\/\/\s*@version\s*=\s*(\d+)/m.exec(source);
  return m ? Number(m[1]) : 1;
}

/**
 * Brings source of version 1 to 5 to version 6 by the renames that are certain.
 * What needs a person (a `when` argument, a bool that is na, …) is left and noted.
 */
export function convertPine(source: string): Converted {
  const from = versionOf(source);
  if (from >= 6) return { text: source, from, changed: 0, notes: [] };
  const own = ownNames(source);
  const notes: ConvertNote[] = [];
  let changed = 0;
  const lines = source.split('\n').map((line, i) => {
    if (/^\s*\/\//.test(line)) return line;
    const note = (key: string): void => void notes.push({ line: i + 1, key });
    let next = line;
    if (from < 5) next = inputs(next);
    const tokens = tokensOf(next);
    const out = tokens.map((t, k) => {
      const to = from < 5 ? renamed(tokens, k, own) : undefined;
      return to ?? t.text;
    });
    next = out.join('');
    if (from < 5) next = iffs(next, note);
    next = parameters(next, from);
    look(next, note);
    if (next !== line) changed++;
    return next;
  });
  let text = lines.join('\n');
  if (/^\s*\/\/\s*@version\s*=\s*\d+/m.test(text)) text = text.replace(/^(\s*\/\/\s*@version\s*=\s*)\d+/m, '$16');
  else {
    text = `//@version=6\n${text}`;
    for (const n of notes) n.line++;
  }
  return { text, from, changed, notes };
}

/** Names the script gives itself: these are no built-ins. */
function ownNames(source: string): Set<string> {
  const out = new Set<string>();
  for (const line of source.split('\n')) {
    const def = /^\s*(?:(?:var|varip|float|int|bool|color|string|line|label)\s+)*([A-Za-z_]\w*)\s*(?:=(?!=)|:=|\([^)]*\)\s*=>)/.exec(line);
    if (def) out.add(def[1]);
    const fn = /^\s*\w+\s*\(([^)]*)\)\s*=>/.exec(line);
    for (const p of fn?.[1].split(',') ?? []) out.add(p.trim());
    const tuple = /^\s*\[([^\]]*)\]\s*=/.exec(line);
    for (const p of tuple?.[1].split(',') ?? []) out.add(p.trim());
  }
  return out;
}

const nextCode = (tokens: readonly Token[], k: number, dir: 1 | -1): Token | undefined => {
  for (let i = k + dir; i >= 0 && i < tokens.length; i += dir) if (tokens[i].style !== null) return tokens[i];
  return undefined;
};

function renamed(tokens: readonly Token[], k: number, own: ReadonlySet<string>): string | undefined {
  const t = tokens[k];
  if (!/^[A-Za-z_]\w*$/.test(t.text) || own.has(t.text) || nextCode(tokens, k, -1)?.text === '.') return undefined;
  const next = nextCode(tokens, k, 1)?.text;
  if (next === '(') return V4_CALLS.get(t.text);
  // `title = …` inside a call names a parameter.
  if (next === '.' || next === '=') return undefined;
  return V4_NAMES.get(t.text);
}

/** `input(14, type = input.integer)` → `input.int(14)` */
function inputs(line: string): string {
  return line.replace(/\binput\s*\(((?:[^()"']|"[^"]*"|'[^']*'|\([^()]*\))*)\)/g, (all, args: string) => {
    const m = /,?\s*\btype\s*=\s*input\.(\w+)/.exec(args);
    const kind = m && V4_INPUT.get(m[1]);
    if (!m || !kind) return all;
    const rest = (args.slice(0, m.index) + args.slice(m.index + m[0].length)).replace(/^\s*,\s*/, '');
    return `input.${kind}(${rest})`;
  });
}

/** Splits arguments at the commas of the outermost level. */
export function splitArgs(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = '';
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === ',' && depth === 0) {
      out.push(text.slice(from, i));
      from = i + 1;
    }
  }
  out.push(text.slice(from));
  return out;
}

/** Where the bracket that opens at `open` closes, -1 when not on this line. */
function closing(text: string, open: number): number {
  let depth = 0;
  let quote = '';
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
  }
  return -1;
}

/** `iff(c, a, b)` → `(c ? a : b)` */
function iffs(line: string, note: (key: string) => void): string {
  let text = line;
  for (let n = 0; n < 20; n++) {
    const at = text.search(/\biff\s*\(/);
    if (at < 0) return text;
    const open = text.indexOf('(', at);
    const end = closing(text, open);
    const args = end < 0 ? [] : splitArgs(text.slice(open + 1, end)).map((a) => a.trim());
    if (args.length !== 3) {
      note('pine.note.iff');
      return text;
    }
    text = `${text.slice(0, at)}(${args[0]} ? ${args[1]} : ${args[2]})${text.slice(end + 1)}`;
  }
  return text;
}

const TRANSP_CALLS = /\b(plot|plotshape|plotchar|plotarrow|fill|bgcolor|hline)\s*\(/;

/** Parameters that have another name or went away. */
function parameters(line: string, from: number): string {
  let text = line;
  if (from < 5) {
    text = text.replace(/\bresolution(\s*=(?!=))/g, 'timeframe$1').replace(/\bresolution_gaps(\s*=(?!=))/g, 'timeframe_gaps$1');
  }
  const m = TRANSP_CALLS.exec(text);
  if (!m) return text;
  const open = m.index + m[0].length - 1;
  const end = closing(text, open);
  if (end < 0) return text;
  const args = splitArgs(text.slice(open + 1, end));
  const at = args.findIndex((a) => /^\s*transp\s*=(?!=)/.test(a));
  if (at < 0) return text;
  const transp = args[at].split('=').slice(1).join('=').trim();
  // The colour is named, or the first argument of bgcolor() and the third of the others.
  const named = args.findIndex((a) => /^\s*color\s*=(?!=)/.test(a));
  const place = named >= 0 ? named : m[1] === 'bgcolor' ? 0 : 2;
  const color = args[place];
  if (color === undefined || place === at || (named < 0 && /^\s*\w+\s*=(?!=)/.test(color))) return text;
  const eq = named >= 0 ? color.indexOf('=') + 1 : 0;
  args[place] = `${color.slice(0, eq)}${/^\s*/.exec(color.slice(eq))?.[0] ?? ''}color.new(${color.slice(eq).trim()}, ${transp})`;
  args.splice(at, 1);
  return `${text.slice(0, open + 1)}${args.join(',')}${text.slice(end)}`;
}

/** What only the author can decide. */
function look(line: string, note: (key: string) => void): void {
  const code = tokensOf(line).filter((t) => t.style !== 'comment' && !t.style?.startsWith('string')).map((t) => t.text).join('');
  if (/\bstrategy\.\w+\s*\(.*\bwhen\s*=(?!=)/.test(code)) note('pine.note.when');
  if (/\btransp\s*=(?!=)/.test(code)) note('pine.note.transp');
  if (/\bbool\s+\w+\s*=\s*na\b/.test(code)) note('pine.note.boolNa');
  if (/\btimeframe\.period\s*(==|!=)\s*$|\btimeframe\.period\s*(==|!=)/.test(code)) note('pine.note.period');
}

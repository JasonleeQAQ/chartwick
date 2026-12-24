import { StringStream, type StreamParser } from '@codemirror/language';

export const KEYWORDS = [
  'and', 'as', 'break', 'by', 'catch', 'continue', 'else', 'enum', 'export', 'for', 'if', 'import', 'in', 'method', 'not', 'or', 'switch', 'to', 'type', 'var', 'varip', 'while',
] as const;
const KEYWORD = new Set<string>(KEYWORDS);
export const TYPES = ['array', 'bool', 'box', 'color', 'const', 'float', 'input', 'int', 'label', 'line', 'linefill', 'map', 'matrix', 'polyline', 'series', 'simple', 'string', 'table'] as const;
const TYPE = new Set<string>(TYPES);
const LITERAL = new Set(['true', 'false', 'na']);

export interface PineState {
  /** Last thing on the line that counts: decides whether a word is a member */
  dot: boolean;
  /** The three quotes of a text that goes on in the next line, else empty */
  long: string;
}

export const startOf = (): PineState => ({ dot: false, long: '' });

const NUMBER = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;
const OPERATOR = /^(?::=|=>|==|!=|<=|>=|[+\-*/%]=|[+\-*/%<>=?:])/;

/** Reads a text in three quotes up to its end, or to that of the line. */
function longText(s: StringStream, st: PineState): string {
  while (!s.eol()) {
    if (s.match(st.long)) {
      // Of more than three quotes the last three end it.
      while (s.eat(st.long[0]));
      st.long = '';
      break;
    }
    if (s.next() === '\\') s.next();
  }
  return 'string';
}

/** Colours for Pine source. Read line by line: only a text in three quotes goes over lines. */
export const pineParser: StreamParser<PineState> = {
  name: 'pine',
  startState: startOf,
  token(s, st) {
    if (s.sol()) st.dot = false;
    if (st.long) return longText(s, st);
    if (s.eatSpace()) return null;
    if (s.match('//@')) {
      s.skipToEnd();
      return 'meta';
    }
    if (s.match('//')) {
      s.skipToEnd();
      return 'comment';
    }
    const ch = s.peek();
    if (ch === '"' || ch === "'") {
      if (s.match(ch.repeat(3))) {
        st.long = ch.repeat(3);
        return longText(s, st);
      }
      s.next();
      let c: string | void;
      while ((c = s.next())) {
        if (c === '\\') s.next();
        else if (c === ch) return 'string';
      }
      return 'string invalid';
    }
    const { dot } = st;
    st.dot = false;
    if (s.match(/^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?\b/)) return 'color';
    if (s.match(NUMBER)) return 'number';
    const word = s.match(/^[A-Za-z_]\w*/) as RegExpMatchArray | null;
    if (word) {
      const w = word[0];
      const call = s.match(/^(?:<[\w\s.,<>[\]]*>)?\s*\(/, false) !== null;
      if (dot) return call ? 'propertyName.function' : 'propertyName';
      const member = s.match(/^\s*\./, false) !== null;
      if (LITERAL.has(w) && !call) return w === 'na' ? 'atom' : 'bool';
      if (KEYWORD.has(w) && !member && !call) return 'keyword';
      // `if (…)`, `not (…)` are no calls.
      if (KEYWORD.has(w) && call && !['type', 'method', 'enum'].includes(w)) return 'keyword';
      if (call) return 'variableName.function';
      if (TYPE.has(w) && !member) return 'typeName';
      return member ? 'namespace' : 'variableName';
    }
    if (s.match(OPERATOR)) return 'operator';
    const c = s.next();
    st.dot = c === '.';
    if (c && '()[]{}'.includes(c)) return 'bracket';
    return 'punctuation';
  },
  languageData: {
    commentTokens: { line: '//' },
    closeBrackets: { brackets: ['(', '[', '"', "'", '"""', "'''"] },
    wordChars: '',
  },
};

export interface Token {
  text: string;
  from: number;
  /** null for spaces */
  style: string | null;
}

/** The tokens of one line: for the formatter, the converter and tests. `st` goes on from line to line. */
export function tokensOf(line: string, st = startOf()): Token[] {
  const s = new StringStream(line, 4, 4);
  const out: Token[] = [];
  while (!s.eol()) {
    s.start = s.pos;
    const style = pineParser.token(s, st);
    if (s.pos === s.start) break;
    out.push({ text: line.slice(s.start, s.pos), from: s.start, style });
  }
  return out;
}

/** Does a line open a block, so that the next ones stand one step further in? */
export const opensBlock = (line: string): boolean => {
  const code = tokensOf(line).filter((t) => t.style !== null && t.style !== 'comment');
  if (code.length === 0) return false;
  if (code[code.length - 1].text === '=>') return true;
  const at = code.findIndex((t) => t.style === 'keyword' && !['var', 'varip', 'export'].includes(t.text));
  if (at < 0) return false;
  const word = code[at].text;
  const first = at === 0 || (at === 1 && code[0].text === 'export');
  if (['type', 'enum'].includes(word)) return first;
  // Also `x = if …`, `y := switch`
  return ['if', 'else', 'for', 'while', 'switch'].includes(word) && (first || /^(=|:=)$/.test(code[at - 1].text));
};

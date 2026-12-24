import { describe, expect, it } from 'vitest';
import { formatPine } from './format';
import { bodyOf, docOf } from './own';
import { definitions } from './scan';
import { startOf, tokensOf } from './tokens';
import { indentAfter, wrapAt } from './wrap';

/** Enter at the `|` of the last line but those of `after` */
const enter = (text: string, after?: string): string | null => {
  const lines = text.split('\n');
  const last = lines.pop() ?? '';
  const col = last.indexOf('|');
  const line = last.replace('|', '');
  const w = wrapAt(lines, line, col, after);
  return w && `${line.slice(0, w.open)}(${line.slice(w.open, w.from)}\n${' '.repeat(w.indent)}${line.slice(w.to, w.close)})${line.slice(w.close)}`;
};

describe('Enter in an expression', () => {
  it('puts the whole of it into brackets', () => {
    expect(enter('float v = a > b| and c <= d ? 1 : na')).toBe('float v = (a > b\n    and c <= d ? 1 : na)');
    expect(enter('x := a + | b // sum')).toBe('x := (a +\n    b) // sum');
    expect(enter('x = |close')).toBe('x = (\n    close)');
    expect(enter('x =| close')).toBe('x = (\n    close)');
    expect(enter('if a\n    x += f(b, c) |* 2')).toBe('    x += (f(b, c)\n        * 2)');
    expect(enter('var map<string, int> m = cond ? a |: b')).toBe('var map<string, int> m = (cond ? a\n    : b)');
    expect(enter('plot(\nx = a |+ b')).toBe('x = (a\n    + b)');
    expect(enter('x = a[1] |+ b')).toBe('x = (a[1]\n    + b)');
  });

  it('leaves alone what needs none or is meant otherwise', () => {
    for (const s of [
      'x = f(a, | b)', 'x = (a | + b)', 'x = a[1 | + 2]', 'x = f(| a)', 'x = a + b|', 'x = a + b // no|te', 'x| = a + b', '|x = a + b', 'x = "a | b"', 'x = clo|se + 1', "x = 'open | a",
      'f(a = 1, b) => a |+ b', 'x = if a |> b', 'y := switch |a', 'for i = 0 |to 9', 'if a |== b', 'x = a, y |= b', 'plot(close,\n    color = a | ? b : c)', 'plot(a |+ b)', 'x = """a\ny = b | + c', 'import a/b/1 | as c', '',
    ]) expect(enter(s), s).toBeNull();
    expect(enter('x = a and| b', '     or c')).toBeNull();
    expect(enter('x = a and| b', 'y = 2')).not.toBeNull();
  });
});

describe('the depth of a new line', () => {
  it('goes by blocks and by brackets', () => {
    const at = (s: string): number => indentAfter(s.split('\n'));
    expect(at('')).toBe(0);
    expect(at('x = 1')).toBe(0);
    expect(at('if a')).toBe(4);
    expect(at('if a\n    x := 1')).toBe(4);
    expect(at('plot(')).toBe(4);
    expect(at('plot(close,')).toBe(4);
    expect(at('plot(close,\n     "a",')).toBe(5);
    expect(at('plot(close,\n    "a")')).toBe(0);
    expect(at('if a\n    x := (b\n        + c)')).toBe(4);
    expect(at('if (a and\n        b)')).toBe(4);
    expect(at('x = f(a, g(b,\n    c),\n    d)')).toBe(0);
    expect(at('    s = """one')).toBe(0);
    expect(at('s = """one\n  two')).toBe(2);
    expect(at('    s = """one\ntwo"""')).toBe(0);
    expect(at('plot(close // (\nx = 1')).toBe(0);
    expect(at('plot(close, b(\n    ')).toBe(4);
  });
});

describe('a text over several lines', () => {
  it('is one, whatever stands in it', () => {
    const st = startOf();
    expect(tokensOf('s = """a "b" // c', st).at(-1)).toMatchObject({ text: '"""a "b" // c', style: 'string' });
    expect(tokensOf('  if x = 1', st)).toEqual([{ text: '  if x = 1', from: 0, style: 'string' }]);
    expect(tokensOf('end\\""""" + 1', st).map((t) => t.text)).toEqual(['end\\"""""', ' ', '+', ' ', '1']);
    expect(tokensOf('x = ""').at(-1)).toMatchObject({ text: '""', style: 'string' });
    expect(definitions("s = '''\na = 1\n'''\nb = 2").map((d) => d.name)).toEqual(['s', 'b']);
  });

  it('is not tidied', () => {
    const s = "x = '''a=b,c  \n\ty=1   \n\n\n\n\n  z'''\n";
    expect(formatPine(`a=1\n${s}`)).toBe(`a = 1\n${s}`);
    expect(formatPine('x=1\n\n\n\n\ny=2')).toBe('x = 1\n\n\ny = 2\n');
  });
});

describe('what a script says of its own names', () => {
  it('reads the comment above', () => {
    const src = '// other\n//@function Half of a value,\n// or less.\n//@param x (float) What to halve\n//@param y How often\n//@returns The half\nhalf(x, float y = 1) =>\n    x\n// plain\nz = 1'.split('\n');
    const d = docOf(src, 7);
    expect(d.text).toBe('Half of a value, or less.');
    expect(Array.from(d.parts)).toEqual([['x', '(float) What to halve'], ['y', 'How often']]);
    expect(d.returns).toBe('The half');
    expect(docOf(src, 10).text).toBe('');
    expect(docOf(['//@version=6', 'x = 1'], 2).text).toBe('');
  });

  it('knows written types and what a type holds', () => {
    const types = (s: string): Array<string | undefined> => definitions(s).map((d) => d.type);
    expect(types('var float x = 1\nconst int N = 2\ny = 3\nvarip array<int> a = na\nf(series float s, t, map<string, int> m) => s')).toEqual(['float', 'int', undefined, 'array<int>', undefined, 'float', undefined, 'map<string, int>']);
    expect(bodyOf(['type p // a pivot', '    float price = 0', '    // when', '    int at', '', 'x = 1'], 1)).toBe('type p // a pivot\n    float price = 0\n    int at');
  });
});

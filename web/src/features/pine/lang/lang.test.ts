import { describe, expect, it } from 'vitest';
import { convertPine, splitArgs, versionOf } from './convert';
import { diffLines, hunks } from './diff';
import { formatPine } from './format';
import { exportsOf, importedAs, libraryName } from './imports';
import { callAt, chainAt, definitionOf, definitions, wordAt } from './scan';
import { opensBlock, tokensOf } from './tokens';

const styles = (line: string): string[] => tokensOf(line).filter((t) => t.style !== null).map((t) => `${t.text}:${t.style}`);

describe('tokens', () => {
  it('tells the parts of a line apart', () => {
    expect(styles('var float x = ta.sma(close, 14) // avg')).toEqual([
      'var:keyword', 'float:typeName', 'x:variableName', '=:operator', 'ta:namespace', '.:punctuation', 'sma:propertyName.function', '(:bracket',
      'close:variableName', ',:punctuation', '14:number', '):bracket', '// avg:comment',
    ]);
    expect(styles('//@version=6')).toEqual(['//@version=6:meta']);
    expect(styles('c = cond ? #ff0000 : #00FF0080')).toContain('#00FF0080:color');
    expect(styles('a := b >= 1.5e-3')).toEqual(['a:variableName', ':=:operator', 'b:variableName', '>=:operator', '1.5e-3:number']);
    expect(styles('s = "it\\"s // no comment"')[2]).toBe('"it\\"s // no comment":string');
    expect(styles("s = 'open")[2]).toBe("'open:string invalid");
    expect(styles('if (x) and not(y)')).toEqual(['if:keyword', '(:bracket', 'x:variableName', '):bracket', 'and:keyword', 'not:keyword', '(:bracket', 'y:variableName', '):bracket']);
    expect(styles('array.new<float>(0)')[2]).toBe('new:propertyName.function');
  });

  it('covers every character', () => {
    for (const line of ['plot(x[1], "a", color = color.new(#aabbcc, 20))', '\tx=1;§ €', 'f(a,b)=>a+b']) {
      expect(tokensOf(line).map((t) => t.text).join('')).toBe(line);
    }
  });

  it('knows which lines open a block', () => {
    for (const l of ['if x > 1', 'else', 'else if y', 'for i = 0 to 9', 'while true', 'x = switch', 'y := if a', 'f(a) =>', 'type bar', 'export enum side', '    => // x']) expect(opensBlock(l), l).toBe(true);
    for (const l of ['x = 1', 'f(a) => a + 1', '// if', 'plot(close)', 'import a/b/1 as c', 'var int type_ = 1', '']) expect(opensBlock(l), l).toBe(false);
  });
});

describe('formatter', () => {
  it('puts spaces where they belong', () => {
    expect(formatPine('x=1+2*3   \n')).toBe('x = 1 + 2 * 3\n');
    expect(formatPine('plot( ta.sma(close,14),"a",color=color.red )')).toBe('plot(ta.sma(close, 14), "a", color = color.red)\n');
    expect(formatPine('a = -1\nb = x ? -1:- 2\nc = a - -b\nd = f(-1, -x)')).toBe('a = -1\nb = x ? -1 : -2\nc = a - -b\nd = f(-1, -x)\n');
    expect(formatPine('var a=array.new<float>(0)\nmap<string,float> m = na\nx=a<b and c>d')).toBe('var a = array.new<float>(0)\nmap<string, float> m = na\nx = a < b and c > d\n');
    expect(formatPine('if a\n\tb:=1')).toBe('if a\n    b := 1\n');
    expect(formatPine('x[1]>y[ 2 ]')).toBe('x[1] > y[2]\n');
  });

  it('leaves comments, texts and lined up values alone', () => {
    const s = '// a=b,c\nlen  = 14    // bars\nname = "a=b,c"\nx = open  + 1\n';
    expect(formatPine(s)).toBe(s);
    expect(formatPine("x = 'open=")).toBe("x = 'open=\n");
  });

  it('changes nothing the second time', () => {
    const once = formatPine('f(x,y)=>x*y+(-1)\n\n\n\n\n\n[a,b]=f(1,2)\nplot(a>b?a:b)\n\n');
    expect(formatPine(once)).toBe(once);
    expect(once).not.toMatch(/\n{4}/);
  });
});

describe('converter', () => {
  it('brings version 4 to version 6', () => {
    const r = convertPine('//@version=4\nstudy("x", resolution="")\nlen = input(14, "Len", type=input.integer)\ns = sma(close, len)\nplot(s, color=red, transp=60)\nc = iff(close > s, max(s, 1), 0)\n');
    expect(r.text).toBe(
      '//@version=6\nindicator("x", timeframe="")\nlen = input.int(14, "Len")\ns = ta.sma(close, len)\nplot(s, color=color.new(color.red, 60))\nc = (close > s ? math.max(s, 1) : 0)\n',
    );
    expect(r).toMatchObject({ from: 4, changed: 5, notes: [] });
  });

  it('keeps names the script defines itself, members and texts', () => {
    const r = convertPine('//@version=4\nsma(x, y) => x\nrsi = 1\nplot(sma(rsi, 2) + ta.x, "sma(1)", linewidth=2)');
    expect(r.text).toContain('plot(sma(rsi, 2) + ta.x, "sma(1)", linewidth=2)');
  });

  it('notes what a person has to decide', () => {
    const r = convertPine('//@version=5\nstrategy("s")\nstrategy.entry("L", strategy.long, when = close > open)\nbool b = na\n');
    expect(r.notes).toEqual([
      { line: 3, key: 'pine.note.when' },
      { line: 4, key: 'pine.note.boolNa' },
    ]);
    expect(convertPine('plot(close)').text).toBe('//@version=6\nplot(close)');
    expect(convertPine('//@version=6\nplot(sma)').changed).toBe(0);
  });

  it('reads versions and arguments', () => {
    expect(versionOf('// x\n//@version=5\n')).toBe(5);
    expect(versionOf('plot(close)')).toBe(1);
    expect(splitArgs('a, f(b, c), "d,e", [1, 2]').map((s) => s.trim())).toEqual(['a', 'f(b, c)', '"d,e"', '[1, 2]']);
  });
});

describe('scan', () => {
  const src = 'import me/Tools/2 as t\nlen = input.int(5)\nf(x, float y = 1) =>\n    z = x + y\n    z\n[a, b] = f(1)\nvar array<float> arr = array.new<float>(0)\nfor i = 0 to 3\n    len\ntype pivot\n    int at\n';
  it('finds what a script defines', () => {
    expect(definitions(src).map((d) => `${d.name}:${d.kind}:${d.line}:${d.col}`)).toEqual([
      't:import:1:21', 'len:variable:2:0', 'f:function:3:0', 'x:variable:3:2', 'y:variable:3:11', 'z:variable:4:4', 'a:variable:6:1', 'b:variable:6:4', 'arr:variable:7:17', 'i:variable:8:4', 'pivot:type:10:5',
    ]);
    expect(definitionOf(src, 'len', 9)?.line).toBe(2);
    expect(definitionOf(src, 'nope', 9)).toBeUndefined();
  });

  it('knows the call around the cursor', () => {
    expect(callAt('x = ta.sma(')).toMatchObject({ name: 'ta.sma', arg: 0, open: 10 });
    expect(callAt('plot(ta.sma(close, 3), "a", color = ')).toMatchObject({ name: 'plot', arg: 2, named: 'color' });
    expect(callAt('plot(a[1')).toBeNull();
    expect(callAt('array.new<float>(1, ')).toMatchObject({ name: 'array.new', arg: 1 });
    expect(callAt('plot(\n    close,\n    ')).toMatchObject({ name: 'plot', arg: 1 });
    expect(callAt('plot(close\nx = 1')).toBeNull();
    expect(callAt('f(1) // (')).toBeNull();
  });

  it('takes the word with its namespace', () => {
    expect(wordAt('x = ta.sma(close)', 8)).toEqual({ word: 'ta.sma', from: 4, to: 10 });
    expect(wordAt('x = ta.sma(close)', 5)).toEqual({ word: 'ta', from: 4, to: 6 });
    expect(wordAt('a + 12', 5)).toBeNull();
  });
});

describe('diff', () => {
  it('shows removed and added lines', () => {
    const rows = diffLines('a\nb\nc\nd', 'a\nx\nc\nd\ne');
    expect(rows.map((r) => `${r.kind[0]}${r.text}`)).toEqual(['sa', 'db', 'ax', 'sc', 'sd', 'ae']);
    expect(rows.at(-1)).toMatchObject({ b: 5 });
    expect(diffLines('a', 'a')).toEqual([{ kind: 'same', text: 'a', a: 1, b: 1 }]);
  });

  it('leaves out what is far from a change', () => {
    const a = Array.from({ length: 30 }, (_, i) => `l${i}`);
    const b = a.slice();
    b[15] = 'new';
    const out = hunks(diffLines(a.join('\n'), b.join('\n')), 2);
    expect(out.map((r) => r?.text ?? '…')).toEqual(['…', 'l13', 'l14', 'l15', 'new', 'l16', 'l17', '…']);
  });
});

describe('libraries', () => {
  const source = [
    '//@version=6',
    'library("Averages")',
    '//@function The middle of two',
    'export middle(float a, float b) =>',
    '    half(a + b)',
    'half(float x) => x / 2',
    'export type Pair',
    '    float a',
    'export const float PART = 0.5',
  ].join('\n');

  it('knows a library by its declaration and what it gives', () => {
    expect(libraryName(source)).toBe('Averages');
    expect(libraryName('indicator("x")')).toBeUndefined();
    expect(exportsOf(source).map((e) => [e.name, e.kind, e.text])).toEqual([
      ['middle', 'function', 'The middle of two'],
      ['Pair', 'type', ''],
      ['PART', 'variable', ''],
    ]);
  });

  it('finds the library behind a name', () => {
    const lib = { name: 'Averages', version: 2, source };
    expect(importedAs('//@version=6\nimport me/Averages/1 as avg\nplot(avg.middle(1, 2))', 'avg', [lib])).toBe(lib);
    expect(importedAs('import me/Averages/2', 'Averages', [lib])).toBe(lib);
    expect(importedAs('import me/Averages/2 as avg', 'Averages', [lib])).toBeUndefined();
    expect(importedAs('import me/Other/1 as avg', 'avg', [lib])).toBeUndefined();
  });

  it('takes the whole name around a place', () => {
    expect(chainAt('x = ta.sma(close)', 5)).toEqual({ word: 'ta.sma', from: 4, to: 10 });
    expect(chainAt('x = ta.sma(close)', 9)).toEqual({ word: 'ta.sma', from: 4, to: 10 });
    expect(chainAt('x = close + 1', 6)).toEqual({ word: 'close', from: 4, to: 9 });
  });
});

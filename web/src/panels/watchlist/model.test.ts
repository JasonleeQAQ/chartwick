import { describe, expect, it } from 'vitest';
import type { Watchlist } from '../../net/types';
import { flatten } from './model';
import { dropSection, dropSymbols, moveSection, moveSymbols, placeAt, sectionAt } from './moves';

/** 'a b | X: c d' → a part without heading and a section X */
const list = (text: string): Watchlist => ({
  id: 'w',
  name: 'W',
  sections: text.split('|').map((part) => {
    const [, name = '', rest] = /^\s*(?:(\w+!?):)?(.*)$/.exec(part) ?? [];
    return { name: name.replace('!', ''), symbols: rest.trim().split(/\s+/).filter(Boolean).map((symbol) => ({ symbol })), ...(name.endsWith('!') ? { collapsed: true } : {}) };
  }),
});
const text = (w: Watchlist): string => w.sections.map((s) => `${s.name ? `${s.name}${s.collapsed ? '!' : ''}:` : ''}${s.symbols.map((x) => x.symbol).join(' ')}`).join(' | ');
const after = (from: string, fn: (w: Watchlist) => void): string => {
  const w = list(from);
  fn(w);
  return text(w);
};

describe('moving symbols', () => {
  it('goes before another one, to the end, and to other sections', () => {
    expect(after('A:a b c | B:d', (w) => moveSymbols(w, ['c'], { section: 0, before: 'a' }))).toBe('A:c a b | B:d');
    expect(after('A:a b c | B:d', (w) => moveSymbols(w, ['a'], { section: 0, before: null }))).toBe('A:b c a | B:d');
    expect(after('A:a b c | B:d', (w) => moveSymbols(w, ['a'], { section: 1, before: 'd' }))).toBe('A:b c | B:a d');
  });

  it('keeps several in the order of the list and stays where one of them is the place', () => {
    expect(after('A:a b c | B:d e', (w) => moveSymbols(w, ['e', 'a'], { section: 0, before: 'c' }))).toBe('A:b a e c | B:d');
    expect(after('A:a b c d', (w) => moveSymbols(w, ['b', 'c'], { section: 0, before: 'b' }))).toBe('A:a b c d');
    expect(after('A:a b c', (w) => moveSymbols(w, ['c'], { section: 0, before: 'c' }))).toBe('A:a b c');
  });

  it('takes away a part without a heading once it is empty', () => {
    expect(after('a | B:b', (w) => moveSymbols(w, ['a'], { section: 1, before: null }))).toBe('B:b a');
    expect(after('a | B:b', (w) => dropSymbols(w, ['a']))).toBe('B:b');
    expect(after('a', (w) => dropSymbols(w, ['a']))).toBe('');
  });
});

describe('sections', () => {
  it('move whole, but never above symbols without a heading', () => {
    expect(after('A:a | B:b | C:c', (w) => moveSection(w, 2, 0))).toBe('C:c | A:a | B:b');
    expect(after('A:a | B:b | C:c', (w) => moveSection(w, 0, 3))).toBe('B:b | C:c | A:a');
    expect(after('A:a | B:b | C:c', (w) => moveSection(w, 0, 1))).toBe('A:a | B:b | C:c');
    expect(after('x | A:a | B:b', (w) => moveSection(w, 2, 0))).toBe('x | B:b | A:a');
    expect(after('x | A:a', (w) => moveSection(w, 0, 2))).toBe('x | A:a');
  });

  it('give their symbols to the one above when the heading goes', () => {
    expect(after('A:a | B:b | C:c', (w) => dropSection(w, 1))).toBe('A:a b | C:c');
    expect(after('A!:a | B:b', (w) => dropSection(w, 0))).toBe('a | B:b');
    expect(after('A: | B:b', (w) => dropSection(w, 0))).toBe('B:b');
    expect(after('A:a', (w) => dropSection(w, 0))).toBe('a');
  });
});

describe('where a drop goes', () => {
  // Rows are 20 high and headings 30: x(0) y(20) #1(40) a(70) b(90) #2(110, closed) #3(140, empty)
  const items = flatten(list('x y | A:a b | B!:c d | C:'), { row: 20, head: 30 }, (x) => x.symbol);
  const tops = items.reduce((all, it) => [...all, all[all.length - 1] + it.height], [0]);

  it('is between the rows next to the pointer', () => {
    expect(items.map((i) => i.key)).toEqual(['x', 'y', '#1', 'a', 'b', '#2', '#3']);
    expect(placeAt(items, tops, 5)).toEqual({ line: 0, place: { section: 0, before: 'x' } });
    expect(placeAt(items, tops, 15)).toEqual({ line: 1, place: { section: 0, before: 'y' } });
    expect(placeAt(items, tops, 35)).toEqual({ line: 2, place: { section: 0, before: null } });
  });

  it('is above or below a heading, or in a closed section', () => {
    expect(placeAt(items, tops, 42)).toEqual({ line: 2, place: { section: 0, before: null } });
    expect(placeAt(items, tops, 60)).toEqual({ line: 3, place: { section: 1, before: 'a' } });
    expect(placeAt(items, tops, 130)).toEqual({ line: 6, place: { section: 2, before: null }, into: 2 });
    expect(placeAt(items, tops, 999)).toEqual({ line: 7, place: { section: 3, before: null } });
    expect(placeAt([], [0], 5)).toBeNull();
  });

  it('is between sections for a section', () => {
    expect(sectionAt(items, tops, 0)).toEqual({ line: 2, to: 1 });
    expect(sectionAt(items, tops, 100)).toEqual({ line: 5, to: 2 });
    expect(sectionAt(items, tops, 165)).toEqual({ line: 7, to: 4 });
  });
});

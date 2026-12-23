import { describe, expect, it } from 'vitest';
import type { Watchlist } from '../net/types';
import { dropSection, dropSymbols, moveSection, moveSymbols } from '../panels/watchlist/moves';
import { mergeFlags, mergeLists, mergeWatchlist } from './merge';

/** 'a b | X: c d' → a part without heading and a section X */
const list = (text: string, id = 'w'): Watchlist => ({
  id,
  name: 'W',
  sections: text.split('|').map((part) => {
    const [, name = '', rest] = /^\s*(?:(\w+!?):)?(.*)$/.exec(part) ?? [];
    return { name: name.replace('!', ''), symbols: rest.trim().split(/\s+/).filter(Boolean).map((symbol) => ({ symbol })), ...(name.endsWith('!') ? { collapsed: true } : {}) };
  }),
});
const text = (w: Watchlist): string => w.sections.map((s) => `${s.name ? `${s.name}${s.collapsed ? '!' : ''}:` : ''}${s.symbols.map((x) => x.symbol).join(' ')}`).join(' | ');
const merge = (base: string, mine: string, theirs: string): string => {
  const [b, m, t] = [list(base), list(mine), list(theirs)];
  const once = mergeWatchlist(b, m, t);
  // Repeating what has been done already changes nothing: an answer may be lost after the save.
  expect(text(mergeWatchlist(b, m, once)), 'done twice').toBe(text(once));
  return text(once);
};

describe('two devices and one list', () => {
  it('keeps what both have added', () => {
    expect(merge('A:a b', 'A:x a b', 'A:a b y')).toBe('A:x a b y');
    expect(merge('A:a b', 'A:a x b', 'A:y a b')).toBe('A:y a x b');
    expect(merge('A:a', 'A:a x', 'A:a x')).toBe('A:a x');
    expect(merge('', 'x', 'y')).toBe('x y');
  });

  it('moves here, adds and removes there', () => {
    expect(merge('A:a b c | B:d', 'A:b c | B:a d', 'A:a b y | B:d')).toBe('A:b y | B:a d');
    expect(merge('A:a b c d', 'A:d a b c', 'A:a c y d')).toBe('A:d a c y');
    // Moved here, removed there: it stays away.
    expect(merge('A:a b c', 'A:c a b', 'A:a b')).toBe('A:a b');
    expect(merge('A:a b c', 'A:a b', 'A:c a b y')).toBe('A:a b y');
  });

  it('puts sections in another order, with what is new in them', () => {
    expect(merge('A:a | B:b | C:c', 'C:c | A:a | B:b', 'A:a | B:b y | C:c z')).toBe('C:c z | A:a | B:b y');
    expect(merge('A:a | B:b', 'A:a | B:b | N:n', 'A:a | B:b y')).toBe('A:a | B:b y | N:n');
    expect(merge('A:a | B:b', 'A:a | B:b | N:', 'A:a | B:b | M:')).toBe('A:a | B:b | N: | M:');
  });

  it('renames, closes and splits sections', () => {
    expect(merge('A:a b | B:c', 'New:a b | B!:c', 'A:a b y | B:c z')).toBe('New:a b y | B!:c z');
    expect(merge('A: | B:c', 'New: | B:c', 'A: | B:c z')).toBe('New: | B:c z');
    expect(merge('A:a b c', 'A:a | N:b c', 'A:a b y c')).toBe('A:a | N:b y c');
  });

  it('takes a heading away and keeps what the other device put below it', () => {
    expect(merge('A:a | B:b | C:c', 'A:a b | C:c', 'A:a | B:b y | C:c')).toBe('A:a b y | C:c');
    expect(merge('A:a | B:b', 'a | B:b', 'A:a y | B:b')).toBe('a y | B:b');
    // The heading went there, a symbol came here.
    expect(merge('A:a | B:b', 'A:a | B:b x', 'A:a b')).toBe('A:a b x');
  });

  it('clears only what was there', () => {
    expect(merge('A:a b', 'A:', 'A:a b y')).toBe('A:y');
  });

  it('loses nothing, whatever both do', () => {
    // A small generator with a fixed start, so that a failure can be repeated.
    let seed = 7;
    const rnd = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    const all = (w: Watchlist): string[] => w.sections.flatMap((s) => s.symbols.map((x) => x.symbol));
    for (let round = 0; round < 600; round++) {
      const base = list(['a b c | A:d e f | B:g h | C:i', 'A:a b c d | B:e f', 'a b c d e', 'A: | B:a b'][rnd(4)]);
      const change = (prefix: string): { w: Watchlist; added: string[] } => {
        const w = structuredClone(base);
        const added: string[] = [];
        for (let k = rnd(4) + 1; k > 0; k--) {
          const symbols = all(w);
          const one = symbols[rnd(symbols.length || 1)];
          const section = rnd(w.sections.length);
          if (rnd(6) === 0 && one) dropSymbols(w, [one]);
          else if (rnd(5) === 0) dropSection(w, section);
          else if (rnd(4) === 0) moveSection(w, section, rnd(w.sections.length + 1));
          else if (rnd(3) === 0) w.sections.splice(rnd(w.sections.length) + 1, 0, { name: `${prefix}${k}`, symbols: [] });
          else if (rnd(2) === 0 && one) moveSymbols(w, [one], { section, before: w.sections[section].symbols[0]?.symbol ?? null });
          else w.sections[section].symbols.splice(rnd(3), 0, { symbol: `${prefix}${round}${k}` });
        }
        added.push(...all(w).filter((s) => !all(base).includes(s)));
        return { w, added };
      };
      const [mine, theirs] = [change('m'), change('t')];
      const out = mergeWatchlist(base, mine.w, theirs.w);
      const want = [...all(base).filter((s) => all(mine.w).includes(s) && all(theirs.w).includes(s)), ...mine.added, ...theirs.added];
      const why = `round ${round}: ${text(base)} → ${text(mine.w)} and ${text(theirs.w)} gave ${text(out)}`;
      expect(all(out).sort(), why).toEqual(want.sort());
      expect(all(mergeWatchlist(base, mine.w, out)).sort(), `${why}, twice`).toEqual(all(out).sort());
      const alone = mergeWatchlist(base, mine.w, { ...base, name: 'Renamed there' });
      expect(text(alone), `${text(base)} → ${text(mine.w)} alone, round ${round}`).toBe(text(mine.w));
    }
  });
});

describe('lists and flags', () => {
  it('puts a list that comes back to its place', () => {
    const [a, b, c] = [list('a', '1'), list('b', '2'), list('c', '3')];
    expect(mergeLists([a, c], [a, b, c], [a, c]).map((w) => w.id)).toEqual(['1', '2', '3']);
    expect(mergeLists([a, b, c], [a, c], [a, b, list('c y', '3')]).map(text)).toEqual(['a', 'c y']);
  });

  it('merges flags symbol by symbol', () => {
    expect(mergeFlags({ red: ['a', 'b'] }, { red: ['a'], blue: ['b', 'x'] }, { red: ['a', 'b', 'y'] })).toEqual({ red: ['a', 'y'], blue: ['b', 'x'] });
    expect(mergeFlags({ red: ['a'] }, {}, { red: ['a'], green: ['z'] })).toEqual({ green: ['z'] });
    expect(mergeFlags(undefined, { red: ['a'] }, { blue: ['a'] })).toEqual({ red: ['a'] });
    expect(mergeFlags({ red: ['a', 'b', 'c'] }, { red: ['c', 'a', 'b'] }, { red: ['a', 'b', 'c', 'y'] })).toEqual({ red: ['c', 'a', 'b', 'y'] });
  });
});

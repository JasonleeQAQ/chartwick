import { describe, expect, it } from 'vitest';
import { EMPTY, isFiltered, parseNumber, presetIds, presetScreen, queryOf, rangeText, readScreen, shortNumber, unfiltered, withCondition } from './model';

describe('a screen', () => {
  it('is read from what another version stored', () => {
    expect(readScreen(undefined)).toEqual(EMPTY);
    expect(
      readScreen({ q: 5, sectors: ['tech', 'nosuch'], index: ['500', 7], where: [{ col: 'cap', from: 1 }, { col: 'cap', to: 2 }, { col: 'zzz', from: 1 }, null, { col: 'pe' }, { col: 'pct', from: NaN }], sort: 'secret', up: 1, cols: ['pe', 'pe', 'x'] }),
    ).toEqual({ ...EMPTY, sectors: ['tech'], index: ['500'], where: [{ col: 'cap', from: 1, to: undefined }], cols: ['pe'] });
    for (const id of presetIds()) expect(readScreen(JSON.parse(JSON.stringify(presetScreen(id))))).toEqual(readScreen(presetScreen(id)));
  });

  it('becomes a question', () => {
    const s = { ...EMPTY, q: ' a&b ', sectors: ['tech' as const, 'other' as const], index: ['500'], venues: ['NYSE'], industries: ['Gas, Oil'], list: 'flag:red', where: [{ col: 'pct' as const, to: -2 }, { col: 'cap' as const, from: 1e10, to: 2e11 }] };
    expect(decodeURIComponent(queryOf(s, { offset: 100, limit: 50 }))).toBe('sort=cap&dir=desc&offset=100&limit=50&q=a&b&sector=tech,other&index=500&venue=NYSE&industry=Gas,+Oil&list=flag:red&f=pct::-2&f=cap:10000000000:200000000000');
    expect(isFiltered(s)).toBe(true);
    expect(isFiltered(unfiltered(s))).toBe(false);
  });

  it('has one condition for a column', () => {
    const one = withCondition(EMPTY, { col: 'pe', to: 15 });
    const two = withCondition(withCondition(one, { col: 'cap', from: 1 }), { col: 'pe', from: 20 });
    expect(two.where).toEqual([{ col: 'pe', from: 20 }, { col: 'cap', from: 1 }]);
    expect(withCondition(two, { col: 'pe' }).where).toEqual([{ col: 'cap', from: 1 }]);
  });
});

describe('numbers', () => {
  it('are read as people type them', () => {
    for (const [text, want] of [['', undefined], ['10B', 1e10], ['1.5t', 1.5e12], ['2,000', 2000], ['-3%', -3], ['−3 %', -3], ['100亿', 1e10], ['2万亿', 2e12], ['$5', 5], ['.5', 0.5], ['ten', null], ['5BB', null], ['1e5', null], ['-', null]] as const) {
      expect(parseNumber(text), text).toBe(want);
    }
  });

  it('are written short, and read back as the same', () => {
    for (const v of [0, 0.5, 15, -3, 2500, 12_500, 1e6, 2.5e9, 1.234e12]) expect(parseNumber(shortNumber(v)), String(v)).toBeCloseTo(v, 5);
    expect(rangeText({ from: 1e10 }, 'money')).toBe('≥ 10B');
    expect(rangeText({ to: -2 }, 'percent')).toBe('≤ -2%');
    expect(rangeText({ from: 15, to: 25 }, 'ratio')).toBe('15 – 25');
  });
});

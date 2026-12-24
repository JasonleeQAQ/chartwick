import { describe, expect, it } from 'vitest';
import { ownHits, withOwn, type Found } from './search-own';

const of = (code: string, name = '', more: Partial<Found> = {}): Found => ({ symbol: `US:${code}`, code, name, kind: 'stock', exchange: 'Nasdaq', ...more });
const KNOWN = [of('TSLA', 'Tesla, Inc.'), of('MU', 'Micron Technology'), of('MSFT', 'Microsoft Corporation', { nameZh: '微软' }), of('AMD', 'Advanced Micro Devices'), of('GLD', 'SPDR Gold Shares', { kind: 'fund', exchange: 'NYSE Arca' }), of('NQ', 'E-mini Nasdaq-100', { kind: 'future', label: 'Nasdaq' })];
const codes = (l: Found[]): string => l.map((r) => r.code).join(' ');

describe('symbols at hand in the search', () => {
  it('finds them by code, label and the words of their names, the nearest first', () => {
    expect(codes(ownHits('m', KNOWN))).toBe('MU MSFT');
    expect(codes(ownHits('mu', KNOWN))).toBe('MU');
    expect(codes(ownHits('micro', KNOWN))).toBe('MU MSFT AMD');
    expect(codes(ownHits('gold', KNOWN))).toBe('GLD');
    expect(codes(ownHits('nasdaq', KNOWN))).toBe('NQ');
    expect(codes(ownHits('软', KNOWN))).toBe('MSFT');
    expect(codes(ownHits('crosoft', KNOWN))).toBe('');
    expect(codes(ownHits('c++ (', KNOWN))).toBe('');
  });
  it('keeps to the kind and the place that were chosen, and names each once', () => {
    expect(codes(ownHits('m', [...KNOWN, ...KNOWN], { kind: 'stock' }))).toBe('MU MSFT');
    expect(codes(ownHits('gld', KNOWN, { kind: 'stock' }))).toBe('');
    expect(codes(ownHits('gld', KNOWN, { exchange: 'Nasdaq' }))).toBe('');
  });
  it('stay where they are when the answer comes; only the very code that was typed goes before them', () => {
    const own = ownHits('t', KNOWN);
    expect(codes(own)).toBe('TSLA');
    const all = withOwn('t', own, [of('T', 'AT&T Inc.'), of('TSM', 'TSMC'), of('TSLA', 'Tesla')]);
    expect(codes(all)).toBe('T TSLA TSM');
    expect(all[1].name).toBe('Tesla');
    expect(codes(withOwn('mu', ownHits('mu', KNOWN), [of('MU', 'Micron', { symbol: 'XETR:MU' }), of('MUX')]))).toBe('MU MU MUX');
    expect(withOwn('mu', ownHits('mu', KNOWN), [of('MU', 'Micron', { symbol: 'XETR:MU' })])[0].symbol).toBe('US:MU');
  });
});

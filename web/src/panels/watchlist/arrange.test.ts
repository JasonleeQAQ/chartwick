import { describe, expect, it } from 'vitest';
import type { Watchlist } from '../../net/types';
import { arrange, type Group } from './arrange';
import { readView } from './settings';

const list: Watchlist = {
  id: 'w',
  name: 'W',
  sections: [
    { name: '', symbols: [{ symbol: 'US:B' }, { symbol: 'US:A' }] },
    { name: 'Coins', symbols: [{ symbol: 'X' }, { symbol: 'US:C' }] },
  ],
};
const last: Record<string, number> = { 'US:A': 1, 'US:B': 2, 'US:C': 3 };
const show = (group: Group, o: { value?: boolean; desc?: boolean; closed?: string[] } = {}): string =>
  arrange(list, { row: 28, head: 26 }, {
    group,
    groupOf: (s) => (s === 'US:B' ? '' : s === 'X' ? 'USDT' : 'USD'),
    closed: new Set(o.closed),
    value: o.value ? (x) => last[x.symbol] : null,
    desc: o.desc ?? false,
    label: (x) => x.symbol,
  })
    .map((it) => (it.kind === 'head' ? `[${it.name}:${it.count}]` : it.symbol.replace('US:', '')))
    .join(' ');

describe('order and groups of the display', () => {
  it('sort inside each section and leave the list alone', () => {
    const before = structuredClone(list);
    expect(show('section')).toBe('B A [Coins:2] X C');
    // One without a price is last both ways.
    expect(show('section', { value: true })).toBe('A B [Coins:2] C X');
    expect(show('section', { value: true, desc: true })).toBe('B A [Coins:2] C X');
    expect(list).toEqual(before);
  });

  it('group by what is known of the symbols, the unknown last', () => {
    expect(show('none')).toBe('B A X C');
    expect(show('currency')).toBe('[USD:2] A C [USDT:1] X [:1] B');
    expect(show('currency', { closed: ['@USD'] })).toBe('[USD:2] [USDT:1] X [:1] B');
    // Rows know which section they are in even so.
    const rows = arrange(list, { row: 28, head: 26 }, { group: 'currency', groupOf: () => 'USD', closed: new Set(), value: null, desc: false, label: (x) => x.symbol });
    expect(rows.flatMap((r) => (r.kind === 'row' ? [r.section] : []))).toEqual([0, 0, 1, 1]);
  });

  it('are read from settings of any version', () => {
    expect(readView(undefined)).toMatchObject({ cols: ['last', 'chg'], group: 'section', table: true, line: ['logo', 'code', 'status'] });
    expect(readView({ cols: ['vol', 'nonsense', 'last'], widths: { vol: 9999, last: 'x', other: 50 }, group: 'sector', table: false, card: 7 })).toMatchObject({
      cols: ['last', 'vol'],
      widths: { vol: 240 },
      group: 'section',
      table: false,
      card: ['logo', 'code', 'name', 'status'],
    });
  });
});

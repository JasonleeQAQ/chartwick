import { describe, expect, it } from 'vitest';
import type { AlertItem } from '../../net/types';
import { drawingSource } from './drawings';
import { arrange } from './order';
import { VIEW } from './prefs';
import { Selection } from './selection';
import { rounds } from './sound';

const alert = (id: string, p: Partial<AlertItem> = {}): AlertItem => ({
  id,
  type: 'price',
  status: 'active',
  name: '',
  symbol: 'US:SPY',
  conditions: [{ left: { type: 'price' }, op: 'crossing', right: { type: 'value', value: 5 } }],
  trigger: 'once',
  message: '',
  notify: { popup: true },
  enabled: true,
  createdAt: Number(id),
  updatedAt: 1,
  armedAt: 1,
  ...p,
});
const ids = (l: AlertItem[]): string => l.map((a) => a.id).join('');

describe('the alert list', () => {
  const list = [alert('1', { symbol: 'US:QQQ', name: 'b' }), alert('2', { status: 'paused', message: 'wake up' }), alert('3', { name: 'a', type: 'drawing' })];

  it('sorts', () => {
    expect(ids(arrange(list, VIEW, '', undefined))).toBe('321');
    expect(ids(arrange(list, { ...VIEW, sort: 'symbol', desc: false }, '', undefined))).toBe('132');
    expect(ids(arrange(list, { ...VIEW, sort: 'symbol', desc: true }, '', undefined))).toBe('321');
  });

  it('searches and filters', () => {
    expect(ids(arrange(list, VIEW, 'WAKE spy', undefined))).toBe('2');
    expect(ids(arrange(list, { ...VIEW, status: 'paused' }, '', undefined))).toBe('2');
    expect(ids(arrange(list, { ...VIEW, type: 'drawing' }, '', undefined))).toBe('3');
    expect(ids(arrange(list, { ...VIEW, onlySymbol: true }, '', 'US:QQQ'))).toBe('1');
  });
});

describe('picking rows', () => {
  const make = (): Selection => new Selection(() => ['a', 'b', 'c', 'd'], () => undefined);

  it('takes ranges and single ones', () => {
    const s = make();
    s.click('b');
    s.click('d', { shift: true });
    expect([...s.ids]).toEqual(['b', 'c', 'd']);
    s.click('c', { ctrl: true });
    expect([...s.ids]).toEqual(['b', 'd']);
    expect(s.about('b')).toEqual(['b', 'd']);
    expect(s.about('a')).toEqual(['a']);
  });

  it('goes on from the row in focus', () => {
    const s = make();
    s.click('b');
    expect(s.step('b', 1, true)).toBe('c');
    expect(s.step('c', 1, true)).toBe('d');
    expect([...s.ids]).toEqual(['b', 'c', 'd']);
    expect(s.step('d', 1, false)).toBe('d');
  });
});

describe('sounds', () => {
  it('repeats as long as asked, for a minute at most', () => {
    expect(rounds('ping', 0)).toEqual([0]);
    expect(rounds('siren', 2)).toHaveLength(3);
    expect(rounds('siren', 999)).toHaveLength(75);
    expect(rounds('unknown', 0)).toEqual([0]);
  });
});

describe('drawings', () => {
  const d = { id: 'd1', tool: 'trendline', pane: 'main', points: [{ t: 1, p: 2 }, { t: 3, p: 4 }], style: { extendL: false, extendR: true } };

  it('become the right side of an alert', () => {
    expect(drawingSource(d, 'doc')).toMatchObject({ id: 'd1', docId: 'doc', shape: 'line', extendLeft: false, extendRight: true });
    expect(drawingSource({ ...d, mod: 7 })?.mod).toBe(7); // so that no older save is followed
    expect(drawingSource({ ...d, tool: 'fib' })).toMatchObject({ shape: 'levels', level: 0.618 });
    expect(drawingSource({ ...d, tool: 'fib', style: { logLevels: true } }, undefined, true)).toMatchObject({ logLevels: true, logScale: true });
    expect(drawingSource({ ...d, tool: 'avwap', style: { bandMode: 'percent' } })).toMatchObject({ shape: 'vwap', source: 'hlc3', percent: true, points: [{ t: 1, p: 2 }] });
    expect(drawingSource({ ...d, tool: 'vline', pane: 'rsi' })).toMatchObject({ shape: 'time', points: [{ t: 1, p: 2 }] });
    expect(drawingSource({ ...d, tool: 'long', points: [...d.points, { t: 3, p: 1 }] })).toMatchObject({ shape: 'plan', points: [{ p: 2 }, { p: 4 }, { p: 1 }] });
  });

  it('are left out where no price can cross them', () => {
    expect(drawingSource({ ...d, tool: 'text' })).toBeNull();
    expect(drawingSource({ ...d, pane: 'rsi' })).toBeNull();
    expect(drawingSource({ ...d, points: [] })).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import type { IndicatorInstance } from '../chart/state';
import { BARS, shownAt, stackOf } from './order';
import { applyStack, canMoveInStack, moveInStack } from './order-edits';

const ind = (key: string, over: Partial<IndicatorInstance> = {}): IndicatorInstance => ({ key, id: key, visible: true, ...over });
const inMain = (): string => 'main';

describe('drawing order', () => {
  it('puts the bars between what is behind and in front of them', () => {
    const list = [ind('a'), ind('b', { layer: -1 }), ind('c')];
    expect(stackOf(list, 'main', inMain)).toEqual(['b', BARS, 'a', 'c']);
  });

  it('knows that native indicators start behind the bars', () => {
    const list = [ind('a'), ind('p', { id: 'native:vrvp' })];
    expect(stackOf(list, 'main', inMain)).toEqual(['p', BARS, 'a']);
    const front = applyStack(list, [BARS, 'a', 'p']);
    expect(front.find((i) => i.key === 'p')?.layer).toBe(1);
    expect(stackOf(front, 'main', inMain)).toEqual([BARS, 'a', 'p']);
    expect(applyStack(front, ['p', BARS, 'a']).find((i) => i.key === 'p')?.layer).toBeUndefined();
  });

  it('moves by one step and to the ends', () => {
    const s = ['a', BARS, 'b', 'c'];
    expect(moveInStack(s, 'a', 'forward')).toEqual([BARS, 'a', 'b', 'c']);
    expect(moveInStack(s, 'c', 'back')).toEqual(['c', 'a', BARS, 'b']);
    expect(moveInStack(s, BARS, 'front')).toEqual(['a', 'b', 'c', BARS]);
    expect(moveInStack(s, 'b', 'backward')).toEqual(['a', 'b', BARS, 'c']);
    expect(canMoveInStack(s, 'c', 'forward')).toBe(false);
    expect(canMoveInStack(s, 'a', 'back')).toBe(false);
    expect(canMoveInStack(s, BARS, 'backward')).toBe(true);
  });

  it('writes the order back without touching other panes', () => {
    const list = [ind('a'), ind('rsi', { pane: 'ind:rsi' }), ind('b')];
    const next = applyStack(list, ['b', BARS, 'a']);
    expect(next.map((i) => i.key)).toEqual(['b', 'rsi', 'a']);
    expect(next[0].layer).toBe(-1);
    expect(next[2].layer).toBeUndefined();
    const paneOf = (k: string): string => (k === 'rsi' ? 'ind:rsi' : 'main');
    expect(stackOf(next, 'main', paneOf)).toEqual(['b', BARS, 'a']);
  });
});

describe('visibility by interval', () => {
  it('compares interval lengths, including the limits', () => {
    const i = ind('a', { intervals: { from: '1h', to: '1D' } });
    expect(['30m', '1h', '4h', '1D', '1W'].map((tf) => shownAt(i, tf))).toEqual([false, true, true, true, false]);
    expect(shownAt({ ...i, visible: false }, '1h')).toBe(false);
    expect(shownAt(ind('b'), '1m')).toBe(true);
  });
});

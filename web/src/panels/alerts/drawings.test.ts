import { describe, expect, it } from 'vitest';
import type { AlertDrawing } from '../../net/types';
import { endOf } from './drawings';

const line = (more: Partial<AlertDrawing> = {}): AlertDrawing => ({ shape: 'line', tool: 'trendline', points: [{ t: 100, p: 1 }, { t: 200, p: 2 }], ...more });

describe('endOf', () => {
  it('is the later end of a line that is over', () => {
    expect(endOf(line(), 300)).toBe(200);
    expect(endOf(line({ points: [{ t: 200, p: 1 }, { t: 100, p: 2 }] }), 300)).toBe(200);
  });
  it('is null while the line goes on', () => {
    expect(endOf(line(), 150)).toBeNull();
    expect(endOf(line({ extendRight: true }), 300)).toBeNull();
    expect(endOf(undefined, 300)).toBeNull();
    expect(endOf(line({ shape: 'levels', tool: 'fib' }), 300)).toBeNull();
    expect(endOf({ shape: 'level', points: [{ t: 100, p: 1 }] }, 300)).toBeNull();
  });
  it('goes by the point beyond which it is extended', () => {
    const back = { points: [{ t: 200, p: 1 }, { t: 100, p: 2 }] };
    expect(endOf(line({ ...back, extendRight: true }), 300)).toBe(200);
    expect(endOf(line({ ...back, extendLeft: true }), 300)).toBeNull();
    expect(endOf(line({ ...back, shape: 'box', tool: 'rectangle', extendRight: true }), 300)).toBeNull();
  });
  it('knows a ray drawn from right to left', () => {
    const back = { tool: 'ray', points: [{ t: 200, p: 1 }, { t: 100, p: 2 }], extendRight: true };
    expect(endOf(line(back), 300)).toBe(200);
    expect(endOf(line({ ...back, extendLeft: true }), 300)).toBeNull();
  });
});

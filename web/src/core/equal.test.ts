import { describe, expect, it } from 'vitest';
import { deepDiff, deepEqual, deepMerge, shareStructure } from './equal';
import { getPath, setPath } from './paths';

describe('structural helpers', () => {
  it('compares deeply', () => {
    expect(deepEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
    expect(deepEqual({ a: 1 }, { a: 1, b: undefined })).toBe(true);
    expect(deepEqual([1, 2], [1])).toBe(false);
  });

  it('shares unchanged parts', () => {
    const prev = { a: { x: 1 }, b: [1, 2] };
    const next = shareStructure(prev, { a: { x: 1 }, b: [1, 3] });
    expect(next.a).toBe(prev.a);
    expect(next.b).toEqual([1, 3]);
    expect(shareStructure(prev, structuredClone(prev))).toBe(prev);
  });

  it('merges, diffs and walks paths', () => {
    const base = { a: { x: 1, y: 2 }, z: [1] };
    expect(deepMerge(base, { a: { y: 3 }, z: [2, 3] })).toEqual({ a: { x: 1, y: 3 }, z: [2, 3] });
    expect(deepDiff(base, { a: { x: 1, y: 5 }, z: [1] })).toEqual({ a: { y: 5 } });
    expect(deepDiff(base, structuredClone(base))).toBeUndefined();
    expect(getPath(base, 'a.y')).toBe(2);
    expect(setPath(base, 'a.y', 9)).toEqual({ a: { x: 1, y: 9 }, z: [1] });
    expect(base.a.y).toBe(2);
  });
});

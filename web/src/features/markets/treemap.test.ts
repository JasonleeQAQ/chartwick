import { describe, expect, it } from 'vitest';
import { HEAD, layoutGroups, squarify, within, type Box } from './treemap';

const box = { x: 10, y: 20, w: 600, h: 400 };
const overlap = (a: Box, b: Box): number => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

describe('squarify', () => {
  it('fills the box in proportion, without overlaps', () => {
    const sizes = [600, 600, 400, 300, 200, 200, 100, 3, 1];
    const all = squarify(sizes, box);
    const total = sizes.reduce((a, b) => a + b);
    all.forEach((b, i) => {
      expect(b.w * b.h).toBeCloseTo((sizes[i] / total) * box.w * box.h, 3);
      expect(b.x).toBeGreaterThanOrEqual(box.x - 1e-6);
      expect(b.x + b.w).toBeLessThanOrEqual(box.x + box.w + 1e-6);
      expect(b.y + b.h).toBeLessThanOrEqual(box.y + box.h + 1e-6);
      for (const other of all.slice(i + 1)) expect(overlap(b, other)).toBeLessThan(1e-3);
    });
    // Squares rather than strips
    for (const b of all.slice(0, 7)) expect(Math.max(b.w / b.h, b.h / b.w)).toBeLessThan(3);
  });

  it('survives nothing to show and no room', () => {
    expect(squarify([], box)).toEqual([]);
    expect(squarify([0, 0], box).every((b) => b.w === 0)).toBe(true);
    expect(squarify([1], { ...box, h: 0 })[0].h).toBe(0);
    expect(squarify([5], box)).toEqual([box]);
  });
});

it('puts items into their groups, largest first, and leaves out what has no size', () => {
  const items = [{ g: 'a', v: 1 }, { g: 'b', v: 10 }, { g: 'b', v: 30 }, { g: 'a', v: 0 }, { g: 'a', v: NaN }, { g: 'a', v: 9 }];
  const groups = layoutGroups(items, (x) => x.v, (x) => x.g, box);
  expect(groups.map((g) => [g.id, g.tiles.map((t) => t.item.v)])).toEqual([['b', [30, 10]], ['a', [9, 1]]]);
  for (const g of groups) {
    expect(g.head).toBe(HEAD);
    for (const t of g.tiles) expect(t.box.y).toBeGreaterThanOrEqual(g.box.y + HEAD - 1e-6);
  }
  expect(layoutGroups(items, (x) => x.v, null, box)).toHaveLength(1);
  const [alike] = layoutGroups(items, (x) => x.v, null, box, true);
  expect(alike.tiles.map((t) => t.item.v)).toEqual([30, 10, 9, 1, 0, NaN]);
  for (const t of alike.tiles) expect(t.box.w * t.box.h).toBeCloseTo((box.w * box.h) / 6, 3);
  expect(within(box, 10, 20) && !within(box, 610, 20)).toBe(true);
});

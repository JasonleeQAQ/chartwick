import { describe, expect, it } from 'vitest';
import { clipLine, clipPolygon, crossing, distToSegment, ellipsePts, inPolygon, offsetFromLine, pt, simplify, smoothPts } from './geometry';

describe('clipLine', () => {
  it('leaves a segment inside alone', () => {
    expect(clipLine(pt(10, 10), pt(50, 60), false, false, 100, 100)).toEqual([pt(10, 10), pt(50, 60)]);
  });
  it('runs extended ends to the edge plus margin', () => {
    const c = clipLine(pt(50, 50), pt(60, 50), false, true, 100, 100, 10);
    expect(c).toEqual([pt(50, 50), pt(110, 50)]);
    const both = clipLine(pt(50, 50), pt(60, 60), true, true, 100, 100, 0);
    expect(both?.[0].x).toBeCloseTo(0);
    expect(both?.[1].y).toBeCloseTo(100);
  });
  it('answers null outside, for missing coordinates and for a ray that looks away', () => {
    expect(clipLine(pt(-90, -90), pt(-80, -80), false, false, 100, 100)).toBeNull();
    expect(clipLine(pt(NaN, 1), pt(2, 2), false, false, 100, 100)).toBeNull();
    expect(clipLine(pt(200, 50), pt(210, 50), false, true, 100, 100)).toBeNull();
    expect(clipLine(pt(200, 50), pt(210, 50), true, false, 100, 100, 0)?.[0]).toEqual(pt(0, 50));
  });
  it('keeps a point', () => {
    expect(clipLine(pt(5, 5), pt(5, 5), true, true, 100, 100)).toEqual([pt(5, 5), pt(5, 5)]);
  });
});

describe('areas and distances', () => {
  const box = [pt(0, 0), pt(10, 0), pt(10, 10), pt(0, 10)];
  it('clips a polygon that is far larger than the pane', () => {
    const c = clipPolygon([pt(-1e6, 20), pt(1e6, 20), pt(1e6, 40), pt(-1e6, 40)], 100, 100, 0);
    expect(Math.min(...c.map((p) => p.x))).toBeCloseTo(0);
    expect(Math.max(...c.map((p) => p.x))).toBe(100);
    expect(clipPolygon(box, 100, 100).length).toBe(4);
  });
  it('knows inside from outside', () => {
    expect(inPolygon(pt(5, 5), box)).toBe(true);
    expect(inPolygon(pt(15, 5), box)).toBe(false);
  });
  it('measures distances', () => {
    expect(distToSegment(pt(5, 3), pt(0, 0), pt(10, 0))).toBe(3);
    expect(distToSegment(pt(13, 4), pt(0, 0), pt(10, 0))).toBe(5);
    expect(Math.abs(offsetFromLine(pt(5, 3), pt(0, 0), pt(10, 0)))).toBe(3);
    expect(crossing(pt(0, 0), pt(10, 10), pt(0, 10), pt(10, 0))).toEqual(pt(5, 5));
    expect(crossing(pt(0, 0), pt(1, 0), pt(0, 1), pt(1, 1))).toBeNull();
  });
});

describe('curves', () => {
  it('closes an ellipse and keeps to its radii', () => {
    const e = ellipsePts(pt(0, 0), 30, 10);
    expect(e[0].x).toBeCloseTo(30);
    expect(e.at(-1)?.x).toBeCloseTo(30);
    expect(Math.max(...e.map((p) => p.y))).toBeCloseTo(10, 0);
  });
  it('drops points on a straight stroke and keeps corners', () => {
    const l = Array.from({ length: 50 }, (_, i) => pt(i, 0));
    expect(simplify(l, 0.5)).toEqual([0, 49]);
    expect(simplify([...l, pt(49, 30)], 0.5)).toEqual([0, 49, 50]);
  });
  it('smooths through every point', () => {
    const src = [pt(0, 0), pt(10, 10), pt(20, 0), pt(30, 10)];
    const out = smoothPts(src);
    for (const p of src) expect(out.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < 1e-6)).toBe(true);
  });
});

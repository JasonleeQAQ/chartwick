import { expect, it } from 'vitest';
import { mockCtx } from './mock-context';
import type { Drawing } from './model';
import { nudgeGrip } from './nudge';
import './tools';

const line = (ctx: ReturnType<typeof mockCtx>): Drawing => ({ id: 'a', tool: 'trendline', pane: 'main', points: [{ t: ctx.timeAt(10), p: 100 }, { t: ctx.timeAt(20), p: 110 }], style: {}, createdAt: 0 }) as unknown as Drawing;
const round = (p: number): number => Math.round(p * 4) / 4;

it('moves one point by a bar or by a tick, and leaves the other', () => {
  const ctx = mockCtx();
  const d = line(ctx);
  const right = nudgeGrip(d, 'p1', 1, 0, ctx, 0.25, round);
  expect(right?.points).toEqual([d.points[0], { t: ctx.timeAt(21), p: 110 }]);
  const up = nudgeGrip(d, 'p0', 0, 1, ctx, 5, round);
  expect(up?.points[1]).toEqual(d.points[1]);
  expect(up?.points[0].t).toBe(d.points[0].t);
  expect(up?.points[0].p).toBeCloseTo(105, 6);
  expect(nudgeGrip(d, 'nothing', 0, 1, ctx, 5, round)).toBeNull();
});

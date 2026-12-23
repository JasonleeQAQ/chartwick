// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartController } from '../../chart/controller';
import type { AlertItem } from '../../net/types';
import type { StrategyRun } from './api';
import { runOver } from './range';
import type { Trade } from './trades';
import type { StrategyDetail } from './types';

const world = vi.hoisted(() => ({
  chart: null as unknown,
  asked: [] as Array<{ kind: string; run: StrategyRun; signal: AbortSignal; answer: (d: unknown) => void }>,
}));
vi.mock('../../chart/host', () => ({ charts: { active: () => world.chart, all: () => [world.chart] } }));
vi.mock('../../indicators/manager', () => ({ indicatorsOf: (c: { m: unknown }) => c.m }));
vi.mock('./api', () => {
  const ask = (kind: string) => (run: StrategyRun, signal: AbortSignal) =>
    new Promise((answer) => world.asked.push({ kind, run, signal, answer }));
  return {
    getReport: (run: StrategyRun, _rev: unknown, signal: AbortSignal) => ask('report')(run, signal),
    runJob: (body: { run: StrategyRun }, signal: AbortSignal) => ask('job')(body.run, signal),
  };
});
const { tester } = await import('./service');
const { staleAlerts, withProps } = await import('./stale-alerts');

const settle = (): Promise<void> => new Promise((r) => setTimeout(r));
const run: StrategyRun = { symbol: 'US:TEST', tf: '1h', id: 'lib:x', limit: 500 };

describe('ranges', () => {
  const bar = { t: 7200, o: 1, h: 1, l: 1, c: 1, v: 0 };
  const now = { ...run, to: 7200, bar, until: 9000 };
  it('count back from the present, that of a replay too', () => {
    expect(runOver(run, { id: 'd7' }, 1e6)).toMatchObject({ from: 1e6 - 7 * 86_400 });
    expect(runOver(run, { id: 'd7' }, 1e6)).not.toHaveProperty('to');
    expect(runOver(now, { id: 'd7' }, 9000)).toMatchObject({ from: 9000 - 7 * 86_400, to: 7200, bar, until: 9000 });
    expect(runOver(now, { id: 'all' }, 9000)).toMatchObject({ to: 7200, bar, until: 9000 });
  });
  it('of one’s own do not go beyond the replay', () => {
    expect(runOver(now, { id: 'custom', from: 100, to: 50_000 }, 9000)).toMatchObject({ from: 100, to: 7200, bar });
    const early = runOver(now, { id: 'custom', from: 100, to: 3600 }, 9000);
    expect(early).toMatchObject({ from: 100, to: 3600 });
    expect(early).not.toHaveProperty('bar');
    expect(early).not.toHaveProperty('until');
    expect(runOver(now, { id: 'custom', from: 8000, to: 50_000 }, 9000)).toBeNull();
    expect(runOver(run, { id: 'custom', from: 100, to: 50_000 }, 9000)).toMatchObject({ from: 100, to: 50_000 });
  });
});

describe('the tester in a replay', () => {
  let rev = 1;
  let time: number | null = null;
  const c = {
    id: 'a',
    symbol: 'US:TEST',
    get replay() {
      return time === null ? null : { time };
    },
    m: {
      list: () => [{ key: 'ind-1', id: 'lib:x' }],
      title: () => 'X',
      result: () => ({ rev, strategy: { orders: [] } }),
      runRequest: () => (time === null ? run : { ...run, to: time - 3600 }),
      problem: () => null,
    },
  };
  const chart = c as unknown as ChartController;
  const detail = (to: number): StrategyDetail => ({ rev, range: { from: 0, to } }) as unknown as StrategyDetail;
  const answer = async (to: number, job = false): Promise<void> => {
    world.asked.at(-1)?.answer(job ? { state: 'done', report: detail(to) } : detail(to));
    await settle();
  };
  beforeEach(async () => {
    tester.show(false);
    tester.setRange({ id: 'chart' });
    world.chart = c;
    world.asked = [];
    time = null;
    rev = 1;
    tester.again();
    tester.show(true);
    await answer(100_000);
    expect(tester.detail?.range.to).toBe(100_000);
  });

  it('lets go of what it knows when one begins or goes back', async () => {
    time = 50_400;
    tester.cut(chart);
    expect(tester.detail).toBeNull();
    expect(world.asked.at(-1)?.run.to).toBe(46_800);
    await answer(46_800);
    // Forward the report stays until the next one is there.
    time = 54_000;
    rev++;
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
    tester.sync();
    vi.restoreAllMocks();
    expect(tester.detail?.range.to).toBe(46_800);
    expect(tester.loading).toBe(false);
    expect(world.asked.at(-1)?.run.to).toBe(50_400);
    // Back while it is on its way: its answer is of no use any more.
    const late = world.asked.at(-1);
    time = 36_000;
    tester.cut(chart);
    expect(tester.detail).toBeNull();
    expect(late?.signal.aborted).toBe(true);
    late?.answer(detail(50_400));
    await settle();
    expect(tester.detail).toBeNull();
    await answer(32_400);
    expect(tester.detail).not.toBeNull();
  });

  it('forgets it also while it is not on the screen', () => {
    tester.show(false);
    time = 50_400;
    tester.cut(chart);
    expect(tester.detail).toBeNull();
  });

  it('runs a deep test up to the replay’s time, and again after it', async () => {
    tester.setRange({ id: 'all' });
    await answer(100_000, true);
    time = 50_400;
    tester.cut(chart);
    expect(tester.detail).toBeNull();
    expect(world.asked.at(-1)).toMatchObject({ kind: 'job', run: { to: 46_800 } });
    await answer(46_800, true);
    const n = world.asked.length;
    time = 54_000;
    rev++;
    tester.sync(); // a step on: what it says is still true
    expect(world.asked).toHaveLength(n);
    expect(tester.detail?.range.to).toBe(46_800);
    time = null;
    tester.sync();
    expect(world.asked.at(-1)?.run.to).toBeUndefined();
  });

  it('does not mark a trade that has not ended yet', () => {
    const s = { c: chart, key: 'ind-1' };
    tester.pick(s, { entryT: 36_000, exitT: 72_000 } as Trade);
    time = 90_000;
    tester.cut(chart);
    // It began a replay, so it is another test; picked again it stays while the time goes on.
    tester.pick(s, { entryT: 36_000, exitT: 72_000 } as Trade);
    time = 93_600;
    tester.sync();
    expect(tester.focus).not.toBeNull();
    time = 50_400;
    tester.cut(chart);
    expect(tester.focus).toBeNull();
  });
});

describe('alerts with other properties', () => {
  const left = { type: 'order' as const, indicatorId: 'lib:x' };
  const alert = (over: object = {}): AlertItem => ({ id: 'a1', symbol: 'US:TEST', status: 'active', conditions: [{ left, op: 'fires' }], ...over }) as AlertItem;
  const now = { id: 'lib:x', strategy: { initialCapital: 5000 } };
  it('are found and brought up to date', () => {
    expect(staleAlerts([alert()], { id: 'lib:x' }, 'US:TEST')).toHaveLength(0);
    expect(staleAlerts([alert(), alert({ symbol: 'US:SPY' }), alert({ conditions: [{ left: { ...left, inputs: { in_0: 3 } }, op: 'fires' }] })], now, 'US:TEST')).toHaveLength(1);
    const fixed = withProps(alert().conditions, now);
    expect(fixed[0].left).toEqual({ ...left, strategy: { initialCapital: 5000 } });
    expect(staleAlerts([alert({ conditions: fixed })], now, 'US:TEST')).toHaveLength(0);
    expect(withProps(fixed, { id: 'lib:x' })[0].left).toEqual(left);
  });
});

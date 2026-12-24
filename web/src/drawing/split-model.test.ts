import { beforeAll, describe, expect, it } from 'vitest';
import './tools';
import type { Drawing } from './model';
import { normalizeDoc, storedDoc } from './model';
import { toolsReady } from './registry';
import { allDue, DAY, dueOf, lastTurn, leftAlone, marksOf, splitsAmong, turned as turnedAt, turnedBack, type Split } from './split-model';

const NOON = 1_790_000_000;
const day = (n: number): number => NOON + n * DAY;
/** 480 before the split on day 0 as it was, which is 48 in the shares of today */
const bars = Array.from({ length: 200 }, (_, i) => ({ time: day(i - 150), low: 47, high: 49 }));
const raw = bars.map((b) => (b.time < day(0) ? { ...b, low: 470, high: 490 } : b));
const old = bars.map((b) => ({ ...b, low: 470, high: 490 }));
const turned = (x: Parameters<typeof turnedAt>[0]): Drawing => turnedAt(x, day(1));
const ten: Split = { at: day(0) - 3600, new: 10, old: 1 };

const line = (p: number, made = -20, touched = made, more: Partial<Drawing> = {}): Drawing => ({
  id: `d${p}`, tool: 'hline', pane: 'main', points: [{ t: day(-20), p }], style: {}, z: 0, createdAt: day(made) * 1000, mod: day(touched) * 1000, ...more,
});
const prices = (d: Drawing | null | undefined): number[] | undefined => d?.points.map((x) => x.p);

beforeAll(() => toolsReady(['option']) as Promise<void>);

describe('splits among events', () => {
  const start = (date: string): number => Date.parse(`${date}T04:00Z`) / 1000;
  const of = (...list: Array<[string, string]>): string[] => splitsAmong(list.map(([date, ratio]) => ({ kind: 'split', date, ratio })), start, start('2026-12-01')).map((x) => `${x.new}:${x.old}`);
  it('are those that were, of shares and not of prices', () => {
    expect(of(['2026-06-10', '10:1'], ['2020-08-31', '4:1'])).toEqual(['4:1', '10:1']);
    expect(of(['2027-01-04', '2:1'])).toEqual([]);
    expect(of(['2026-06-10', '1323:1000'], ['2026-01-10', '21:20'], ['2026-02-10', 'x'], ['2026-03-10', '0:1'], ['2026-04-10', ''])).toEqual([]);
    expect(of(['2026-06-10', '1:20'], ['2025-06-10', '3:2'])).toEqual(['3:2', '1:20']);
    expect(splitsAmong([{ kind: 'dividend', date: '2026-01-01' }], start, start('2026-12-01'))).toEqual([]);
  });
  it('count once when they are told of for two days', () => expect(of(['2026-06-10', '10:1'], ['2026-06-11', '10:1'])).toEqual(['10:1']));
});

describe('a drawing after a split', () => {
  it('is turned, its prices only', () => {
    const d = line(480);
    const due = dueOf(d, [ten], bars);
    expect(due).toMatchObject({ sure: true, seen: true });
    const next = turned(due!);
    expect(prices(next)).toEqual([48]);
    expect(next.points[0].t).toBe(d.points[0].t);
    expect(next.splits).toEqual([{ ...ten, on: day(1) }]);
    expect(d.points[0].p, 'the first is as it was').toBe(480);
  });
  it('is not turned twice: again, with a corrected day, or read back', () => {
    const next = turned(dueOf(line(480), [ten], bars)!);
    const read = normalizeDoc(JSON.parse(JSON.stringify(storedDoc({ v: 1, items: [next] })))).items[0];
    for (const x of [next, read, { ...next, mod: day(-20) * 1000 }]) {
      expect(dueOf(x, [ten], bars)).toBeNull();
      expect(dueOf(x, [{ ...ten, at: ten.at + DAY }], bars)).toBeNull();
      expect(dueOf(x, [ten], old), 'also where the bars are old again').toBeNull();
      expect(dueOf(x, [ten], bars, true)).toBeNull();
    }
  });
  it('comes out the same on two devices', () => expect(turned(dueOf(line(480.123456), [ten], bars)!)).toEqual(turned(dueOf(line(480.123456), [ten], old)!)));
  it('goes back to exactly what it was, and is not asked about again', () => {
    for (const p of [480, 480.13, 0.0123, 123.456789012345]) {
      const back = turnedBack(turned({ d: line(p), splits: [ten] }))!;
      expect(prices(back)).toEqual([p]);
      expect(dueOf(back, [ten], bars)).toBeNull();
      expect(dueOf(back, [ten], bars, true), 'but can be turned from its menu').not.toBeNull();
      expect(lastTurn(back)).toBeUndefined();
    }
    expect(turnedBack(line(480))).toBeNull();
  });
  it('left as it is stays so until its menu is used', () => {
    const left = leftAlone(dueOf(line(480), [ten], bars)!);
    expect(prices(left)).toEqual([480]);
    expect(dueOf(left, [ten], bars)).toBeNull();
    const again = dueOf(left, [ten], bars, true)!;
    expect(prices(turned(again))).toEqual([48]);
    expect(marksOf(turned(again))).toEqual([{ ...ten, on: day(1) }]);
  });
  it('that was made since, or moved to where it belongs, is let be', () => {
    expect(dueOf(line(48, 3), [ten], bars)).toBeNull();
    expect(dueOf(line(480, 3), [ten], bars)).toBeNull();
    expect(dueOf(line(47, -20, 3), [ten], bars)).toBeNull();
    expect(dueOf(line(480, 3), [ten], bars, true), 'a copy of an old one, from its menu').not.toBeNull();
  });
  it('that only got another colour since is told by the bars', () => {
    expect(dueOf(line(480, -20, 3), [ten], bars)).toMatchObject({ sure: false, seen: true });
    expect(dueOf(line(4000, -20, 3), [ten], bars), 'a target far off').toBeNull();
  });
  it('from before two splits is turned for both, or for the second alone', () => {
    const two: Split = { at: day(-40), new: 2, old: 1 };
    const x = dueOf(line(960, -60), [two, ten], bars)!;
    expect(prices(turned(x))).toEqual([48]);
    expect(marksOf(turned(x))).toMatchObject([two, ten]);
    expect(dueOf(line(480, -60, -30), [two, ten], bars)?.splits, 'touched between them').toEqual([ten]);
    const next = turned(dueOf(line(96, -60), [two], bars)!);
    expect(prices(turned(dueOf({ ...next, points: [{ t: day(-20), p: 480 }] }, [two, ten], bars)!))).toEqual([48]);
  });
  it('of shares put together', () => expect(prices(turned(dueOf(line(2.4), [{ ...ten, new: 1, old: 20 }], bars)!))).toEqual([48]));
  it('in another pane, on the screen, or of a tool nobody knows is no price of the stock', () => {
    expect(dueOf(line(480, -20, -20, { pane: 'i1' }), [ten], bars)).toBeNull();
    expect(dueOf(line(480, -20, -20, { tool: 'anchoredtext' }), [ten], bars)).toBeNull();
    expect(dueOf(line(480, -20, -20, { tool: 'fromtomorrow' }), [ten], bars)).toBeNull();
    expect(dueOf(line(480), [ten], [])).toBeNull();
  });
  it('with marks that are none is read all the same', () => {
    for (const splits of ['x', 7, [null, 1, { at: 'x' }, { at: 1, new: 0, old: 1 }], {}]) expect(marksOf(line(480, -20, -20, { splits }))).toEqual([]);
  });
  it('an option keeps its worth: more contracts at lower strikes', () => {
    const d: Drawing = { ...line(480), tool: 'option', points: [{ t: day(-20), p: 480 }, { t: day(40), p: 500 }], data: { legs: [{ kind: 'call', side: 1, count: 2, premium: 12.5 }], vol: 40 } };
    const next = turned({ d, splits: [ten] });
    expect([prices(next), next.data]).toEqual([[48, 50], { legs: [{ kind: 'call', side: 1, count: 20, premium: 1.25 }], vol: 40 }]);
    expect(turnedBack(next)?.data).toEqual(d.data);
  });
});

describe('what the chart asks about', () => {
  const items = [line(480), line(300), line(4000), line(47, 3), line(470, -20, 5)];
  it('is everything from before, also what is far from the bars', () => expect(allDue(items, [ten], bars).map((x) => x.d.id)).toEqual(['d480', 'd300', 'd4000', 'd470']));
  it('is nothing while the split is put off or the bars are not adjusted', () => {
    const near = [line(480), line(471), line(485)];
    expect(allDue(near, [ten], old)).toEqual([]);
    expect(allDue(near, [ten], raw)).toEqual([]);
    expect(allDue(near, [ten], bars)).toHaveLength(3);
  });
  it('is nothing without a split', () => expect(allDue(items, [], bars)).toEqual([]));
});

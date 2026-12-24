import { MAIN } from '../chart/panes';
import type { Drawing } from './model';
import { tool } from './registry';

/** `new` shares for `old` from `at` on, the midnight before the first day they trade as such, in Unix seconds. */
export interface Split {
  at: number;
  new: number;
  old: number;
}
/** Kept with a drawing: its prices were turned for this split, or are to stay as they are. Versions before 0.10 keep it too. */
export interface SplitMark extends Split {
  left?: boolean;
  /** When it was turned, Unix seconds */
  on?: number;
}

export const DAY = 86_400;
/** One split that is told of for two days: corrected, or by another source. No stock splits twice in a week. */
const SAME = 5 * DAY;
/** Smaller ones are lost in what prices do by themselves. */
const LEAST = 1.1;
const MOST_MARKS = 12;

export const factorOf = (x: Split): number => x.new / x.old;
export const ratioOf = (x: Split): string => `${x.new}:${x.old}`;

/** 4 for 1 or 21 for 20. The sources have spin-offs among the splits, as the ratio of two prices: 1323 to 1000. As `Plain` in server/internal/events/splits.go. */
function plain(x: Split): boolean {
  const r = Math.max(factorOf(x), 1 / factorOf(x));
  for (let k = 1; k <= 20; k++) if (r * k >= k + 0.5 && Math.abs(r * k - Math.round(r * k)) < 1e-4 * k) return true;
  return false;
}

/** The splits among events, oldest first, each once; `start` is when a date begins at the exchange. */
export function splitsAmong(events: ReadonlyArray<{ kind: string; date: string; ratio?: string }>, start: (date: string) => number, now: number): Split[] {
  const out: Split[] = [];
  const all = events
    .filter((e) => e.kind === 'split')
    .map((e): Split => ({ at: start(e.date), new: Number(e.ratio?.split(':')[0]), old: Number(e.ratio?.split(':')[1]) }))
    .filter((x) => x.at <= now && x.new > 0 && x.old > 0 && Math.max(factorOf(x), 1 / factorOf(x)) >= LEAST && plain(x))
    .sort((a, b) => a.at - b.at);
  for (const x of all) if (x.at - (out.at(-1)?.at ?? -Infinity) > SAME) out.push(x);
  return out;
}

const good = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
export const marksOf = (d: Drawing): SplitMark[] => (Array.isArray(d.splits) ? (d.splits as unknown[]).filter((x): x is SplitMark => typeof x === 'object' && x !== null && good((x as Split).at) && good((x as Split).new) && good((x as Split).old)) : []);
const same = (a: Split, b: Split): boolean => Math.abs(a.at - b.at) <= SAME;

/** Whether it has prices of the chart to turn. What another version has made is left to that. */
const priced = (d: Drawing): boolean => d.pane === MAIN && tool(d.tool) !== undefined && !tool(d.tool)?.screen;

interface Bar {
  time: number;
  high: number;
  low: number;
}

/** How far prices divided by f lie from the bars at their times, as logarithms: 0 for all of them on their bars. */
function away(d: Drawing, bars: readonly Bar[], f: number): number {
  let sum = 0;
  for (const { t, p } of d.points) {
    if (!(p > 0)) continue;
    let [lo, hi] = [0, bars.length - 1];
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (bars[mid].time <= t) lo = mid;
      else hi = mid - 1;
    }
    const v = p / f;
    const { high, low } = bars[lo];
    sum += v > high ? Math.log(v / high) : v < low ? Math.log(low / v) : 0;
  }
  return sum;
}
const product = (list: readonly Split[]): number => list.reduce((f, x) => f * factorOf(x), 1);

export interface Due {
  d: Drawing;
  /** Those its prices are from before of, oldest first */
  splits: Split[];
  /** Nobody has touched it since, or it was left on purpose: its prices are not of after */
  sure: boolean;
  /** The bars say so as well */
  seen: boolean;
}

/**
 * The splits the prices of a drawing are from before of; null for none. One that was not changed since is that for
 * certain. Of any other the bars tell: divided, its prices have to lie nearer to them. `again` also takes those that
 * were to stay as they are, and copies made since.
 */
export function dueOf(d: Drawing, splits: readonly Split[], bars: readonly Bar[], again = false): Due | null {
  if (!priced(d) || bars.length === 0) return null;
  const marks = marksOf(d);
  const made = d.createdAt / 1000 - (again ? 30 * DAY : 0);
  const open = splits.filter((x) => x.at > made && !marks.some((m) => same(m, x) && !(again && m.left)));
  if (open.length === 0) return null;
  const touched = (d.mod ?? d.createdAt) / 1000;
  const known = open.findIndex((x) => x.at > touched || marks.some((m) => same(m, x)));
  const sure = known < 0 ? 0 : open.length - known;
  const plainly = away(d, bars, 1);
  let [best, least] = [sure, away(d, bars, product(open.slice(open.length - sure)))];
  for (let k = sure + 1; k <= open.length; k++) {
    const f = product(open.slice(open.length - k));
    const v = away(d, bars, f);
    // Not merely nearer: near. A target far off may have been put there.
    if (v < least && v <= (Math.abs(Math.log(f)) / 2) * d.points.length) [best, least] = [k, v];
  }
  return best > 0 ? { d, splits: open.slice(open.length - best), sure: sure > 0, seen: least < plainly } : null;
}

/** What is to be asked about on a chart. A split that was put off, or bars that are not adjusted yet, show in drawings that stand right as they are: then nothing is certain. */
export function allDue(items: Iterable<Drawing>, splits: readonly Split[], bars: readonly Bar[]): Due[] {
  const list = Array.from(items, (d) => dueOf(d, splits, bars)).filter((x) => x !== null);
  const sure = list.filter((x) => x.sure);
  const right = sure.filter((x) => x.seen).length * 2 >= sure.length;
  return list.filter((x) => (x.sure ? right : x.seen));
}

const clean = (v: number): number => Number(v.toPrecision(15));
const marked = (d: Drawing, splits: readonly Split[], how: Pick<SplitMark, 'left' | 'on'>): SplitMark[] =>
  [...marksOf(d).filter((m) => !splits.some((x) => same(m, x))), ...splits.map((x): SplitMark => ({ at: x.at, new: x.new, old: x.old, ...how }))].sort((a, b) => a.at - b.at).slice(-MOST_MARKS);

const divided = (d: Drawing, f: number): Drawing => ({ ...d, ...tool(d.tool)?.divide?.(d, f), points: d.points.map(({ t, p }) => ({ t, p: clean(p / f) })) });

/** In the shares after the splits. The code of its tool has to be there. */
export const turned = ({ d, splits }: Pick<Due, 'd' | 'splits'>, now: number): Drawing => ({ ...divided(d, product(splits)), splits: marked(d, splits, { on: Math.floor(now) }) });
/** As it is, and not to be asked about again */
export const leftAlone = ({ d, splits }: Pick<Due, 'd' | 'splits'>): Drawing => ({ ...d, splits: marked(d, splits, { left: true }) });

/**
 * `d`, a drawing as it was, in the shares `now` is in: another device has turned it for a split since, or back. What
 * a step had changed can only be put into prices of the same kind.
 */
export function inSharesOf(d: Drawing, now: Drawing): Drawing {
  const f = (x: Drawing): number => product(marksOf(x).filter((m) => !m.left));
  const by = priced(d) ? f(now) / f(d) : 1;
  return by === 1 ? d : divided(d, by);
}

/** The last split it was turned for */
export const lastTurn = (d: Drawing): SplitMark | undefined => (priced(d) ? marksOf(d).filter((m) => !m.left).at(-1) : undefined);
/** In the shares before that again */
export function turnedBack(d: Drawing): Drawing | null {
  const x = lastTurn(d);
  return x ? { ...divided(d, 1 / factorOf(x)), splits: marked(d, [x], { left: true }) } : null;
}

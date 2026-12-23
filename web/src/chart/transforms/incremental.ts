import type { Bar } from '../../net/types';
import type { DisplayBar, Transform, TransformContext } from '../data';

export type Element = Omit<DisplayBar, 'time'>;
export type Emit = (e: Element) => void;

/**
 * Builds price-based elements bar by bar. `S` is everything needed to go on after a bar,
 * so the newest bar can be replayed on a copy with every tick while the rest stays as it is.
 */
export interface Machine<S> {
  start(first: Bar): S;
  copy(s: S): S;
  /** Takes one source bar in and emits the elements it finished. */
  step(s: S, bar: Bar, emit: Emit): void;
  /** Emits what is still forming. `empty`: nothing was finished yet, so something must be shown. */
  open(s: S, last: Bar, emit: Emit, empty: boolean): void;
  /** Box size and the like, for the legend */
  detail: string;
}

interface Checkpoint<S> {
  first: Bar;
  /** Last source bar taken in, and how many there were */
  last: Bar | null;
  count: number;
  state: S;
  done: DisplayBar[];
}

/**
 * A transform whose cost per tick does not grow with the history. The result is the same as
 * from a full run: finished source bars are remembered, the newest is always taken anew.
 *
 * An element's time is that of the first source bar in it, and does not move while it
 * forms; several elements of one source bar get the seconds after it.
 */
export function incremental<S>(
  make: (src: readonly Bar[], ctx: TransformContext) => Machine<S>,
): Transform {
  let machine: Machine<S> | null = null;
  let point: Checkpoint<S> | null = null;
  let kept = 0;
  let extended = false;

  const fn: Transform = (src, ctx) => {
    const n = src.length;
    if (n === 0) return [];
    if (!machine || ctx.fresh) {
      machine = make(src, ctx);
      point = null;
    }
    const m = machine;
    const closed = n - 1;
    if (!point || point.first !== src[0] || point.count > closed || (point.count > 0 && src[point.count - 1] !== point.last)) {
      point = { first: src[0], last: null, count: 0, state: m.start(src[0]), done: [] };
      extended = false;
    }
    const p = point;
    kept = p.done.length - (extended ? 1 : 0);
    const into =
      (list: DisplayBar[]): Emit =>
      (e) => {
        const before = list.length > 0 ? list[list.length - 1].time : -Infinity;
        list.push(Object.assign(e, { time: Math.max(e.srcFrom, before + 1) }));
      };
    const finish = into(p.done);
    for (; p.count < closed; p.count++) m.step(p.state, src[p.count], finish);
    p.last = closed > 0 ? src[closed - 1] : null;

    const out = p.done.slice();
    const emit = into(out);
    const state = m.copy(p.state);
    m.step(state, src[closed], emit);
    m.open(state, src[closed], emit, out.length === 0);
    // Without a forming element the last finished one stands for the bars since.
    const end = out[out.length - 1];
    extended = end.srcTo < src[closed].time;
    if (extended) out[out.length - 1] = { ...end, srcTo: src[closed].time };
    return out;
  };
  fn.kept = () => kept;
  fn.detail = () => machine?.detail ?? '';
  return fn;
}

/** Prices in the order a bar most likely ran through them: the extreme nearer to the open comes first. */
export function pathOf(b: Bar): [number, number, number, number] {
  return b.close >= b.open ? [b.open, b.low, b.high, b.close] : [b.open, b.high, b.low, b.close];
}

/** Takes away the noise that sums and products of boxes leave behind. */
export const clean = (v: number): number => Math.round(v * 1e10) / 1e10;

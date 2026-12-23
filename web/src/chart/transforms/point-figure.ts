/**
 * Point & figure: one display bar per column of X (rising) or O (falling).
 *
 * Choices: boxes lie on whole multiples of the box size and are named by that price. An X is
 * filled when price reaches it, a column turns after `reversal` boxes, and the new column begins
 * one box beside the old end. With source 'hl' the high (for X) or low (for O) is looked at
 * first, the other side only when the column did not grow (the usual high/low method); with
 * 'close' only closes count. "One step back" is for reversals of 1: a column with a single box
 * takes the turn into itself instead of starting a new column.
 */
import type { Bar } from '../../net/types';
import type { DisplayBar, Transform } from '../data';
import { chooseSize, closeTravel, rangeTravel, type SizeOptions } from './box';
import { clean, incremental, type Emit, type Machine } from './incremental';

export interface PointFigureOptions extends SizeOptions {
  source: 'close' | 'hl';
  reversal: number;
  oneStepBack: boolean;
}

export interface ColumnBar extends DisplayBar {
  box: number;
  /** Lowest and highest box, in multiples of the box size */
  from: number;
  to: number;
  /** The box the column began with has the other mark (one step back) */
  back: boolean;
}

interface State {
  dir: -1 | 0 | 1;
  lo: number;
  hi: number;
  back: boolean;
  volume: number;
  since: number;
}

const EPS = 1e-9;

export function pointFigureMachine(box: number, o: Pick<PointFigureOptions, 'source' | 'reversal' | 'oneStepBack'>): Machine<State> {
  const turn = Math.max(1, Math.round(o.reversal));
  const down = (p: number): number => Math.floor(p / box + EPS);
  const up = (p: number): number => Math.ceil(p / box - EPS);
  const column = (s: State, srcTo: number, emit: Emit, last?: number): void => {
    const low = clean(s.lo * box);
    const high = clean(s.hi * box);
    const rising = s.dir >= 0;
    emit({
      open: rising ? low : high,
      close: rising ? high : low,
      high,
      low,
      volume: s.volume,
      srcFrom: s.since,
      srcTo,
      up: rising,
      box,
      from: s.lo,
      to: s.hi,
      back: s.back,
      last,
    } as Omit<ColumnBar, 'time'>);
  };
  return {
    detail: `${box} × ${turn}`,
    start: (b) => {
      const at = Math.round(b.close / box);
      return { dir: 0, lo: at, hi: at, back: false, volume: 0, since: b.time };
    },
    copy: (s) => ({ ...s }),
    step: (s, b, emit) => {
      s.volume += b.volume;
      const high = o.source === 'hl' ? b.high : b.close;
      const low = o.source === 'hl' ? b.low : b.close;
      if (s.dir === 0) {
        const rises = down(high) > s.hi;
        const falls = up(low) < s.lo;
        if (rises && (!falls || b.close >= b.open)) {
          s.dir = 1;
          s.hi = down(high);
        } else if (falls) {
          s.dir = -1;
          s.lo = up(low);
        }
        return;
      }
      const grows = s.dir > 0 ? down(high) > s.hi : up(low) < s.lo;
      if (grows) {
        if (s.dir > 0) s.hi = down(high);
        else s.lo = up(low);
        return;
      }
      const to = s.dir > 0 ? up(low) : down(high);
      if (s.dir > 0 ? to > s.hi - turn : to < s.lo + turn) return;
      if (o.oneStepBack && turn === 1 && s.hi === s.lo) {
        s.back = true;
      } else {
        s.volume -= b.volume;
        column(s, b.time, emit);
        s.volume = b.volume;
        s.since = b.time;
        s.back = false;
        if (s.dir > 0) s.hi -= 1;
        else s.lo += 1;
      }
      if (s.dir > 0) s.lo = to;
      else s.hi = to;
      s.dir = s.dir > 0 ? -1 : 1;
    },
    open: (s, last, emit) => column(s, last.time, emit, last.close),
  };
}

export const pointFigure = (o: PointFigureOptions): Transform =>
  incremental((src: readonly Bar[], ctx) =>
    pointFigureMachine(chooseSize(o, src, ctx.tickSize, o.source === 'hl' ? rangeTravel(src) : closeTravel(src)), o),
  );

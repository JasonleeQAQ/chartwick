/**
 * Renko bricks; box sizes after OpenBar's charttypes.go (MIT).
 *
 * Choices: brick edges lie on whole multiples of the box, so two runs over different history
 * soon agree. A brick against the last one needs two boxes. With source 'close' only closes
 * count; with 'ohlc' the bar's path open, low, high, close (falling bars: open, high, low,
 * close). Volume since the last brick is shared equally by the bricks a bar makes. Wicks show
 * how far price went against the brick. Bricks of the bar that is still open may go again; the
 * forming brick runs from the last edge to the current price.
 */
import type { Bar } from '../../net/types';
import type { Transform } from '../data';
import { chooseSize, closeTravel, rangeTravel, type SizeOptions } from './box';
import { clean, incremental, pathOf, type Machine } from './incremental';

export interface RenkoOptions extends SizeOptions {
  source: 'close' | 'ohlc';
  wicks: boolean;
  projection: boolean;
}

interface State {
  /** Edge at which the last brick ended, in boxes */
  at: number;
  dir: -1 | 0 | 1;
  /** Extremes since then */
  lo: number;
  hi: number;
  volume: number;
  from: number;
}

const EPS = 1e-9;

export function renkoMachine(box: number, o: Pick<RenkoOptions, 'source' | 'wicks' | 'projection'>): Machine<State> {
  return {
    detail: String(box),
    start: (b) => {
      const first = o.source === 'ohlc' ? b.open : b.close;
      return { at: Math.round(first / box), dir: 0, lo: first, hi: first, volume: 0, from: b.time };
    },
    copy: (s) => ({ ...s }),
    step: (s, b, emit) => {
      s.volume += b.volume;
      const made: Array<{ open: number; close: number; high: number; low: number }> = [];
      const brick = (dir: 1 | -1): void => {
        const from = s.dir === -dir ? s.at + dir : s.at;
        const open = clean(from * box);
        const close = clean((from + dir) * box);
        const wick = o.wicks ? (dir > 0 ? Math.min(open, s.lo) : Math.max(open, s.hi)) : open;
        made.push({ open, close, high: dir > 0 ? close : wick, low: dir > 0 ? wick : close });
        s.at = from + dir;
        s.dir = dir;
        s.lo = s.hi = close;
      };
      for (const p of o.source === 'ohlc' ? pathOf(b) : [b.close]) {
        const at = p / box;
        while (at >= s.at + (s.dir < 0 ? 2 : 1) - EPS) brick(1);
        while (at <= s.at - (s.dir > 0 ? 2 : 1) + EPS) brick(-1);
        s.lo = Math.min(s.lo, p);
        s.hi = Math.max(s.hi, p);
      }
      if (made.length === 0) return;
      made.forEach((m, i) => {
        emit({ ...m, volume: s.volume / made.length, srcFrom: i === 0 ? s.from : b.time, srcTo: b.time });
      });
      s.volume = 0;
      s.from = b.time;
    },
    open: (s, last, emit, empty) => {
      if (!o.projection && !empty) return;
      const open = clean(s.at * box);
      const close = last.close;
      emit({
        open,
        close,
        high: Math.max(open, close, o.wicks ? s.hi : close),
        low: Math.min(open, close, o.wicks ? s.lo : close),
        volume: s.volume,
        srcFrom: s.from,
        srcTo: last.time,
        ghost: true,
      });
    },
  };
}

export const renko = (o: RenkoOptions): Transform =>
  incremental((src: readonly Bar[], ctx) =>
    renkoMachine(chooseSize(o, src, ctx.tickSize, o.source === 'ohlc' ? rangeTravel(src) : closeTravel(src)), o),
  );

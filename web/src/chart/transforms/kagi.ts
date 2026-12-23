/**
 * Kagi: one display bar per vertical line.
 *
 * Choices: only closes count. The line goes on with every new extreme and turns when the close
 * comes back by the reversal amount: a fixed size (ATR or price units, chosen once), or a
 * percentage of the extreme itself. It becomes thick (yang) where it passes the last shoulder
 * (top) and thin (yin) where it passes the last waist (bottom), so one line may be both. The
 * first line is thick when it rises.
 */
import type { Bar } from '../../net/types';
import type { DisplayBar, Transform } from '../data';
import { chooseSize, closeTravel, type SizeOptions } from './box';
import { incremental, type Emit, type Machine } from './incremental';

export interface KagiBar extends DisplayBar {
  /** Thick at its start */
  yang: boolean;
  /** Price at which it changes between thick and thin */
  flip?: number;
}

interface State {
  dir: -1 | 0 | 1;
  start: number;
  /** Farthest close; before the first direction: the lowest and highest */
  end: number;
  lo: number;
  hi: number;
  yang: boolean;
  startYang: boolean;
  flip: number | undefined;
  shoulder: number;
  waist: number;
  volume: number;
  from: number;
}

/** `reversal` is the way back that turns the line, given the extreme. */
export function kagiMachine(reversal: (extreme: number) => number, detail = ''): Machine<State> {
  const extend = (s: State, p: number): void => {
    s.end = p;
    if (s.dir > 0 && !s.yang && p > s.shoulder) {
      s.yang = true;
      s.flip = s.shoulder;
    } else if (s.dir < 0 && s.yang && p < s.waist) {
      s.yang = false;
      s.flip = s.waist;
    }
  };
  const leg = (s: State, srcTo: number, emit: Emit, last?: number): void =>
    emit({
      open: s.start,
      close: s.end,
      high: Math.max(s.start, s.end),
      low: Math.min(s.start, s.end),
      volume: s.volume,
      srcFrom: s.from,
      srcTo,
      up: s.dir >= 0,
      yang: s.startYang,
      flip: s.flip,
      last,
    } as KagiBar);
  return {
    detail,
    start: (b) => ({
      dir: 0,
      start: b.close,
      end: b.close,
      lo: b.close,
      hi: b.close,
      yang: true,
      startYang: true,
      flip: undefined,
      shoulder: Infinity,
      waist: -Infinity,
      volume: 0,
      from: b.time,
    }),
    copy: (s) => ({ ...s }),
    step: (s, b, emit) => {
      s.volume += b.volume;
      const p = b.close;
      if (s.dir === 0) {
        s.lo = Math.min(s.lo, p);
        s.hi = Math.max(s.hi, p);
        s.end = p;
        const up = p > s.lo && p - s.lo >= reversal(s.lo);
        if (!up && !(p < s.hi && s.hi - p >= reversal(s.hi))) return;
        s.dir = up ? 1 : -1;
        s.start = up ? s.lo : s.hi;
        s.yang = s.startYang = up;
        return;
      }
      if ((p - s.end) * s.dir >= 0) return extend(s, p);
      if ((s.end - p) * s.dir < reversal(s.end)) return;
      const volume = s.volume - b.volume;
      s.volume = volume;
      leg(s, b.time, emit);
      if (s.dir > 0) s.shoulder = s.end;
      else s.waist = s.end;
      s.start = s.end;
      s.dir = s.dir > 0 ? -1 : 1;
      s.startYang = s.yang;
      s.flip = undefined;
      s.volume = b.volume;
      s.from = b.time;
      extend(s, p);
    },
    open: (s, last, emit) => leg(s, last.time, emit, last.close),
  };
}

export const kagi = (o: SizeOptions): Transform =>
  incremental((src: readonly Bar[], ctx) => {
    if (o.method === 'percent') {
      const part = Math.max(0.001, Number(o.percent) || 1) / 100;
      return kagiMachine((extreme) => Math.max(ctx.tickSize, Math.abs(extreme) * part), `${part * 100}%`);
    }
    const size = chooseSize(o, src, ctx.tickSize, closeTravel(src));
    // Prices are sums of ticks in binary: 100.3 - 100 is a little less than 0.3.
    return kagiMachine(() => size * (1 - 1e-9), String(size));
  });

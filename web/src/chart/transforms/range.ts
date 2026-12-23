/**
 * Range bars: every finished bar is exactly N ticks high and closes at its high or low.
 *
 * Choices: our sources have no single trades, so a source bar is taken as the path open, low,
 * high, close (falling bars: open, high, low, close); short intervals come closer to the real
 * thing. A new bar opens at the close of the one before, not a tick beyond it. When price jumps
 * over a whole range between two source bars, the open bar is finished and the next one opens at
 * the new price; "phantom bars" fill the gap instead. Each trading day (each month on daily and
 * longer intervals) begins a new bar, which is the only way a bar can end short; this also makes
 * the bars independent of how much history is loaded. A source bar's volume is shared equally by
 * the range bars it touches.
 */
import type { Bar } from '../../net/types';
import type { Transform, TransformContext } from '../data';
import { chooseSize, rangeTravel } from './box';
import { clean, incremental, pathOf, type Element, type Machine } from './incremental';

export interface RangeOptions {
  method: 'atr' | 'ticks';
  length: number;
  ticks: number;
  phantom: boolean;
}

interface State {
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  from: number;
  /** Last source bar in it */
  to: number;
  session: number;
}

export function rangeMachine(size: number, phantom: boolean, session: (sec: number) => number, detail = ''): Machine<State> {
  const eps = size * 1e-9;
  return {
    detail,
    start: (b) => ({
      open: b.open,
      high: b.open,
      low: b.open,
      close: b.open,
      volume: 0,
      from: b.time,
      to: b.time,
      session: session(b.time),
    }),
    copy: (s) => ({ ...s }),
    step: (s, b, emit) => {
      const made: Element[] = [];
      const finish = (close: number): void => {
        made.push({
          open: s.open,
          high: Math.max(s.high, close),
          low: Math.min(s.low, close),
          close,
          volume: made.length === 0 ? s.volume : 0,
          srcFrom: made.length === 0 ? s.from : b.time,
          srcTo: b.time,
        });
        begin(close);
      };
      const begin = (p: number): void => {
        s.open = s.high = s.low = s.close = p;
      };
      const day = session(b.time);
      if (day !== s.session) {
        s.session = day;
        if (s.high > s.low) {
          emit({ open: s.open, high: s.high, low: s.low, close: s.close, volume: s.volume, srcFrom: s.from, srcTo: s.to });
          s.volume = 0;
          s.from = b.time;
        }
        begin(b.open);
      } else if (!phantom && Math.max(b.open - s.low, s.high - b.open) > size + eps) {
        if (s.high > s.low) finish(b.open > s.close ? clean(s.low + size) : clean(s.high - size));
        begin(b.open);
      }
      for (const p of pathOf(b)) {
        while (p - s.low >= size - eps) finish(clean(s.low + size));
        while (s.high - p >= size - eps) finish(clean(s.high - size));
        s.high = Math.max(s.high, p);
        s.low = Math.min(s.low, p);
        s.close = p;
      }
      s.to = b.time;
      const share = b.volume / (made.length + 1);
      for (const e of made) {
        e.volume += share;
        emit(e);
      }
      if (made.length > 0) {
        s.volume = share;
        s.from = b.time;
      } else s.volume += share;
    },
    open: (s, last, emit) =>
      emit({
        open: s.open,
        high: s.high,
        low: s.low,
        close: s.close,
        volume: s.volume,
        srcFrom: s.from,
        srcTo: last.time,
      }),
  };
}

export const range = (o: RangeOptions): Transform =>
  incremental((src: readonly Bar[], ctx: TransformContext) => {
    const size = chooseSize(
      o.method === 'atr'
        ? { method: 'atr', length: o.length, size: 0, percent: 0 }
        : { method: 'fixed', length: 0, size: Math.max(1, Math.round(Number(o.ticks) || 1)) * ctx.tickSize, percent: 0 },
      src,
      ctx.tickSize,
      rangeTravel(src),
    );
    return rangeMachine(size, o.phantom, ctx.session, `${Math.round(size / ctx.tickSize)}R (${size})`);
  });

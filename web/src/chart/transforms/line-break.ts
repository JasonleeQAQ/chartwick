/**
 * Line break (three line break when N = 3).
 *
 * Choices: only closes count. A new line is drawn when the close leaves the range of the last N
 * lines (of all, while there are fewer). It begins at the near end of the line before: going
 * on, where that line ended; turning, where it began.
 */
import type { Transform } from '../data';
import { incremental, type Machine } from './incremental';

export interface LineBreakOptions {
  lines: number;
  projection: boolean;
}

interface State {
  highs: number[];
  lows: number[];
  /** Start of the first line, and after that the end of the last one */
  at: number;
  volume: number;
  from: number;
}

export function lineBreakMachine(o: LineBreakOptions): Machine<State> {
  const n = Math.max(1, Math.round(o.lines));
  const start = (s: State, p: number): number => {
    const high = s.highs.at(-1);
    const low = s.lows.at(-1);
    if (high === undefined || low === undefined) return s.at;
    return p > high ? high : p < low ? low : s.at;
  };
  return {
    detail: '',
    start: (b) => ({ highs: [], lows: [], at: b.close, volume: 0, from: b.time }),
    copy: (s) => ({ ...s, highs: s.highs.slice(), lows: s.lows.slice() }),
    step: (s, b, emit) => {
      s.volume += b.volume;
      const p = b.close;
      const top = s.highs.length > 0 ? Math.max(...s.highs) : s.at;
      const bottom = s.lows.length > 0 ? Math.min(...s.lows) : s.at;
      if (p <= top && p >= bottom) return;
      const open = start(s, p);
      const high = Math.max(open, p);
      const low = Math.min(open, p);
      emit({ open, close: p, high, low, volume: s.volume, srcFrom: s.from, srcTo: b.time });
      s.highs.push(high);
      s.lows.push(low);
      if (s.highs.length > n) {
        s.highs.shift();
        s.lows.shift();
      }
      s.at = p;
      s.volume = 0;
      s.from = b.time;
    },
    open: (s, last, emit, empty) => {
      if (!o.projection && !empty) return;
      const p = last.close;
      const open = start(s, p);
      emit({
        open,
        close: p,
        high: Math.max(open, p),
        low: Math.min(open, p),
        volume: s.volume,
        srcFrom: s.from,
        srcTo: last.time,
        ghost: true,
      });
    },
  };
}

export const lineBreak = (o: LineBreakOptions): Transform => incremental(() => lineBreakMachine(o));

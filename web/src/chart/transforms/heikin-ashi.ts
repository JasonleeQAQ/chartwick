import type { Transform } from '../data';

/** One averaged bar per source bar. */
export const heikinAshi: Transform = (src) => {
  let open = 0;
  let close = 0;
  return src.map((b, i) => {
    const c = (b.open + b.high + b.low + b.close) / 4;
    open = i === 0 ? (b.open + b.close) / 2 : (open + close) / 2;
    close = c;
    return {
      time: b.time,
      open,
      close,
      high: Math.max(b.high, open, close),
      low: Math.min(b.low, open, close),
      volume: b.volume,
      srcFrom: b.time,
      srcTo: b.time,
    };
  });
};

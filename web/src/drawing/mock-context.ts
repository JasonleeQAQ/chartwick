import type { Bar } from '../net/types';
import { estimate, type GeoCtx } from './context';

export const DAY = 86_400;
export const T0 = 1_700_006_400;

export const mockBars = (n = 100): Bar[] =>
  Array.from({ length: n }, (_, i) => {
    const base = 100 + i * 0.5 + (i % 7) - 3;
    return { time: T0 + i * DAY, open: base, high: base + 2, low: base - 2, close: base + 1, volume: 1000 + i };
  });

/** 1,000 × 500 px, 10 px per bar (bar 0 at x = 0), price 200 at the top and 0 at the bottom. For tests. */
export function mockCtx(over: Partial<GeoCtx> = {}): GeoCtx {
  const bars = over.bars ?? mockBars();
  const spacing = over.spacing ?? 10;
  const h = over.h ?? 500;
  const exact = (t: number): number => (t - T0) / DAY;
  return {
    w: 1000,
    h,
    theme: 'dark',
    textColor: '#d1d4dc',
    bgColor: '#131722',
    spacing,
    tick: 0.01,
    log: false,
    bars,
    x: (t) => Math.floor(exact(t) + 1e-6) * spacing,
    xf: (t) => exact(t) * spacing,
    y: (p) => h - (p / 200) * h,
    index: (t) => Math.floor(exact(t) + 1e-6),
    timeAt: (i) => T0 + i * DAY,
    t: (x) => T0 + Math.round(x / spacing) * DAY,
    tf: (x) => T0 + (x / spacing) * DAY,
    p: (y) => ((h - y) / h) * 200,
    price: (p) => p.toFixed(2),
    time: (t) => new Date(t * 1000).toISOString().slice(0, 10),
    active: false,
    measure: estimate,
    version: 0,
    ...over,
  };
}

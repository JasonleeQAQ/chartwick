/** Takes the noise of binary fractions off prices. */
export const round = (v: number): number => Math.round(v * 1e10) / 1e10;

const NICE = [1, 2, 2.5, 5, 10];

/** The next larger "round" size that is a whole number of ticks. */
export function niceStep(raw: number, tick: number): number {
  if (!(raw > tick)) return tick;
  const base = 10 ** Math.floor(Math.log10(raw));
  for (const n of NICE) {
    const v = n * base;
    const ticks = Math.round(v / tick);
    if (v >= raw * (1 - 1e-9) && Math.abs(ticks * tick - v) < tick * 1e-6) return round(ticks * tick);
  }
  return round(Math.ceil(raw / tick - 1e-9) * tick);
}

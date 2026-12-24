/**
 * Market profile: which time blocks traded at which price.
 *
 * Choices: a block marks every row its low–high touches. Point of control and value area
 * follow the same rule as volume, counted in blocks. The initial balance is the range of the
 * first blocks (one hour by default). Single prints are rows with one block that have rows with
 * more on both sides; those at the very top and bottom are tails and not marked. The rotation
 * factor adds +1 / −1 for each block whose high is above / below that of the block before, and
 * the same for the lows. A high or low is called poor when the row at the very end has two
 * blocks or more: a tail of one block would say that other traders turned the price away there.
 */
import { fullestRow, gridOf, priceRange, valueArea, type ProfileBar, type ProfileOptions } from './engine';

export interface TpoOptions extends ProfileOptions {
  /** Blocks in the initial balance; default 2 */
  balance?: number;
}

export interface TpoRow {
  low: number;
  high: number;
  /** Numbers of the blocks, ascending */
  blocks: number[];
  single: boolean;
}

export interface Tpo {
  rows: TpoRow[];
  low: number;
  high: number;
  step: number;
  /** Number of blocks, and of marks in all rows */
  blocks: number;
  total: number;
  max: number;
  pocRow: number;
  valRow: number;
  vahRow: number;
  poc: number;
  vah: number;
  val: number;
  balance: { high: number; low: number };
  open: number;
  close: number;
  rotation: number;
  from: number;
  to: number;
  /** Prices of the highest and lowest trade; `high` and `low` are the edges of their rows */
  top: number;
  bottom: number;
  /** Single prints that lie together, from the lowest up */
  singles: Array<{ low: number; high: number }>;
  /** Two or more blocks at the very end, so no tail: trade ended there without being turned away */
  poorHigh: boolean;
  poorLow: boolean;
}

/** `bars`: one per block, ascending. */
export function computeTpo(bars: readonly ProfileBar[], o: TpoOptions = {}): Tpo | null {
  if (bars.length === 0) return null;
  const range = priceRange(bars);
  const grid = gridOf(range.low, range.high, o);
  if (!grid) return null;
  const { low, step, count } = grid;
  const marks: number[][] = Array.from({ length: count }, () => []);
  let total = 0;
  let rotation = 0;
  bars.forEach((b, n) => {
    const first = Math.max(0, Math.min(count - 1, Math.floor((b.low - low) / step + 1e-9)));
    const last = Math.max(first, Math.min(count - 1, Math.ceil((b.high - low) / step - 1e-9) - 1));
    for (let i = first; i <= last; i++) marks[i].push(n);
    total += last - first + 1;
    const prev = bars[n - 1];
    if (prev) rotation += Math.sign(b.high - prev.high) + Math.sign(b.low - prev.low);
  });
  const counts = marks.map((m) => m.length);
  const poc = fullestRow(counts);
  const [lo, hi] = valueArea(counts, poc, total, o.valueArea ?? 70);
  const edge = (i: number): number => Math.round((low + i * step) * 1e10) / 1e10;
  const several = counts.map((c, i) => (c > 1 ? i : -1)).filter((i) => i >= 0);
  const bottom = several[0] ?? Infinity;
  const top = several.at(-1) ?? -Infinity;
  const ib = priceRange(bars.slice(0, Math.max(1, Math.round(o.balance ?? 2))));
  const rows: TpoRow[] = marks.map((blocks, i) => ({ low: edge(i), high: edge(i + 1), blocks, single: blocks.length === 1 && i > bottom && i < top }));
  const singles: Tpo['singles'] = [];
  rows.forEach((r, i) => {
    if (!r.single) return;
    if (rows[i - 1]?.single) singles[singles.length - 1].high = r.high;
    else singles.push({ low: r.low, high: r.high });
  });
  return {
    rows,
    low: edge(0),
    high: edge(count),
    step,
    blocks: bars.length,
    total,
    max: counts[poc],
    pocRow: poc,
    valRow: lo,
    vahRow: hi,
    poc: Math.round((low + (poc + 0.5) * step) * 1e10) / 1e10,
    vah: edge(hi + 1),
    val: edge(lo),
    balance: { high: ib.high, low: ib.low },
    open: bars[0].open,
    close: bars[bars.length - 1].close,
    rotation,
    from: bars[0].time,
    to: bars[bars.length - 1].time,
    top: range.high,
    bottom: range.low,
    singles,
    poorHigh: counts[count - 1] > 1,
    poorLow: counts[0] > 1,
  };
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
export const blockLetter = (n: number): string => LETTERS[n % LETTERS.length];

/** Joins bars into blocks of `minutes`, counted from the first bar. */
export function toBlocks(bars: readonly ProfileBar[], minutes: number): ProfileBar[] {
  const out: ProfileBar[] = [];
  const size = minutes * 60;
  let key = NaN;
  for (const b of bars) {
    const k = Math.floor((b.time - bars[0].time) / size);
    const last = out[out.length - 1];
    if (k !== key || !last) {
      out.push({ ...b });
      key = k;
      continue;
    }
    last.high = Math.max(last.high, b.high);
    last.low = Math.min(last.low, b.low);
    last.close = b.close;
    last.volume += b.volume;
  }
  return out;
}

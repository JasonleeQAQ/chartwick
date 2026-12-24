/**
 * Volume bought and sold at each price inside a bar.
 *
 * Choices: rows begin at whole multiples of the row size. An imbalance compares diagonally:
 * what was bought in a row against what was sold in the row below, and the other way round;
 * it is more than the percentage of it, so a side without any counterpart counts as one. A
 * stack is that many in a row or more. Where the source does not tell what was bought of a
 * small bar, see `directions`.
 *
 * `request.footprint` in scripts and the alerts on footprints count the same way; what all
 * three must give is in upstream/work/pine/testdata/footprint.json.
 */
import { Accumulator, fullestRow, gridOf, priceRange, valueArea, type ProfileBar } from './engine';

export interface FootprintOptions {
  rowSize: number;
  /** Per cent; default 300 */
  imbalance?: number;
  /** Rows in a stack; default 3 */
  stack?: number;
  valueArea?: number;
}

export interface FootprintRow {
  price: number;
  sold: number;
  bought: number;
  /** Which side outweighs its diagonal neighbour */
  buyImbalance: boolean;
  sellImbalance: boolean;
  /** Part of a stack of imbalances */
  stacked: boolean;
}

export interface Footprint {
  rows: FootprintRow[];
  step: number;
  bought: number;
  sold: number;
  /** Fullest single side, and fullest row */
  maxSide: number;
  max: number;
  pocRow: number;
  valRow: number;
  vahRow: number;
}

/**
 * Whether each small bar counts as bought: it closed above its open, not below it; where both
 * are the same, above the close before; where that is the same too, as the bar before did.
 */
export function directions(bars: readonly ProfileBar[]): boolean[] {
  let up = true;
  let last = NaN;
  return bars.map((b) => {
    if (b.close !== b.open) up = b.close > b.open;
    else if (b.close > last || b.close < last) up = b.close > last;
    last = b.close;
    return up;
  });
}

/**
 * The bars a footprint is made of, from fine to coarse: minutes for bars up to days, hours for
 * longer ones and where the minutes end. Nothing said for bars of an hour and less, without hours
 * inside: any size does there.
 */
export function insideSizes(seconds: number): readonly string[] | undefined {
  if (seconds <= 3600) return undefined;
  return seconds < 7 * 86400 ? ['1m', '1h', '4h', '1D'] : ['1h', '4h', '1D'];
}

/** `up`: the directions of the bars, where some before them were seen. */
export function computeFootprint(bars: readonly ProfileBar[], o: FootprintOptions, up: readonly boolean[] = directions(bars)): Footprint | null {
  if (bars.length === 0) return null;
  const range = priceRange(bars);
  const grid = gridOf(range.low, range.high, { rowSize: o.rowSize });
  if (!grid) return null;
  const acc = new Accumulator(grid);
  bars.forEach((b, i) => acc.add(b, up[i]));
  if (acc.total === 0) return null;
  return finishFootprint(
    Array.from({ length: grid.count }, (_, i) => ({
      price: Math.round((grid.low + i * grid.step) * 1e10) / 1e10,
      bought: acc.up[i],
      sold: acc.down[i],
    })),
    grid.step,
    o,
  );
}

/** From rows already counted, ascending by price and without holes. */
export function finishFootprint(
  counted: ReadonlyArray<{ price: number; bought: number; sold: number }>,
  step: number,
  o: Omit<FootprintOptions, 'rowSize'>,
): Footprint {
  const ratio = (o.imbalance ?? 300) / 100;
  const over = (a: number, b: number): boolean => a > b * ratio;
  const rows: FootprintRow[] = counted.map((r, i) => ({
    ...r,
    buyImbalance: i > 0 && over(r.bought, counted[i - 1].sold),
    sellImbalance: i < counted.length - 1 && over(r.sold, counted[i + 1].bought),
    stacked: false,
  }));
  const stack = Math.max(2, Math.round(o.stack ?? 3));
  for (const side of ['buyImbalance', 'sellImbalance'] as const) {
    let run = 0;
    for (let i = 0; i <= rows.length; i++) {
      if (i < rows.length && rows[i][side]) {
        run++;
        continue;
      }
      if (run >= stack) for (let k = i - run; k < i; k++) rows[k].stacked = true;
      run = 0;
    }
  }
  const sums = rows.map((r) => r.bought + r.sold);
  const bought = rows.reduce((s, r) => s + r.bought, 0);
  const sold = rows.reduce((s, r) => s + r.sold, 0);
  const poc = fullestRow(sums);
  const [lo, hi] = valueArea(sums, poc, bought + sold, o.valueArea ?? 70);
  return {
    rows,
    step,
    bought,
    sold,
    max: sums[poc] ?? 0,
    maxSide: rows.reduce((m, r) => Math.max(m, r.bought, r.sold), 0),
    pocRow: poc,
    valRow: lo,
    vahRow: hi,
  };
}

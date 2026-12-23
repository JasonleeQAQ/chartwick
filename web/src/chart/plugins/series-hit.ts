import { sourceValue } from '../../ui/options';
import { shortSymbol } from '../../core/format';
import type { ChartController } from '../controller';
import { MAIN } from '../panes';
import { HIT, type ChartPlugin } from '../plugins';
import type { PointerInfo } from '../pointer';

/** Distance in pixels from a point to a line given by its height at whole bars. */
export function lineDistance(
  logical: number,
  y: number,
  spacing: number,
  yAt: (i: number) => number | null,
): number {
  const i = Math.floor(logical);
  let best = Infinity;
  for (const k of [i - 1, i, i + 1]) {
    const a = yAt(k);
    const b = yAt(k + 1);
    if (a !== null) best = Math.min(best, Math.hypot((logical - k) * spacing, y - a));
    if (a === null || b === null) continue;
    const u = Math.max(0, Math.min(1, ((logical - k) * spacing * spacing + (y - a) * (b - a)) / (spacing ** 2 + (b - a) ** 2)));
    best = Math.min(best, Math.hypot((logical - k - u) * spacing, y - (a + u * (b - a))));
  }
  return best;
}

/** Knows when the pointer is on a bar or the line of the main series. */
export class SeriesHitPlugin implements ChartPlugin {
  readonly id = 'series-hit';

  attach(c: ChartController): () => void {
    const test = (p: PointerInfo): boolean => {
      if (p.pane !== MAIN || p.logical === null) return false;
      const spacing = c.lwc.timeScale().options().barSpacing;
      const y = (v: number): number | null => c.panes.priceToY(MAIN, v);
      const tolerance = p.touch ? 14 : 5;
      const source = c.typeOptions().source;
      if (typeof source === 'string' || c.type === 'hlc') {
        const at = (i: number): number | null => {
          const b = c.data.bars[i];
          return b ? y(sourceValue(b, (source as string) ?? 'close')) : null;
        };
        if (c.type !== 'columns') return lineDistance(p.logical, p.paneY, spacing, at) <= tolerance;
        const top = at(Math.round(p.logical));
        return top !== null && p.paneY >= top - 2;
      }
      const near = Math.max(0, Math.ceil(tolerance / spacing) - 1);
      const mid = Math.round(p.logical);
      for (let i = mid - near; i <= mid + near; i++) {
        const b = c.data.bars[i];
        if (!b) continue;
        const hi = y(b.high);
        const lo = y(b.low);
        if (hi === null || lo === null) continue;
        if (p.paneY >= Math.min(hi, lo) - tolerance && p.paneY <= Math.max(hi, lo) + tolerance) return true;
      }
      return false;
    };
    const off = [
      c.addHitTester({
        order: HIT.series,
        test: (p) =>
          test(p)
            ? { target: 'chart.series', title: shortSymbol(c.symbol), cursor: 'pointer', open: 'chart.settings' }
            : null,
      }),
    ];
    return () => off.forEach((f) => f());
  }
}

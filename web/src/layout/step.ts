import type { ChartController } from '../chart/controller';

type Shown = Pick<ChartController, 'symbol' | 'tf' | 'switchTo'>;
export interface Next {
  symbol?: string;
  tf?: string;
}

/**
 * Lets charts show something else. Gives the way back and forth again, or null when nothing changed. Both move only what this
 * changed, and only where it still stands: another device may have chosen something since.
 */
export function switchAll(list: readonly Shown[], next: Next): { undo(): void; redo(): void } | null {
  const seen = (c: Shown): Required<Next> => ({ symbol: c.symbol, tf: c.tf });
  const was = list.map(seen);
  list.forEach((c) => void c.switchTo(next));
  // Seconds of a share: it stays at the shortest interval it has.
  const now = list.map(seen);
  const turn = (from: Array<Required<Next>>, to: Array<Required<Next>>): void =>
    list.forEach((c, i) => {
      const back: Next = {};
      for (const k of ['symbol', 'tf'] as const) if (from[i][k] !== to[i][k] && c[k] === from[i][k]) back[k] = to[i][k];
      if (back.symbol !== undefined || back.tf !== undefined) void c.switchTo(back);
    });
  if (was.every((w, i) => w.symbol === now[i].symbol && w.tf === now[i].tf)) return null;
  return { undo: () => turn(now, was), redo: () => turn(was, now) };
}

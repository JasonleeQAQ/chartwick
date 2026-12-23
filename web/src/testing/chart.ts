import { vi } from 'vitest';
import { ChartController } from '../chart/controller';
import type { MarketApi } from '../chart/loader';
import type { ChartPlugin } from '../chart/plugins';
import '../chart/setup';
import type { ChartCellState } from '../chart/state';
import '../chart/types';
import { parseColor } from '../ui/color';

/** A whole chart without a browser and without a server, for tests under happy-dom. Not part of the app. */

export const never = () => () => undefined;

export const market: MarketApi = {
  bars: async (symbol, tf) => {
    const n = 300;
    const t = Array.from({ length: n }, (_, i) => 1_700_000_000 + i * 86_400);
    const c = t.map((_, i) => 100 + 10 * Math.sin(i / 9));
    return { symbol, tf, t, o: c, h: c.map((x) => x + 1), l: c.map((x) => x - 1), c, v: t.map(() => 5), more: false } as never;
  },
  info: async (symbol) => ({ symbol, timezone: 'America/New_York', decimals: 2, tick: 0.01, kind: 'stock' }) as never,
  subscribe: () => undefined,
  unsubscribe: () => undefined,
  onBar: never,
  onResumed: never,
};

export function stubBrowser(): void {
  vi.stubGlobal('fetch', () => new Promise(() => undefined));
  // A canvas that takes everything: what is drawn is for the browser tests.
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (o, k) => (k === 'measureText' ? () => ({ width: 10, actualBoundingBoxAscent: 5, actualBoundingBoxDescent: 2 }) : k === 'createLinearGradient' ? () => ({ addColorStop: () => undefined }) : k === 'getImageData' ? () => ({ data: [0, 0, 0, 255] }) : (o[k as string] ?? (() => undefined))),
    set: (o, k, v) => ((o[k as string] = v), true),
  });
  // No spies: they would remember every canvas.
  HTMLCanvasElement.prototype.getContext = (() => ctx) as never;
  // As a browser answers; what is no colour makes the chart library throw.
  const computed = window.getComputedStyle.bind(window);
  window.getComputedStyle = (el, pseudo) => {
    const style = computed(el, pseudo);
    const c = parseColor((el as HTMLElement).style.color);
    return new Proxy(style, { get: (o, k) => (k === 'color' ? (c ? `rgba(${c.r}, ${c.g}, ${c.b}, ${c.a})` : '') : (Reflect.get(o, k) as unknown)) });
  };
}

export async function makeChart(state: ChartCellState, plugins: ChartPlugin[]): Promise<ChartController> {
  const host = document.createElement('div');
  document.body.append(host);
  const c = new ChartController(host, state, { api: market, theme: 'dark', plugins });
  await c.start();
  return c;
}

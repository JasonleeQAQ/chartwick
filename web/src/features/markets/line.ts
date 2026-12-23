import { getBars, request } from '../../net/api';
import { svg } from '../../panels/details/svg';

const DAYS = 63;
const KEPT = 5 * 60_000;
const lines = new Map<string, { at: number; line: Promise<number[] | null> }>();

/** What the server has kept of a stock, else the bars of its chart */
async function read(symbol: string): Promise<number[] | null> {
  const kept = symbol.startsWith('US:') ? await request<{ closes: number[] }>(`/api/markets/line?symbol=${encodeURIComponent(symbol)}`).catch(() => null) : null;
  const closes = kept?.closes ?? (await getBars(symbol, '1D', { limit: DAYS }).then((r) => r.c, () => null));
  return closes && closes.length > 1 ? closes : null;
}

/** The closes of three months, null when there are none */
export function askLine(symbol: string): Promise<number[] | null> {
  const had = lines.get(symbol);
  if (had && Date.now() - had.at < KEPT) return had.line;
  const line = read(symbol);
  lines.set(symbol, { at: Date.now(), line });
  return line;
}

/** Points of a line that fills w by h, the first close at the left */
export function pointsOf(closes: readonly number[], w: number, h: number): string {
  const [low, high] = [Math.min(...closes), Math.max(...closes)];
  const y = (v: number): number => (high > low ? h - 1 - ((v - low) / (high - low)) * (h - 2) : h / 2);
  return closes.map((v, i) => `${((i * w) / (closes.length - 1)).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
}

export function drawLine(closes: readonly number[], w: number, h: number): SVGElement {
  const up = closes[closes.length - 1] >= closes[0];
  return svg('svg', { viewBox: `0 0 ${w} ${h}`, width: String(w), height: String(h), class: `mk-line ${up ? 'up' : 'down'}`, 'aria-hidden': 'true' }, svg('polyline', { points: pointsOf(closes, w, h) }));
}

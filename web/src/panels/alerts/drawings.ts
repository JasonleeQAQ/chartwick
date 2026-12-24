import type { ChartController } from '../../chart/controller';
import { MAIN } from '../../chart/panes';
import { activeLevels, type Levels } from '../../drawing/levels';
import type { GeoCtx } from '../../drawing/context';
import type { Drawing } from '../../drawing/model';
import type { Emitter } from '../../core/events';
import { styleOf, tool } from '../../drawing/registry';
import './editor-messages';
import type { AlertDrawing } from '../../net/types';

/** What an alert needs to know of a drawing. */
export interface DrawingLike {
  id: string;
  tool: string;
  pane: string;
  points: Array<{ t: number; p: number }>;
  style: Record<string, unknown>;
  data?: Record<string, unknown>;
  mod?: number;
}

/** The chart plugin `drawings`, as far as alerts use it. */
interface DrawingPlugin {
  readonly id: string;
  attach(c: ChartController): void | (() => void);
  get(id: string): DrawingLike | undefined;
  readonly selected: readonly string[];
  /** Id of the document it is stored in, by which the server follows its edits */
  docOf(d: DrawingLike): string;
  context(pane?: string): GeoCtx | null;
  /** Those that are seen in a pane */
  drawings(pane: string): readonly DrawingLike[];
  update(ids: readonly string[], label: string, fn: (d: Drawing) => Drawing | null): void;
  readonly events: Emitter<{ changed: void }>;
}

export const drawingsOf = (c: ChartController | null): DrawingPlugin | undefined => c?.plugin<DrawingPlugin>('drawings');

/** Same tools and shapes as `toolShapes` in server/internal/alerts/drawing.go. */
const SHAPES: Record<string, { shape: NonNullable<AlertDrawing['shape']>; points: number; left?: boolean; right?: boolean }> = {
  hline: { shape: 'level', points: 1, left: true, right: true },
  hray: { shape: 'level', points: 1, right: true },
  cross: { shape: 'level', points: 1, left: true, right: true },
  trendline: { shape: 'line', points: 2 },
  infoline: { shape: 'line', points: 2 },
  angle: { shape: 'line', points: 2 },
  arrow: { shape: 'line', points: 2 },
  ray: { shape: 'line', points: 2, right: true },
  extended: { shape: 'line', points: 2, left: true, right: true },
  channel: { shape: 'channel', points: 3 },
  rectangle: { shape: 'box', points: 2 },
  fib: { shape: 'levels', points: 2 },
  fibext: { shape: 'levels', points: 3 },
  vline: { shape: 'time', points: 1 },
  avwap: { shape: 'vwap', points: 1 },
  long: { shape: 'plan', points: 3 },
  short: { shape: 'plan', points: 3 },
};

/** Shapes with prices between their points: where those are depends on the scale. */
const SPACED = ['levels', 'line', 'channel', 'box'];
/** Whether it is the line itself that is another one on a logarithmic scale */
export const slopes = (d: AlertDrawing): boolean => d.shape === 'line' || d.shape === 'channel';
export const onLogScale = (c: ChartController | null): boolean => drawingsOf(c)?.context()?.log === true;

const flag = (v: unknown, dflt = false): boolean => (typeof v === 'boolean' ? v : dflt);

/** What is written at the levels a Fibonacci drawing shows */
function levelTexts(d: DrawingLike): Pick<AlertDrawing, 'texts'> {
  const written = d.data?.texts;
  if (!written || typeof written !== 'object') return {};
  const { levels = {} } = styleOf<{ levels?: Levels }>(d as Drawing);
  const texts = Object.entries(levels).flatMap(([id, l]) => {
    const text = (written as Record<string, unknown>)[id];
    return l.on && typeof text === 'string' && text.trim() ? [{ v: l.v, text: text.trim() }] : [];
  });
  return texts.length ? { texts } : {};
}

/** A drawing as the right side of an alert; null for tools without a price to cross, and in other panes. */
export function drawingSource(d: DrawingLike, docId?: string, log = false): AlertDrawing | null {
  const s = SHAPES[d.tool];
  if (!s || (d.pane !== MAIN && s.shape !== 'time') || d.points.length < s.points) return null;
  return {
    ...(docId ? { docId } : {}),
    id: d.id,
    ...(d.mod ? { mod: d.mod } : {}),
    tool: d.tool,
    shape: s.shape,
    points: d.points.slice(0, s.points).map(({ t, p }) => ({ t, p })),
    extendLeft: flag(d.style.extendL, s.left),
    extendRight: flag(d.style.extendR, s.right),
    ...(flag(d.style.reverse) ? { reverse: true } : {}),
    ...(s.shape === 'levels' ? { level: 0.618, ...(flag(d.style.logLevels) ? { logLevels: true } : {}), ...levelTexts(d) } : {}),
    ...(log && SPACED.includes(s.shape) ? { logScale: true } : {}),
    ...(s.shape === 'vwap' ? { source: typeof d.style.source === 'string' ? d.style.source : 'hlc3', ...(d.style.bandMode === 'percent' ? { percent: true } : {}) } : {}),
  };
}

/** Lines and channels go on beyond their first or second point, and the second may be the earlier one. A box has sides. */
export const backwards = (d: AlertDrawing): boolean => d.points.length > 1 && d.points[1].t < d.points[0].t && (d.shape === 'line' || d.shape === 'channel');

/** When a drawing that ends before `now` ends, Unix seconds; null for one that still has a price. As `over` in server/internal/alerts/drawing.go. */
export function endOf(d: AlertDrawing | undefined, now: number): number | null {
  if (!d || d.points.length < 2 || d.shape === 'level' || d.shape === 'levels' || d.shape === 'time' || d.shape === 'plan') return null;
  const [a, b] = d.points;
  if (backwards(d) ? d.extendLeft : d.extendRight) return null;
  const end = Math.max(a.t, b.t);
  return end < now ? end : null;
}

/** A drawing on a chart that an alert can wait for, by its id: not a vertical line in the past. */
export function findDrawing(c: ChartController | null, id: string): AlertDrawing | null {
  const m = c?.plugin<DrawingPlugin>('drawings');
  const d = m?.get?.(id);
  const s = m && d ? drawingSource(d, m.docOf(d), m.context()?.log) : null;
  return s?.shape === 'time' && s.points[0].t <= Date.now() / 1000 ? null : s;
}

/** Is it on the chart, with an end of its own that can go on? */
export function canExtend(c: ChartController | null, id: string | undefined): boolean {
  const d = id ? (drawingsOf(c)?.get?.(id) as Drawing | undefined) : undefined;
  return d !== undefined && !d.locked && 'extendR' in styleOf(d);
}

/** Extends a line on the chart to the right, as a step that can be undone; gives it as it is then. */
export function extendRight(c: ChartController | null, was: AlertDrawing): AlertDrawing | null {
  const m = drawingsOf(c);
  if (!m || !was.id || !canExtend(c, was.id)) return null;
  // Not as a change of its style by hand, which the next drawings would take over.
  m.update([was.id], 'alert.f.extend', (d) => ({ ...d, style: { ...d.style, [backwards(was) ? 'extendL' : 'extendR']: true } }));
  return asDrawnNow(c, was);
}

/** A drawing an alert waits at, as it is on the chart now; null where it is not on it. */
export function asDrawnNow(c: ChartController | null, was: AlertDrawing): AlertDrawing | null {
  const m = drawingsOf(c);
  const d = was.id ? m?.get(was.id) : undefined;
  if (!m || !d) return null;
  if (was.mod && (d.mod ?? 0) < was.mod) return was; // this page is the one that is behind
  const now = drawingSource(d, m.docOf(d));
  if (!now || now.shape !== was.shape) return null;
  // Which edge, level or band it waits for, and on which scale, is the alert's own.
  const k = was.band && vwapBands(c, was).find((b) => b.id === was.band)?.k;
  const own = { edge: was.edge, level: was.level, levels: was.levels && shownLevels(c, was), logScale: was.logScale || undefined, band: was.band, bandSize: k || was.bandSize };
  return Object.assign(now, Object.fromEntries(Object.entries(own).filter(([, v]) => v !== undefined)));
}

/** Tells when drawings of a chart have changed, here or on another device. */
export const watchDrawings = (c: ChartController | null, fn: () => void): (() => void) => drawingsOf(c)?.events.on('changed', fn) ?? (() => undefined);

/** Prices of a drawing that can each have an alert of their own. */
export function drawingPrices(c: ChartController, id: string): Array<{ name: string; price: number }> {
  const m = c.plugin<DrawingPlugin>('drawings');
  const d = m?.get?.(id) as Drawing | undefined;
  const ctx = d && d.pane === MAIN && m?.context();
  return d && ctx ? (tool(d.tool)?.levels?.(d, ctx) ?? []).map((l) => ({ ...l, price: c.roundToTick(l.price) })) : [];
}

/** The one selected drawing, if an alert can be made on it. */
export function selectedDrawing(c: ChartController | null): AlertDrawing | null {
  const ids = c?.plugin<DrawingPlugin>('drawings')?.selected ?? [];
  return ids.length === 1 ? findDrawing(c, ids[0]) : null;
}

/** Ratios offered for a Fibonacci drawing: the ones it shows, else the usual ones. */
export function fibLevels(c: ChartController | null, d: AlertDrawing): number[] {
  const own = d.id ? c?.plugin<DrawingPlugin>('drawings')?.get?.(d.id) : undefined;
  const levels = own ? activeLevels(styleOf<{ levels?: Levels }>(own as Drawing).levels ?? {}).map((l) => l.v) : [];
  const all = levels.length > 0 ? levels : [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.272, 1.618];
  return [...new Set(d.level === undefined ? all : [...all, d.level])].sort((a, b) => a - b);
}

/** Those it shows now, for an alert on any of them; those the alert has while the drawing is not on this chart */
export function shownLevels(c: ChartController | null, d: AlertDrawing): number[] {
  if (d.levels?.length && !(d.id && c?.plugin<DrawingPlugin>('drawings')?.get?.(d.id))) return d.levels;
  return fibLevels(c, { ...d, level: undefined }).slice(0, MOST_LEVELS);
}

/** As `maxLevels` in server/internal/alerts/fib.go */
const MOST_LEVELS = 32;

/** Bands of an anchored VWAP that can be waited for: those it shows, and the one it waits for already. */
export function vwapBands(c: ChartController | null, d: AlertDrawing): Array<{ id: string; k: number }> {
  const own = d.id ? c?.plugin<DrawingPlugin>('drawings')?.get?.(d.id) : undefined;
  const all = own ? styleOf<{ bands?: Record<string, { on: boolean; k: number }> }>(own as Drawing).bands : undefined;
  const out = Object.entries(all ?? {}).filter(([, b]) => b.on && b.k > 0).map(([id, b]) => ({ id, k: b.k }));
  return d.band && !out.some((b) => b.id === d.band) ? [...out, { id: d.band, k: d.bandSize ?? 1 }] : out;
}

export const twoSided = (d: AlertDrawing | undefined): boolean => (d?.shape === 'channel' || d?.shape === 'box' || (d?.shape === 'vwap' && d.band !== undefined)) && !d.edge;
/** It needs no bars to know where it is. */
export const isFlat = (d: AlertDrawing): boolean => d.shape !== 'line' && d.shape !== 'channel' && d.shape !== 'box' && d.shape !== 'vwap';

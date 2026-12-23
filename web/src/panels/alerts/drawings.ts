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
  long: { shape: 'plan', points: 3 },
  short: { shape: 'plan', points: 3 },
};

const flag = (v: unknown, dflt = false): boolean => (typeof v === 'boolean' ? v : dflt);

/** A drawing as the right side of an alert; null for tools without a price to cross, and in other panes. */
export function drawingSource(d: DrawingLike, docId?: string): AlertDrawing | null {
  const s = SHAPES[d.tool];
  if (!s || (d.pane !== MAIN && s.shape !== 'time') || d.points.length < s.points) return null;
  return {
    ...(docId ? { docId } : {}),
    id: d.id,
    tool: d.tool,
    shape: s.shape,
    points: d.points.slice(0, s.points).map(({ t, p }) => ({ t, p })),
    extendLeft: flag(d.style.extendL, s.left),
    extendRight: flag(d.style.extendR, s.right),
    ...(flag(d.style.reverse) ? { reverse: true } : {}),
    ...(s.shape === 'levels' ? { level: 0.618 } : {}),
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
  const s = m && d ? drawingSource(d, m.docOf(d)) : null;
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
  const d = m.get(was.id);
  const now = d && drawingSource(d, m.docOf(d));
  // Which edge or level it waits for is the alert's own.
  return now ? { ...now, ...(was.edge ? { edge: was.edge } : {}), ...(was.level === undefined ? {} : { level: was.level }) } : null;
}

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

export const twoSided = (d: AlertDrawing | undefined): boolean => (d?.shape === 'channel' || d?.shape === 'box') && !d.edge;
/** It needs no bars to know where it is. */
export const isFlat = (d: AlertDrawing): boolean => d.shape !== 'line' && d.shape !== 'channel' && d.shape !== 'box';

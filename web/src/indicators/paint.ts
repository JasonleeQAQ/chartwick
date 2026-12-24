import type { FillResult, IndicatorRunResult, LineObject } from '../net/types';
import { drawBox } from './draw/boxes';
import { drawBackground, drawFill } from './draw/fills';
import { drawLabel } from './draw/labels';
import { drawLineFill, drawLineObject, drawPolyline } from './draw/lines';
import { drawShapes } from './draw/shapes';
import type { Place } from './draw/place';
import { drawTable, seenTables } from './draw/table';
import type { LayerPaint } from './layer';

/** Colours of the background, then areas: what lies under the bars. */
export const paintBack: LayerPaint = (s, p, res) => {
  for (const b of res.bgcolors ?? []) drawBackground(s, p, res, b);
  for (const f of res.fills ?? []) drawFill(s, p, res, f);
};

/** Ends moved by bars (`dx`) lie outside the data, where times say nothing. */
const lineSeen = (p: Place, l: LineObject): boolean => Boolean((l.extend && l.extend !== 'none') || l.dx1 || l.dx2) || p.inSight(l.t1, l.t2);

/** Marks and drawing objects, in the order scripts expect: later kinds cover earlier ones. */
export const paintFront: LayerPaint = (s, p, res, tips) => {
  for (const f of res.linefills ?? []) if (lineSeen(p, f.a) || lineSeen(p, f.b) || p.inSight(Math.min(f.a.t1, f.a.t2), Math.max(f.b.t1, f.b.t2))) drawLineFill(s, p, f);
  for (const b of res.boxes ?? []) if ((b.extend && b.extend !== 'none') || b.dx1 || b.dx2 || p.inSight(b.t1, b.t2)) drawBox(s, p, b, tips);
  for (const l of res.lines ?? []) if (lineSeen(p, l)) drawLineObject(s, p, l);
  for (const l of res.polylines ?? []) drawPolyline(s, p, l);
  const seen = res.t.slice(p.from, p.to);
  if (seen.length > 0) for (const x of res.shapes ?? []) drawShapes(s, p, x, seen);
  for (const l of res.labels ?? []) if (l.dx || p.inSight(l.t, l.t)) drawLabel(s, p, l, tips);
};

export const paintTables: LayerPaint = (s, _p, res, tips) => {
  for (const t of seenTables(res.tables)) drawTable(s, t, tips);
};

export const hasBack = (r: IndicatorRunResult): boolean => Boolean(r.bgcolors?.length || r.fills?.length);
export const hasFront = (r: IndicatorRunResult): boolean =>
  Boolean(r.linefills?.length || r.boxes?.length || r.lines?.length || r.polylines?.length || r.shapes?.length || r.labels?.length);

/** The parts of a script in a pane of its own that are drawn there (`false`), or by force on the bars (`true`). */
export function split(res: IndicatorRunResult, onBars: boolean): IndicatorRunResult {
  const byForce = <T extends { forceOverlay?: boolean }>(l: T[] | undefined): T[] | undefined => l?.filter((x) => Boolean(x.forceOverlay) === onBars);
  const byPlace = <T extends { overlay?: boolean }>(l: T[] | undefined): T[] | undefined => l?.filter((x) => Boolean(x.overlay) === onBars);
  const plotOnBars = (i: number): boolean => Boolean(res.plots.find((p) => p.index === i)?.forceOverlay);
  const fillOnBars = (f: FillResult): boolean => !f.levels && plotOnBars(f.a) && plotOnBars(f.b);
  return {
    ...res,
    hlines: onBars ? undefined : res.hlines,
    fills: res.fills?.filter((f) => fillOnBars(f) === onBars),
    bgcolors: byForce(res.bgcolors),
    shapes: byForce(res.shapes),
    lines: byPlace(res.lines),
    labels: byPlace(res.labels),
    boxes: byPlace(res.boxes),
    tables: byPlace(res.tables),
    linefills: byPlace(res.linefills),
    polylines: byPlace(res.polylines),
  };
}

import { boundsOf, clipLine, distToSegment, inPolygon, rotate, type Pt } from './geometry';
import { layoutText, type Measure, type Shape } from './shapes';

export interface ShapeHit {
  /** Pixels from the pointer to what was hit; 0 inside a fill or a text */
  dist: number;
  part?: string;
  /** Only the filling was hit, not an outline */
  fill?: boolean;
}

/** Pixels around a line that still count. */
export const TOLERANCE = 5;
export const TOUCH_TOLERANCE = 14;

const inBox = (p: Pt, a: Pt, b: Pt): boolean => p.x >= Math.min(a.x, b.x) && p.x <= Math.max(a.x, b.x) && p.y >= Math.min(a.y, b.y) && p.y <= Math.max(a.y, b.y);

function hitShape(s: Shape, p: Pt, tol: number, w: number, h: number, measure: Measure): ShapeHit | null {
  const { part } = s;
  switch (s.k) {
    case 'line': {
      const cut = clipLine(s.a, s.b, s.extA ?? false, s.extB ?? false, w, h);
      if (!cut) return null;
      const d = distToSegment(p, cut[0], cut[1]);
      return d <= tol + s.stroke.width / 2 ? { dist: d, part } : null;
    }
    case 'poly': {
      const { pts } = s;
      const b = boundsOf(pts);
      const reach = tol + (s.stroke?.width ?? 0) / 2;
      if (p.x < b.x0 - reach || p.x > b.x1 + reach || p.y < b.y0 - reach || p.y > b.y1 + reach) return null;
      if (s.stroke) {
        let best = Infinity;
        const n = s.closed ? pts.length : pts.length - 1;
        for (let i = 0; i < n; i++) best = Math.min(best, distToSegment(p, pts[i], pts[(i + 1) % pts.length]));
        if (best <= reach) return { dist: best, part };
      }
      return s.fill && inPolygon(p, pts) ? { dist: 0, part, fill: true } : null;
    }
    case 'text': {
      if (!s.text && !s.bg) return null;
      const box = layoutText(s, measure);
      const q = s.angle ? rotate(p, s, -s.angle) : p;
      const slack = tol > TOLERANCE ? 6 : 1;
      return q.x >= box.x - slack && q.x <= box.x + box.w + slack && q.y >= box.y - slack && q.y <= box.y + box.h + slack
        ? { dist: 0, part }
        : null;
    }
    case 'area':
      return inBox(p, s.a, s.b) && s.inside(p) ? { dist: 0, part, fill: true } : null;
    case 'image': {
      return inBox(p, s.a, s.b) ? { dist: 0, part } : null;
    }
    case 'glyph': {
      const r = s.size / 2 + (tol > TOLERANCE ? 6 : 1);
      return Math.abs(p.x - s.x) <= r && Math.abs(p.y - s.y) <= r ? { dist: 0, part } : null;
    }
  }
}

/** The best hit: outlines and texts before fillings, nearer before farther. */
export function hitShapes(
  shapes: readonly Shape[],
  p: Pt,
  o: { w: number; h: number; measure: Measure; tolerance?: number },
): ShapeHit | null {
  const tol = o.tolerance ?? TOLERANCE;
  let best: ShapeHit | null = null;
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i];
    if (s.hit === false) continue;
    const hit = hitShape(s, p, tol, o.w, o.h, o.measure);
    if (!hit) continue;
    if (!best || (best.fill && !hit.fill) || (best.fill === hit.fill && hit.dist < best.dist)) best = hit;
  }
  return best;
}

/** Does any part of the shapes lie in the rectangle a–b? For the lasso. */
export function touchesRect(shapes: readonly Shape[], a: Pt, b: Pt, o: { w: number; h: number; measure: Measure }): boolean {
  const [x0, x1] = a.x < b.x ? [a.x, b.x] : [b.x, a.x];
  const [y0, y1] = a.y < b.y ? [a.y, b.y] : [b.y, a.y];
  // A segment meets the rectangle when clipping leaves something of it.
  const seg = (p: Pt, q: Pt, extA = false, extB = false): boolean =>
    clipLine({ x: p.x - x0, y: p.y - y0 }, { x: q.x - x0, y: q.y - y0 }, extA, extB, x1 - x0, y1 - y0, 0) !== null;
  return shapes.some((s) => {
    if (s.hit === false) return false;
    switch (s.k) {
      case 'line':
        return seg(s.a, s.b, s.extA, s.extB);
      case 'poly':
        return (
          s.pts.some((p, i) => i > 0 && seg(s.pts[i - 1], p)) ||
          (s.closed === true && s.pts.length > 2 && seg(s.pts[s.pts.length - 1], s.pts[0])) ||
          (s.fill !== undefined && inPolygon({ x: x0, y: y0 }, s.pts))
        );
      case 'text': {
        const box = layoutText(s, o.measure);
        return box.x <= x1 && box.x + box.w >= x0 && box.y <= y1 && box.y + box.h >= y0;
      }
      case 'image':
      case 'area':
        return Math.min(s.a.x, s.b.x) <= x1 && Math.max(s.a.x, s.b.x) >= x0 && Math.min(s.a.y, s.b.y) <= y1 && Math.max(s.a.y, s.b.y) >= y0;
      case 'glyph':
        return s.x >= x0 - s.size / 2 && s.x <= x1 + s.size / 2 && s.y >= y0 - s.size / 2 && s.y <= y1 + s.size / 2;
    }
  });
}

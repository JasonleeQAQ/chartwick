/** Plain 2-D geometry in screen space (CSS pixels, y down). */
export interface Pt {
  x: number;
  y: number;
}

export const pt = (x: number, y: number): Pt => ({ x, y });
export const add = (a: Pt, b: Pt): Pt => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y });
export const mul = (a: Pt, k: number): Pt => ({ x: a.x * k, y: a.y * k });
export const lerp = (a: Pt, b: Pt, k: number): Pt => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });
export const mid = (a: Pt, b: Pt): Pt => lerp(a, b, 0.5);
export const dist = (a: Pt, b: Pt): number => Math.hypot(a.x - b.x, a.y - b.y);
export const finite = (p: Pt): boolean => Number.isFinite(p.x) && Number.isFinite(p.y);

export function rotate(p: Pt, c: Pt, rad: number): Pt {
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  return { x: c.x + dx * cos - dy * sin, y: c.y + dx * sin + dy * cos };
}

/** Unit normal of a→b; for a zero-length segment straight up. */
export function normal(a: Pt, b: Pt): Pt {
  const len = dist(a, b);
  return len === 0 ? { x: 0, y: -1 } : { x: -(b.y - a.y) / len, y: (b.x - a.x) / len };
}

/**
 * The part of the segment a–b inside the pane (plus a margin). Extended ends go on
 * to the edge. Null when nothing of it is inside.
 */
export function clipLine(
  a: Pt,
  b: Pt,
  extA: boolean,
  extB: boolean,
  w: number,
  h: number,
  margin = 40,
): [Pt, Pt] | null {
  if (!finite(a) || !finite(b)) return null;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let lo = extA ? -Infinity : 0;
  let hi = extB ? Infinity : 1;
  if (dx === 0 && dy === 0) lo = hi = 0;
  const edge = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) lo = Math.max(lo, r);
    else hi = Math.min(hi, r);
    return true;
  };
  const inside =
    edge(-dx, a.x + margin) && edge(dx, w + margin - a.x) && edge(-dy, a.y + margin) && edge(dy, h + margin - a.y);
  if (!inside || lo > hi || !Number.isFinite(lo) || !Number.isFinite(hi)) return null;
  const at = (k: number): Pt => (k === 0 ? a : k === 1 ? b : { x: a.x + dx * k, y: a.y + dy * k });
  return [at(lo), at(hi)];
}

/** Sutherland–Hodgman against the pane, so that huge fills stay cheap and exact. */
export function clipPolygon(pts: readonly Pt[], w: number, h: number, margin = 40): Pt[] {
  let out = pts.slice();
  const cut = (inside: (p: Pt) => boolean, cross: (a: Pt, b: Pt) => Pt): void => {
    const src = out;
    out = [];
    for (let i = 0; i < src.length; i++) {
      const a = src[(i + src.length - 1) % src.length];
      const b = src[i];
      if (inside(b)) {
        if (!inside(a)) out.push(cross(a, b));
        out.push(b);
      } else if (inside(a)) out.push(cross(a, b));
    }
  };
  const atX = (x: number) => (a: Pt, b: Pt): Pt => ({ x, y: a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x) });
  const atY = (y: number) => (a: Pt, b: Pt): Pt => ({ x: a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y), y });
  cut((p) => p.x >= -margin, atX(-margin));
  cut((p) => p.x <= w + margin, atX(w + margin));
  cut((p) => p.y >= -margin, atY(-margin));
  cut((p) => p.y <= h + margin, atY(h + margin));
  return out;
}

export function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const k = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - a.x - k * dx, p.y - a.y - k * dy);
}

/** Signed distance of p from the endless line through a and b. */
export function offsetFromLine(p: Pt, a: Pt, b: Pt): number {
  const n = normal(a, b);
  return (p.x - a.x) * n.x + (p.y - a.y) * n.y;
}

export function inPolygon(p: Pt, pts: readonly Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i];
    const b = pts[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function boundsOf(pts: readonly Pt[]): { x0: number; y0: number; x1: number; y1: number } {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of pts) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  return { x0, y0, x1, y1 };
}

/** Crossing point of the endless lines a–b and c–d; null when parallel. */
export function crossing(a: Pt, b: Pt, c: Pt, d: Pt): Pt | null {
  const den = (b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x);
  if (Math.abs(den) < 1e-9) return null;
  const k = ((c.x - a.x) * (d.y - c.y) - (c.y - a.y) * (d.x - c.x)) / den;
  return lerp(a, b, k);
}

// --- Curves become polylines fine enough to look smooth -------------------------

const steps = (length: number): number => Math.max(8, Math.min(240, Math.ceil(length / 4)));

/** Ellipse or a part of it; angles in radians, clockwise on screen, 0 = to the right. */
export function ellipsePts(c: Pt, rx: number, ry: number, rot = 0, from = 0, to = 2 * Math.PI): Pt[] {
  const n = steps(Math.abs(to - from) * Math.max(Math.abs(rx), Math.abs(ry)));
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const out: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const a = from + ((to - from) * i) / n;
    const x = rx * Math.cos(a);
    const y = ry * Math.sin(a);
    out.push({ x: c.x + x * cos - y * sin, y: c.y + x * sin + y * cos });
  }
  return out;
}

export function quadPts(a: Pt, c: Pt, b: Pt, to = 1): Pt[] {
  const n = steps(dist(a, c) + dist(c, b));
  return Array.from({ length: n + 1 }, (_, i) => {
    const k = (to * i) / n;
    const m = 1 - k;
    return { x: m * m * a.x + 2 * m * k * c.x + k * k * b.x, y: m * m * a.y + 2 * m * k * c.y + k * k * b.y };
  });
}

export function cubicPts(a: Pt, c1: Pt, c2: Pt, b: Pt): Pt[] {
  const n = steps(dist(a, c1) + dist(c1, c2) + dist(c2, b));
  return Array.from({ length: n + 1 }, (_, i) => {
    const k = i / n;
    const m = 1 - k;
    const [q0, q1, q2, q3] = [m * m * m, 3 * m * m * k, 3 * m * k * k, k * k * k];
    return {
      x: q0 * a.x + q1 * c1.x + q2 * c2.x + q3 * b.x,
      y: q0 * a.y + q1 * c1.y + q2 * c2.y + q3 * b.y,
    };
  });
}

/** Control point that makes a quadratic curve pass through `through` at its middle. */
export const controlThrough = (a: Pt, through: Pt, b: Pt): Pt => ({
  x: 2 * through.x - (a.x + b.x) / 2,
  y: 2 * through.y - (a.y + b.y) / 2,
});

/** Smooth line through all points (centripetal enough for hand-drawn strokes). */
export function smoothPts(pts: readonly Pt[]): Pt[] {
  if (pts.length < 3) return pts.slice();
  const out: Pt[] = [pts[0]];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i];
    const [p1, p2] = [pts[i], pts[i + 1]];
    const p3 = pts[i + 2] ?? p2;
    const n = Math.max(1, Math.min(12, Math.ceil(dist(p1, p2) / 4)));
    for (let k = 1; k <= n; k++) {
      const s = k / n;
      const s2 = s * s;
      const s3 = s2 * s;
      const f = (a: number, b: number, c: number, d: number): number =>
        0.5 * (2 * b + (c - a) * s + (2 * a - 5 * b + 4 * c - d) * s2 + (3 * b - a - 3 * c + d) * s3);
      out.push({ x: f(p0.x, p1.x, p2.x, p3.x), y: f(p0.y, p1.y, p2.y, p3.y) });
    }
  }
  return out;
}

/** Douglas–Peucker: indices of the points worth keeping. */
export function simplify(pts: readonly Pt[], tolerance: number): number[] {
  if (pts.length < 3) return pts.map((_, i) => i);
  const keep = new Set([0, pts.length - 1]);
  const stack: Array<[number, number]> = [[0, pts.length - 1]];
  while (stack.length > 0) {
    const [a, b] = stack.pop() as [number, number];
    let far = -1;
    let max = tolerance;
    for (let i = a + 1; i < b; i++) {
      const d = distToSegment(pts[i], pts[a], pts[b]);
      if (d > max) [far, max] = [i, d];
    }
    if (far < 0) continue;
    keep.add(far);
    stack.push([a, far], [far, b]);
  }
  return Array.from(keep).sort((x, y) => x - y);
}

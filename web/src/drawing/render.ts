import { withAlpha } from '../ui/color';
import { clipLine, clipPolygon, dist, type Pt } from './geometry';
import { pictures } from './pictures';
import { fontOf, layoutText, lineHeight, type AreaShape, type Cap, type GlyphShape, type ImageShape, type LineShape, type Measure, type Oval, type PolyShape, type Shape, type Stroke, type TextShape } from './shapes';

export interface Surface {
  ctx: CanvasRenderingContext2D;
  /** CSS pixels */
  w: number;
  h: number;
  /** Device pixels per CSS pixel */
  hpr: number;
  vpr: number;
  measure: Measure;
}

const EPS = 0.01;
/** How far fillings go on beyond the pane */
const EDGE = 10;
/** Greater ellipses are drawn by their points: they can be cut off outside the pane. */
const OVAL_MAX = 500;
const isStraight = (a: Pt, b: Pt): boolean => Math.abs(a.x - b.x) < EPS || Math.abs(a.y - b.y) < EPS;

export const strokeWidth = (s: Stroke, ratio: number): number => Math.max(1, Math.round(s.width * ratio));

/** Dash pattern in device pixels; it grows with the line so that thick dots stay dots. */
export function dashFor(s: Stroke, ratio: number): number[] {
  const w = strokeWidth(s, ratio);
  if (s.dash === 'dashed') return [w * 2 + 4 * ratio, w + 3 * ratio];
  if (s.dash === 'dotted') return [w, w + 2 * ratio];
  return [];
}

function applyStroke(g: Surface, s: Stroke): number {
  const { ctx } = g;
  const w = strokeWidth(s, g.hpr);
  ctx.strokeStyle = s.color;
  ctx.lineWidth = w;
  ctx.setLineDash(dashFor(s, g.hpr));
  ctx.lineCap = 'butt';
  return w;
}

/** A level or upright line of whole pixels must lie on the pixel grid, or it turns grey and blurred. */
const crisp = (v: number, width: number): number => Math.round(v) + (width % 2 === 1 ? 0.5 : 0);

const plain = (cap: Cap | undefined): boolean => cap === undefined || cap === 'none';

function drawLine(g: Surface, s: LineShape): void {
  const cut = clipLine(s.a, s.b, s.extA ?? false, s.extB ?? false, g.w, g.h);
  if (!cut) return;
  let [a, b] = cut;
  // The stroke ends inside its arrow head, so that the tip stays sharp.
  const len = dist(a, b);
  const back = (cap: Cap | undefined): number => (cap === 'arrow' && len > 0 ? Math.min(headSize(s.stroke) * 0.7, len) / len : 0);
  const [tipA, tipB] = [a, b];
  const [ka, kb] = [back(s.capA), back(s.capB)];
  if (ka) a = { x: a.x + (tipB.x - tipA.x) * ka, y: a.y + (tipB.y - tipA.y) * ka };
  if (kb) b = { x: b.x - (tipB.x - tipA.x) * kb, y: b.y - (tipB.y - tipA.y) * kb };
  const { ctx } = g;
  if (plain(s.capA) && plain(s.capB) && (s.stroke.dash ?? 'solid') === 'solid' && isStraight(a, b)) {
    // Looks like the stroke (only the last pixel at an end can be a shade off) and costs less: a drawing with levels has a dozen.
    const w = strokeWidth(s.stroke, g.hpr);
    const [x, y] = [Math.min(a.x, b.x) * g.hpr, Math.min(a.y, b.y) * g.vpr];
    ctx.fillStyle = s.stroke.color;
    if (Math.abs(a.x - b.x) < EPS) ctx.fillRect(crisp(x, w) - w / 2, y, w, Math.abs(a.y - b.y) * g.vpr);
    else ctx.fillRect(x, crisp(y, w) - w / 2, Math.abs(a.x - b.x) * g.hpr, w);
    return;
  }
  const w = applyStroke(g, s.stroke);
  let [x1, y1, x2, y2] = [a.x * g.hpr, a.y * g.vpr, b.x * g.hpr, b.y * g.vpr];
  if (Math.abs(a.x - b.x) < EPS) x1 = x2 = crisp(x1, w);
  else if (Math.abs(a.y - b.y) < EPS) y1 = y2 = crisp(y1, w);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  if (s.capA && tipA === s.a) drawCap(g, s.capA, s.stroke, s.b, tipA);
  if (s.capB && tipB === s.b) drawCap(g, s.capB, s.stroke, s.a, tipB);
}

const headSize = (s: Stroke): number => 6 + s.width * 3;

function drawCap(g: Surface, cap: Cap, s: Stroke, from: Pt, tip: Pt): void {
  if (cap === 'none') return;
  const { ctx } = g;
  ctx.setLineDash([]);
  ctx.fillStyle = s.color;
  const [x, y] = [tip.x * g.hpr, tip.y * g.vpr];
  ctx.beginPath();
  if (cap === 'arrow') {
    const ang = Math.atan2((tip.y - from.y) * g.vpr, (tip.x - from.x) * g.hpr);
    const size = headSize(s) * g.hpr;
    for (const [d, turn] of [
      [0, 0],
      [size, 0.42],
      [size * 0.72, 0],
      [size, -0.42],
    ]) {
      ctx.lineTo(x - d * Math.cos(ang + turn), y - d * Math.sin(ang + turn));
    }
  } else if (cap === 'circle') ctx.arc(x, y, (2 + s.width) * g.hpr, 0, 2 * Math.PI);
  else {
    const r = (1.5 + s.width) * g.hpr;
    ctx.rect(x - r, y - r, 2 * r, 2 * r);
  }
  ctx.closePath();
  ctx.fill();
}

function drawOval(g: Surface, s: PolyShape, o: Oval): void {
  const { ctx } = g;
  if (o.c.x + OVAL_MAX < 0 || o.c.x - OVAL_MAX > g.w || o.c.y + OVAL_MAX < 0 || o.c.y - OVAL_MAX > g.h) return;
  ctx.beginPath();
  ctx.ellipse(o.c.x * g.hpr, o.c.y * g.vpr, o.rx * g.hpr, o.ry * g.hpr, o.rot, 0, 2 * Math.PI);
  if (s.fill) {
    ctx.fillStyle = s.fill;
    ctx.fill();
  }
  if (!s.stroke || s.stroke.width <= 0) return;
  applyStroke(g, s.stroke);
  ctx.stroke();
}

function drawPoly(g: Surface, s: PolyShape): void {
  const { ctx } = g;
  const { pts } = s;
  if (pts.length < 2) return;
  if (s.oval && Math.max(s.oval.rx, s.oval.ry) <= OVAL_MAX) {
    drawOval(g, s, s.oval);
    return;
  }
  const boxy = (s.closed ?? false) && pts.length === 4 && pts.every((p, i) => isStraight(p, pts[(i + 1) % 4]));
  if (s.fill) {
    // Neighbouring level bands share edges; rounding both alike leaves no seam between them.
    if (boxy) {
      const [p, q] = [pts[0], pts[2]];
      const l = Math.round(Math.max(-EDGE, Math.min(p.x, q.x)) * g.hpr);
      const r = Math.round(Math.min(g.w + EDGE, Math.max(p.x, q.x)) * g.hpr);
      const t = Math.round(Math.max(-EDGE, Math.min(p.y, q.y)) * g.vpr);
      const b = Math.round(Math.min(g.h + EDGE, Math.max(p.y, q.y)) * g.vpr);
      ctx.fillStyle = s.fill;
      if (r > l && b > t) ctx.fillRect(l, t, r - l, b - t);
    }
    const area = boxy ? [] : clipPolygon(pts, g.w, g.h);
    if (area.length > 2) {
      ctx.fillStyle = s.fill;
      ctx.beginPath();
      for (const p of area) ctx.lineTo(p.x * g.hpr, p.y * g.vpr);
      ctx.closePath();
      ctx.fill();
    }
  }
  if (!s.stroke || s.stroke.width <= 0) return;
  const w = applyStroke(g, s.stroke);
  ctx.lineJoin = 'round';
  // Far-away corners only make dashes slow; the visible part looks the same when they are pulled in.
  const lim = (v: number, max: number): number => Math.max(-4000, Math.min(max + 4000, v));
  ctx.beginPath();
  for (const p of pts) {
    if (boxy) ctx.lineTo(crisp(lim(p.x, g.w) * g.hpr, w), crisp(lim(p.y, g.h) * g.vpr, w));
    else ctx.lineTo(p.x * g.hpr, p.y * g.vpr);
  }
  if (s.closed) ctx.closePath();
  ctx.stroke();
  const n = pts.length;
  if (s.capA) drawCap(g, s.capA, s.stroke, tangent(pts, 0, 1), pts[0]);
  if (s.capB) drawCap(g, s.capB, s.stroke, tangent(pts, n - 1, -1), pts[n - 1]);
}

/** A point far enough along a curve to give its end a direction. */
function tangent(pts: readonly Pt[], at: number, step: 1 | -1): Pt {
  let i = at + step;
  while (pts[i + step] && dist(pts[at], pts[i]) < 8) i += step;
  return pts[i] ?? pts[at];
}

function drawText(g: Surface, s: TextShape): void {
  if (!s.text && !s.bg && !s.border) return;
  const { ctx } = g;
  const box = layoutText(s, g.measure);
  if (!s.angle && (box.x > g.w || box.x + box.w < 0 || box.y > g.h || box.y + box.h < 0)) return;
  if (s.angle) {
    ctx.translate(s.x * g.hpr, s.y * g.vpr);
    ctx.rotate(s.angle);
    ctx.translate(-s.x * g.hpr, -s.y * g.vpr);
  }
  const [x, y, w, h] = [Math.round(box.x * g.hpr), Math.round(box.y * g.vpr), Math.round(box.w * g.hpr), Math.round(box.h * g.vpr)];
  if (s.bg || s.border) {
    ctx.setLineDash([]);
    const lw = Math.max(1, Math.round(g.hpr));
    const inset = s.border ? lw / 2 : 0;
    ctx.beginPath();
    ctx.roundRect(x + inset, y + inset, w - 2 * inset, h - 2 * inset, (s.radius ?? 0) * g.hpr);
    if (s.bg) {
      ctx.fillStyle = s.bg;
      ctx.fill();
    }
    if (s.border) {
      ctx.strokeStyle = s.border;
      ctx.lineWidth = lw;
      ctx.stroke();
    }
  }
  const pad = s.pad ?? 0;
  const align = s.align ?? s.h ?? 'left';
  const tx = align === 'center' ? box.x + box.w / 2 : align === 'right' ? box.x + box.w - pad : box.x + pad;
  ctx.font = fontOf({ ...s, size: s.size * g.hpr });
  ctx.fillStyle = s.color;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  const lh = lineHeight(s.size);
  box.lines.forEach((l, i) => {
    ctx.fillText(l, Math.round(tx * g.hpr), Math.round((box.y + pad + (i + 0.5) * lh + 0.5) * g.vpr));
  });
}

const paths = new Map<string, Path2D>();

function drawGlyph(g: Surface, s: GlyphShape): void {
  const { ctx } = g;
  if (s.x + s.size < 0 || s.x - s.size > g.w || s.y + s.size < 0 || s.y - s.size > g.h) return;
  const k = s.size / s.box;
  ctx.translate(s.x * g.hpr, s.y * g.vpr);
  if (s.angle) ctx.rotate(s.angle);
  ctx.scale(k * g.hpr, k * g.vpr);
  ctx.translate(-s.box / 2, -s.box / 2);
  ctx.setLineDash([]);
  ctx.lineCap = ctx.lineJoin = 'round';
  for (const d of s.paths) {
    let p = paths.get(d);
    if (!p) paths.set(d, (p = new Path2D(d)));
    if (s.fill) {
      ctx.fillStyle = s.fill;
      ctx.fill(p);
    }
    if (s.stroke) {
      ctx.strokeStyle = s.stroke.color;
      ctx.lineWidth = s.stroke.width;
      ctx.stroke(p);
    }
  }
}

function drawImage(g: Surface, s: ImageShape): void {
  const { ctx } = g;
  const [x, y] = [Math.min(s.a.x, s.b.x) * g.hpr, Math.min(s.a.y, s.b.y) * g.vpr];
  const [w, h] = [Math.abs(s.a.x - s.b.x) * g.hpr, Math.abs(s.a.y - s.b.y) * g.vpr];
  if (x > g.w * g.hpr || y > g.h * g.vpr || x + w < 0 || y + h < 0) return;
  const img = pictures.get(s.image);
  ctx.globalAlpha = s.opacity;
  if (typeof img !== 'string') ctx.drawImage(img, x, y, w, h);
  else {
    ctx.setLineDash([4 * g.hpr, 4 * g.hpr]);
    ctx.strokeStyle = s.border;
    ctx.lineWidth = Math.max(1, Math.round(g.hpr));
    ctx.strokeRect(x, y, w, h);
  }
}

function drawArea(g: Surface, s: AreaShape): void {
  if (Math.max(s.a.x, s.b.x) < 0 || Math.min(s.a.x, s.b.x) > g.w || Math.max(s.a.y, s.b.y) < 0 || Math.min(s.a.y, s.b.y) > g.h) return;
  g.ctx.setLineDash([]);
  s.paint(g);
}

/** Puts the canvas back also when a shape throws: whatever is painted next would be turned or pale. */
function apart(g: Surface, paint: () => void): void {
  g.ctx.save();
  try {
    paint();
  } finally {
    g.ctx.restore();
  }
}

export function drawShapes(g: Surface, shapes: readonly Shape[]): void {
  for (const s of shapes) {
    if (s.k === 'line') drawLine(g, s);
    else if (s.k === 'poly') drawPoly(g, s);
    // The others set what they need themselves.
    else if (s.k === 'text' && !s.angle) drawText(g, s);
    else
      apart(g, () => {
        if (s.k === 'text') drawText(g, s);
        else if (s.k === 'glyph') drawGlyph(g, s);
        else if (s.k === 'area') drawArea(g, s);
        else drawImage(g, s);
      });
  }
}

export interface HandleLook {
  x: number;
  y: number;
  square?: boolean;
}

/** Selection handles: hollow, in the accent colour, readable on both themes. */
export function drawHandles(g: Surface, handles: readonly HandleLook[], o: { bg: string; color: string; size: number; soft?: boolean }): void {
  const { ctx } = g;
  ctx.setLineDash([]);
  ctx.lineWidth = Math.max(1, Math.round(1.5 * g.hpr));
  ctx.fillStyle = o.bg;
  ctx.strokeStyle = o.soft ? withAlpha(o.color, 0.6) : o.color;
  const r = o.size * g.hpr;
  for (const h of handles) {
    const [x, y] = [h.x * g.hpr, h.y * g.vpr];
    ctx.beginPath();
    if (h.square) ctx.roundRect(x - r, y - r, 2 * r, 2 * r, 1.5 * g.hpr);
    else ctx.arc(x, y, r, 0, 2 * Math.PI);
    ctx.fill();
    ctx.stroke();
  }
}

import { books } from './book';
import type { GeoCtx } from './context';
import type { Pt } from './geometry';
import type { DrawingManager } from './manager';
import { newId, type Anchor, type Drawing } from './model';

/** What is left of a line of points when a disc is taken out of it: none, one or several pieces. */
export function cutPoints(points: readonly Anchor[], c: Pt, r: number, ctx: GeoCtx): Anchor[][] {
  const px = points.map((a): Pt => ({ x: ctx.xf(a.t), y: ctx.y(a.p) }));
  const outside = (p: Pt): boolean => Math.hypot(p.x - c.x, p.y - c.y) > r;
  const anchor = (p: Pt): Anchor => ({ t: ctx.tf(p.x), p: Number(ctx.p(p.y).toPrecision(8)) });
  const out: Anchor[][] = [];
  let piece: Anchor[] = outside(px[0]) ? [points[0]] : [];
  const end = (): void => {
    if (piece.length > 1) out.push(piece);
    piece = [];
  };
  for (let i = 1; i < px.length; i++) {
    const [a, b] = [px[i - 1], px[i]];
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    // Where the segment enters and leaves the disc: |a + k·(b − a) − c| = r
    const [fx, fy] = [a.x - c.x, a.y - c.y];
    const [A, B, C] = [dx * dx + dy * dy, 2 * (fx * dx + fy * dy), fx * fx + fy * fy - r * r];
    const root = B * B - 4 * A * C;
    if (A > 0 && root > 0) {
      const at = (k: number): Anchor => anchor({ x: a.x + dx * k, y: a.y + dy * k });
      const [enter, leave] = [(-B - Math.sqrt(root)) / (2 * A), (-B + Math.sqrt(root)) / (2 * A)];
      if (enter > 0 && enter < 1) {
        piece.push(at(enter));
        end();
      }
      if (leave > 0 && leave < 1) piece = [at(leave)];
    }
    if (outside(b)) piece.push(points[i]);
  }
  end();
  return out;
}

interface Cut {
  doc: string;
  from: Drawing;
  now: Drawing[];
}

/** Partial erasing of hand-drawn lines; everything cut in one gesture is one step to undo. */
export class Cutter {
  private cuts: Cut[] = [];

  constructor(private readonly m: DrawingManager) {}

  cut(d: Drawing, at: Pt, r: number, ctx: GeoCtx): void {
    let own = this.cuts.find((k) => k.now.some((x) => x.id === d.id));
    if (!own) this.cuts.push((own = { doc: this.m.docOf(d), from: d, now: [d] }));
    const { from } = own;
    const pieces = own.now.flatMap((x) => cutPoints(x.points, at, r, ctx).map((points, i): Drawing => ({ ...x, id: i === 0 ? x.id : newId(), points })));
    // The first piece goes on as the drawing it was.
    own.now = pieces.map((x, i) => (i === 0 ? { ...x, id: from.id } : x));
    const { doc } = own;
    books.drop(doc);
    books.preview(doc, this.cuts.filter((k) => k.doc === doc).flatMap((k) => (k.now.length > 0 ? k.now : [{ ...k.from, hidden: true }])));
  }

  end(keep: boolean): void {
    const { cuts } = this;
    this.cuts = [];
    for (const { doc } of cuts) books.drop(doc);
    if (!keep || cuts.length === 0) return;
    this.m.commit(
      cuts.flatMap(({ doc, from, now }) => [{ doc, id: from.id, before: from, after: now[0] ?? null }, ...now.slice(1).map((x) => ({ doc, id: x.id, before: null, after: x }))]),
      'dr.do.erase',
    );
  }
}

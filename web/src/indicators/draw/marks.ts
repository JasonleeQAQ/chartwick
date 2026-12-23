import type { Scope } from './place';

/**
 * Shapes of plotshape(), label.new() and of crosses in plot(): each is a path
 * around a point, `r` half its size.
 */
export function drawMark(s: Pick<Scope, 'ctx'>, style: string, x: number, y: number, r: number, color: string): boolean {
  const { ctx } = s;
  const poly = (...pts: Array<[number, number]>): void => {
    ctx.beginPath();
    pts.forEach(([dx, dy], i) => (i ? ctx.lineTo(x + dx * r, y + dy * r) : ctx.moveTo(x + dx * r, y + dy * r)));
    ctx.closePath();
    ctx.fill();
  };
  const strokes = (...pts: Array<[number, number, number, number]>): void => {
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1.5, r * 0.45);
    ctx.setLineDash([]);
    ctx.beginPath();
    for (const [x1, y1, x2, y2] of pts) {
      ctx.moveTo(x + x1 * r, y + y1 * r);
      ctx.lineTo(x + x2 * r, y + y2 * r);
    }
    ctx.stroke();
  };
  ctx.fillStyle = color;
  switch (style) {
    case 'triangleup':
      poly([0, -0.95], [1.05, 0.85], [-1.05, 0.85]);
      return true;
    case 'triangledown':
      poly([0, 0.95], [1.05, -0.85], [-1.05, -0.85]);
      return true;
    case 'arrowup':
      poly([0, -1.1], [0.95, 0], [0.35, 0], [0.35, 1.1], [-0.35, 1.1], [-0.35, 0], [-0.95, 0]);
      return true;
    case 'arrowdown':
      poly([0, 1.1], [0.95, 0], [0.35, 0], [0.35, -1.1], [-0.35, -1.1], [-0.35, 0], [-0.95, 0]);
      return true;
    case 'circle':
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      return true;
    case 'square':
      poly([-0.9, -0.9], [0.9, -0.9], [0.9, 0.9], [-0.9, 0.9]);
      return true;
    case 'diamond':
      poly([0, -1.15], [1.15, 0], [0, 1.15], [-1.15, 0]);
      return true;
    case 'cross':
      strokes([-1, 0, 1, 0], [0, -1, 0, 1]);
      return true;
    case 'xcross':
      strokes([-0.8, -0.8, 0.8, 0.8], [-0.8, 0.8, 0.8, -0.8]);
      return true;
    case 'flag':
      strokes([-0.8, -1.1, -0.8, 1.1]);
      poly([-0.8, -1.1], [1, -1.1], [0.55, -0.5], [1, 0.1], [-0.8, 0.1]);
      return true;
  }
  return false;
}

export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const k = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + k, y);
  ctx.arcTo(x + w, y, x + w, y + h, k);
  ctx.arcTo(x + w, y + h, x, y + h, k);
  ctx.arcTo(x, y + h, x, y, k);
  ctx.arcTo(x, y, x + w, y, k);
  ctx.closePath();
}

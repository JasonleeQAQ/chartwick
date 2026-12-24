import { h } from '../../ui/dom';
import { rowLogo } from './logo';
import type { Box } from './treemap';
import type { StockRow } from './types';

/** The heatmap on screen, for saving it as a picture */
export const picture: { canvas: HTMLCanvasElement | null; logos: LogoLayer | null } = { canvas: null, logos: null };

interface Placed {
  el: HTMLElement;
  x: number;
  y: number;
  size: number;
}

/** The logos lie over the canvas: how each is fetched, and what stands there until then, is that of all logos. */
export class LogoLayer {
  readonly el = h('div', { class: 'heat-logos', 'aria-hidden': 'true' });
  private at = new Map<string, Placed>();
  private next = new Map<string, Placed>();

  /** How large the logo of a tile is, 0 where there is no room for one */
  static sizeIn({ w, h: tall }: Box): number {
    return w >= 56 && tall >= 84 ? Math.round(Math.min(44, tall * 0.26, w * 0.4)) : 0;
  }
  begin(): void {
    this.next = new Map();
  }
  put(r: StockRow, x: number, y: number, size: number): void {
    const was = this.at.get(r.symbol);
    const el = was?.el ?? rowLogo(r);
    if (was?.size !== size) el.style.setProperty('--logo', `${size}px`);
    if (was?.x !== x || was.y !== y) el.style.transform = `translate(${x}px, ${y}px)`;
    this.next.set(r.symbol, { el, x, y, size });
  }
  end(): void {
    for (const [id, { el }] of this.at) if (!this.next.has(id)) el.remove();
    for (const [id, { el }] of this.next) if (!this.at.has(id)) this.el.append(el);
    this.at = this.next;
  }

  /** Those that have come, onto a copy of the picture */
  drawOn(ctx: CanvasRenderingContext2D): void {
    for (const { el, x, y, size } of this.at.values()) {
      const img = el.classList.contains('painted') ? el.querySelector('img') : null;
      if (!img) continue;
      ctx.save();
      ctx.beginPath();
      ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(img, x, y, size, size);
      ctx.restore();
    }
  }
}

export function pictureBlob(): Promise<Blob> {
  const { canvas, logos } = picture;
  if (!canvas) return Promise.reject(new Error('no image'));
  const copy = h('canvas', { width: canvas.width, height: canvas.height });
  const ctx = copy.getContext('2d');
  if (!ctx) return Promise.reject(new Error('no image'));
  ctx.drawImage(canvas, 0, 0);
  const k = canvas.width / Math.max(1, canvas.clientWidth);
  ctx.scale(k, k);
  logos?.drawOn(ctx);
  return new Promise((ok, no) => copy.toBlob((b) => (b ? ok(b) : no(new Error('no image'))), 'image/png'));
}

import { LineSeries, type IPrimitivePaneRenderer, type ISeriesPrimitive, type Time } from 'lightweight-charts';
import type { ChartController } from '../controller';
import { MAIN } from '../panes';
import type { PointerInfo } from '../pointer';
import { FONT } from '../theme';
import { drawDeveloping, drawProfile, type LevelStyle, type Part, type ProfileRect, type ProfileStyle } from './draw';
import { cellWidth, drawTpo, rowAt, type TpoStyle } from './draw-tpo';
import type { DevelopingPoint, Profile } from './engine';
import type { Tpo } from './tpo';

export type Extend = 'none' | 'touch' | 'right';
export type Level = 'poc' | 'vah' | 'val';

export interface LayerBox {
  left: number;
  right: number;
  side: 'left' | 'right';
  fill?: number;
  /** Lines at both ends, to take hold of */
  edges?: boolean;
}

export interface LayerItem {
  id: string;
  /** Opening times of its first and last bar */
  from: number;
  to: number;
  volume?: Profile;
  tpo?: Tpo;
  split?: boolean;
  developing?: DevelopingPoint[];
  /** Place in a pane this wide; null: not on screen */
  box(width: number): LayerBox | null;
}

export interface LayerLook {
  volume?: ProfileStyle;
  tpo?: TpoStyle;
  developing?: { poc: LevelStyle; vah: LevelStyle; val: LevelStyle };
  extendPoc: Extend;
  extendVa: Extend;
}

/** What the pointer is on; `level` when it is on one of the lines. */
export interface ProfileHit {
  item: LayerItem;
  level?: Level;
  price: number;
}

/** x of the time span of an item: whole bars, from the left edge of the first to the right edge of the last. */
export function spanOf(c: ChartController, from: number, to: number): { left: number; right: number } | null {
  const a = c.data.indexOfSource(from) ?? c.data.indexAt(from);
  const b = c.data.indexAt(to);
  const left = c.time.logicalToX(Math.max(0, a) - 0.5);
  const right = c.time.logicalToX(Math.max(0, b) + 0.5);
  return left === null || right === null || b < 0 ? null : { left, right };
}

/** Profiles drawn on the price pane, for chart types and indicators alike. */
export class ProfileLayer {
  private items: readonly LayerItem[] = [];
  private note = '';
  private ends = new Map<string, number | null>();
  private updates = new Set<() => void>();
  private readonly off: Array<() => void>;

  constructor(
    private readonly c: ChartController,
    private readonly look: () => LayerLook,
    /** Behind the bars, or in front of everything */
    order: () => 'bottom' | 'top' = () => 'bottom',
  ) {
    const primitive = (zOrder: () => 'normal' | 'top', part: Part, when: () => boolean): ISeriesPrimitive<Time> => {
      const renderer: IPrimitivePaneRenderer = {
        draw: (target) => {
          if (!when()) return;
          target.useBitmapCoordinateSpace((scope) => {
            const ctx = scope.context;
            ctx.save();
            this.draw(ctx, scope.mediaSize.width, scope.mediaSize.height, scope.horizontalPixelRatio, scope.verticalPixelRatio, part);
            ctx.restore();
          });
        },
      };
      let update: (() => void) | null = null;
      return {
        attached: (p) => {
          update = p.requestUpdate;
          this.updates.add(update);
        },
        detached: () => {
          if (update) this.updates.delete(update);
        },
        paneViews: () => [{ zOrder, renderer: () => renderer }],
      };
    };
    // Between the grid and the bars there is room only for another series: an empty one, on a
    // scale of its own, so that neither the prices nor their format depend on it.
    const under = c.lwc.addSeries(LineSeries, { priceScaleId: 'profile', lastValueVisible: false, priceLineVisible: false }, 0);
    const lowest = (): void => under.setSeriesOrder(0);
    lowest();
    const top = (): boolean => order() === 'top';
    const behind = primitive(() => 'normal', 'rows', () => !top());
    under.attachPrimitive(behind);
    this.off = [
      c.events.on('type', lowest),
      c.panes.attachPrimitive(MAIN, primitive(() => 'top', 'rows', top)),
      c.panes.attachPrimitive(MAIN, primitive(() => (top() ? 'top' : 'normal'), 'lines', () => true)),
      () => {
        under.detachPrimitive(behind);
        c.lwc.removeSeries(under);
      },
    ];
  }

  destroy(): void {
    this.off.forEach((f) => f());
  }

  /** `note`: a line of text in the corner (no volume, an estimate). */
  set(items: readonly LayerItem[], note = ''): void {
    this.items = items;
    this.note = note;
    this.ends.clear();
    this.redraw();
  }

  redraw(): void {
    this.updates.forEach((f) => f());
  }

  list(): readonly LayerItem[] {
    return this.items;
  }

  /** Item that holds a source time; the newest without one. */
  at(time: number | null): LayerItem | undefined {
    if (time === null) return this.items.at(-1);
    return this.items.find((i) => time >= i.from && time <= i.to);
  }

  /** x where a level that goes on to the right ends: the edge, or the first later bar that trades there. */
  private end(item: LayerItem, price: number, how: Extend, width: number): number | undefined {
    if (how === 'none') return undefined;
    if (how === 'right') return width;
    const key = `${item.id}|${price}`;
    let i = this.ends.get(key);
    if (i === undefined) {
      const { bars } = this.c.data;
      i = null;
      for (let k = this.c.data.indexAt(item.to) + 1; k < bars.length; k++) {
        if (bars[k].low > price || bars[k].high < price) continue;
        i = k;
        break;
      }
      this.ends.set(key, i);
    }
    return i === null ? width : (this.c.time.logicalToX(i) ?? width);
  }

  private rect(item: LayerItem, box: LayerBox, height: number, hpr: number, vpr: number): ProfileRect {
    return { ...box, y: (p) => this.c.panes.priceToY(MAIN, p) ?? NaN, height, hpr, vpr };
  }

  private draw(ctx: CanvasRenderingContext2D, width: number, height: number, hpr: number, vpr: number, part: Part): void {
    const look = this.look();
    for (const item of this.items) {
      const box = item.box(width);
      const p = item.volume ?? item.tpo;
      if (!box || !p) continue;
      const r = this.rect(item, box, height, hpr, vpr);
      r.pocTo = this.end(item, p.poc, look.extendPoc, width);
      const vah = this.end(item, p.vah, look.extendVa, width);
      const val = this.end(item, p.val, look.extendVa, width);
      if (vah !== undefined && val !== undefined) r.vaTo = Math.max(vah, val);
      if (Math.max(r.right, r.pocTo ?? 0, r.vaTo ?? 0) < 0 || r.left > width) continue;
      if (box.edges && part === 'lines') {
        ctx.fillStyle = this.c.palette().muted;
        for (const x of [box.left, box.right]) ctx.fillRect(Math.round(x * hpr), 0, Math.max(1, Math.round(hpr)), height * vpr);
      }
      if (item.volume && look.volume) drawProfile(ctx, item.volume, r, look.volume, part);
      if (item.tpo && look.tpo) drawTpo(ctx, item.tpo, r, look.tpo, item.split ?? false, part);
      if (part === 'lines' && item.developing && look.developing) {
        const right = spanOf(this.c, item.from, item.to)?.right ?? box.right;
        drawDeveloping(ctx, item.developing, { x: (t) => this.c.time.timeToX(t), right, y: r.y, hpr, vpr }, look.developing);
      }
    }
    if (this.note && part === 'lines') {
      ctx.font = `${Math.round(11 * vpr)}px ${FONT}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      const text = this.note;
      const w = ctx.measureText(text).width;
      const p = this.c.palette();
      ctx.fillStyle = p.bg;
      ctx.globalAlpha = 0.8;
      ctx.fillRect((width - 8) * hpr - w - 6 * hpr, 6 * vpr, w + 12 * hpr, 18 * vpr);
      ctx.globalAlpha = 1;
      ctx.fillStyle = p.muted;
      ctx.fillText(text, (width - 8) * hpr, 9 * vpr);
    }
  }

  hit(p: PointerInfo): ProfileHit | null {
    if (p.pane !== MAIN || p.price === null) return null;
    const look = this.look();
    const width = this.c.panes.rect(MAIN)?.width ?? 0;
    const tolerance = p.touch ? 12 : 4;
    for (let i = this.items.length - 1; i >= 0; i--) {
      const item = this.items[i];
      const box = item.box(width);
      const prof = item.volume ?? item.tpo;
      if (!box || !prof) continue;
      const style = item.volume ? look.volume : look.tpo;
      for (const level of ['poc', 'vah', 'val'] as const) {
        const y = this.c.panes.priceToY(MAIN, prof[level]);
        if (!style?.[level].show || y === null || Math.abs(y - p.paneY) > tolerance) continue;
        const to = Math.max(box.right, this.end(item, prof[level], level === 'poc' ? look.extendPoc : look.extendVa, width) ?? 0);
        if (p.paneX >= box.left - tolerance && p.paneX <= to + tolerance) return { item, level, price: prof[level] };
      }
      if (p.price < prof.low || p.price > prof.high) continue;
      const row = rowAt(prof, p.price);
      let from = box.left;
      let to: number;
      if (item.volume) {
        const r = item.volume.rows[row];
        const v = look.volume?.mode === 'delta' ? Math.abs(r.up - r.down) : r.up + r.down;
        const w = ((box.right - box.left) * (box.fill ?? 1) * v) / item.volume.max;
        if (box.side === 'right') from = box.right - w;
        to = box.side === 'right' ? box.right : box.left + w;
      } else {
        const t = item.tpo as Tpo;
        const cell = item.split ? (box.right - box.left) / t.blocks : cellWidth(box.right - box.left, t.max);
        const { blocks } = t.rows[row];
        to = box.left + (item.split ? (blocks.at(-1) ?? -1) + 1 : blocks.length) * cell;
      }
      if (p.paneX >= from - 2 && p.paneX <= to + tolerance) return { item, price: p.price };
    }
    return null;
  }
}

import { LineSeries, type IPrimitivePaneRenderer, type ISeriesPrimitive, type Time } from 'lightweight-charts';
import type { ChartController } from '../controller';
import { MAIN } from '../panes';
import type { PointerInfo } from '../pointer';
import { FONT } from '../theme';
import { drawDeveloping, drawLevel, drawProfile, type LevelStyle, type Part, type ProfileRect, type ProfileStyle } from './draw';
import { cellWidth, drawTpo, rowAt, type TpoStyle } from './draw-tpo';
import type { DevelopingPoint, Profile } from './engine';
import { drawLabels, levelsOf, Touches, type Label, type Level, type LevelLine } from './lines';
import type { Tpo } from './tpo';

export type Extend = 'none' | 'touch' | 'right';
export type { Level };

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
  /** The day, week … it belongs to; `open` for the running one */
  period?: { from: number; to: number; open?: boolean };
  /** The session of one's own it is of */
  session?: { index: number; name: string; color: string };
  /** Where one profile holds several sessions, the colour of each block */
  blockColors?: string[];
  /** Place in a pane this wide; null: not on screen */
  box(width: number): LayerBox | null;
}

export type PeriodItem = LayerItem & Required<Pick<LayerItem, 'period'>>;

export interface LayerLook {
  volume?: ProfileStyle;
  tpo?: TpoStyle;
  developing?: { poc: LevelStyle; vah: LevelStyle; val: LevelStyle };
  extendPoc: Extend;
  extendVa: Extend;
  /** Single prints and poor highs and lows, of market profiles */
  singles?: LevelStyle;
  extendSingles?: Extend;
  poor?: LevelStyle;
  extendPoor?: Extend;
  /** Names a level at the end of its line; missing: no labels */
  label?(line: LevelLine, item: LayerItem): string;
}

/** What the pointer is on; `level` when it is on one of the lines. */
export interface ProfileHit {
  item: LayerItem;
  level?: Level;
  price: number;
  /** Of single prints, both ends */
  low?: number;
  high?: number;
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
  private readonly touches: Touches;
  private updates = new Set<() => void>();
  private readonly off: Array<() => void>;

  constructor(
    private readonly c: ChartController,
    private readonly look: () => LayerLook,
    /** Behind the bars, or in front of everything */
    order: () => 'bottom' | 'top' = () => 'bottom',
  ) {
    this.touches = new Touches(c.data);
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
      c.events.on('bars', ({ reason }) => reason !== 'live' && this.touches.reset()),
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
  private end(item: LayerItem, l: Pick<LevelLine, 'low' | 'high' | 'extend'>, width: number): number | undefined {
    if (l.extend === 'none') return undefined;
    const i = l.extend === 'right' ? -1 : this.touches.find(item.to, l.low, l.high);
    return i < 0 ? width : (this.c.time.logicalToX(i) ?? width);
  }

  private rect(item: LayerItem, box: LayerBox, height: number, hpr: number, vpr: number): ProfileRect {
    return { ...box, y: (p) => this.c.panes.priceToY(MAIN, p) ?? NaN, height, hpr, vpr };
  }

  private draw(ctx: CanvasRenderingContext2D, width: number, height: number, hpr: number, vpr: number, part: Part): void {
    const look = this.look();
    const labels: Label[][] = [];
    for (const item of this.items) {
      const box = item.box(width);
      if (!box || !(item.volume ?? item.tpo)) continue;
      const r = this.rect(item, box, height, hpr, vpr);
      const lines = levelsOf(item, look);
      let far = r.right;
      const named: Label[] = [];
      for (const l of lines) {
        const to = this.end(item, l, width);
        if (l.level === 'poc') r.pocTo = to;
        else if (l.level === 'vah') r.vahTo = to;
        else if (l.level === 'val') r.valTo = to;
        else if (part === 'lines') this.drawExtra(ctx, l, r, to);
        far = Math.max(far, to ?? 0);
        if (part !== 'lines' || to === undefined || to <= 0 || !look.label) continue;
        const y = r.y((l.low + l.high) / 2);
        if (y >= 0 && y <= height) named.push({ text: look.label(l, item), color: l.style.color, from: r.left, to, y });
      }
      labels.push(named);
      if (far < 0 || r.left > width) continue;
      if (box.edges && part === 'lines') {
        ctx.fillStyle = this.c.palette().muted;
        for (const x of [box.left, box.right]) ctx.fillRect(Math.round(x * hpr), 0, Math.max(1, Math.round(hpr)), height * vpr);
      }
      if (item.volume && look.volume) drawProfile(ctx, item.volume, r, look.volume, part);
      if (item.tpo && look.tpo) drawTpo(ctx, item.tpo, r, look.tpo, item.split ?? false, part, { color: item.session?.color, blocks: item.blockColors, name: item.session?.name });
      if (part === 'lines' && item.developing && look.developing) {
        const right = spanOf(this.c, item.from, item.to)?.right ?? box.right;
        drawDeveloping(ctx, item.developing, { x: (t) => this.c.time.timeToX(t), right, y: r.y, hpr, vpr }, look.developing);
      }
    }
    // The newest profile is asked first where there is no room for all.
    if (part === 'lines') drawLabels(ctx, labels.reverse().flat(), width, height, hpr, vpr, this.c.palette().bg);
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

  /** Poor highs and lows, and single prints: a pale band between two thin lines. */
  private drawExtra(ctx: CanvasRenderingContext2D, l: LevelLine, r: ProfileRect, to: number | undefined): void {
    const right = Math.max(r.right, to ?? 0);
    if (right < 0) return;
    const [y0, y1] = [r.y(l.high), r.y(l.low)];
    if (Math.max(y0, y1) < 0 || Math.min(y0, y1) > r.height) return;
    if (l.level !== 'single') return drawLevel(ctx, r.left, right, y0, l.style, r.hpr, r.vpr);
    ctx.fillStyle = l.style.color;
    ctx.globalAlpha = 0.1;
    const top = Math.min(y0, y1) * r.vpr;
    ctx.fillRect(r.right * r.hpr, top, (right - r.right) * r.hpr, Math.max(1, Math.abs(y1 - y0) * r.vpr));
    ctx.globalAlpha = 1;
    for (const y of [y0, y1]) drawLevel(ctx, r.right, right, y, l.style, r.hpr, r.vpr);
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
      for (const l of levelsOf(item, look)) {
        const [a, b] = [this.c.panes.priceToY(MAIN, l.high), this.c.panes.priceToY(MAIN, l.low)];
        if (a === null || b === null || p.paneY < Math.min(a, b) - tolerance || p.paneY > Math.max(a, b) + tolerance) continue;
        const band = l.level === 'single';
        const to = Math.max(box.right, this.end(item, l, width) ?? 0);
        if (p.paneX < (band ? box.right : box.left) - tolerance || p.paneX > to + tolerance) continue;
        return band ? { item, level: l.level, price: p.price, low: l.low, high: l.high } : { item, level: l.level, price: l.low };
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

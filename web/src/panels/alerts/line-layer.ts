import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, ISeriesPrimitiveAxisView, SeriesAttachedParameter, Time } from 'lightweight-charts';
import type { ChartController } from '../../chart/controller';
import type { PointerInfo } from '../../chart/pointer';
import { MAIN } from '../../chart/panes';
import { FONT } from '../../chart/theme';
import { justFired } from './just-fired';
import { formatLevel, LABEL_H, LABEL_RIGHT, layoutLevels, type Box, type Layout, type Level } from './levels';

/** lucide "bell" (ISC) */
const BELL = ['M10.268 21a2 2 0 0 0 3.464 0', 'M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326'];
const TEXT = `11px ${FONT}`;
const CLOSE = 18;
/** Text on a label that is filled */
export const ON_COLOUR = '#ffffff';
const ICON = 18;

export type Target = Parameters<IPrimitivePaneRenderer['draw']>[0];

export function drawPill(ctx: CanvasRenderingContext2D, b: Box, bg: string, colour: string, hot: boolean): void {
  ctx.beginPath();
  ctx.roundRect(b.x + 0.5, Math.round(b.y) + 0.5, b.w - 1, b.h - 1, 4);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.strokeStyle = colour;
  ctx.lineWidth = hot ? 2 : 1;
  ctx.stroke();
}

let bell: Path2D | null = null;
export function drawBell(ctx: CanvasRenderingContext2D, x: number, y: number, colour: string): void {
  bell ??= new Path2D(BELL.join(''));
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(0.46, 0.46);
  ctx.strokeStyle = colour;
  ctx.lineWidth = 2.4;
  ctx.lineCap = 'round';
  ctx.stroke(bell);
  ctx.restore();
}

export interface LayerHit {
  part: 'line' | 'label' | 'close' | 'above' | 'below';
  levels: Level[];
}

export const inBox = (b: Box | null, x: number, y: number, slop = 0): boolean =>
  b !== null && x >= b.x - slop && x <= b.x + b.w + slop && y >= b.y - slop && y <= b.y + b.h + slop;

/** Draws the alert levels of one pane and knows what is under the pointer. */
export class LineLayer implements ISeriesPrimitive<Time> {
  private levels: readonly Level[] = [];
  private axis: ISeriesPrimitiveAxisView[] = [];
  private update: (() => void) | null = null;
  private laid: Layout = { lines: [], above: [], below: [] };
  private edges: { above: Box | null; below: Box | null } = { above: null, below: null };
  private hot: { id: string; part: LayerHit['part'] } | null = null;
  private readonly widths = new Map<string, number>();

  constructor(
    private readonly c: ChartController,
    private readonly pane: string,
  ) {}

  attached(p: SeriesAttachedParameter<Time>): void {
    this.update = p.requestUpdate;
  }

  detached(): void {
    this.update = null;
  }

  set(levels: readonly Level[]): void {
    this.levels = levels;
    // What is gone cannot be hit any more, also before the next picture.
    const there = new Set(levels.map((l) => l.alert.id));
    const { lines, above, below } = this.laid;
    const left = (l: Level): boolean => there.has(l.alert.id);
    this.laid = { ...this.laid, lines: lines.filter((x) => left(x.level)), above: above.filter(left), below: below.filter(left) };
    this.axis = levels.map((l) => ({
      coordinate: () => this.y(l) ?? -100,
      text: () => formatLevel(this.c, l, l.value),
      textColor: () => ON_COLOUR,
      backColor: () => this.colour(l),
      visible: () => this.c.settings.get().trading.alertLabels && this.inside(l),
      tickVisible: () => this.inside(l),
    }));
    this.redraw();
  }

  redraw = (): void => this.update?.();

  get count(): number {
    return this.levels.length;
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this.axis;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [{ zOrder: () => 'top', renderer: () => ({ draw: this.draw }) }];
  }

  private y = (l: Level): number | null => this.c.panes.priceToY(this.pane, l.value);
  /** Alerts watch the live price, which a chart in a replay does not know. */
  private get off(): boolean {
    return this.c.replay !== null || !this.c.settings.get().trading.alertLines;
  }
  private inside(l: Level): boolean {
    if (this.c.replay) return false;
    const y = this.y(l);
    return y !== null && y >= 0 && y <= (this.c.panes.api(this.pane)?.getHeight() ?? 0);
  }

  private colour = (l: Level): string => (l.alert.enabled || justFired(l.alert.id) ? this.c.settings.get().trading.alertColor : this.c.palette().muted);

  private readonly draw = (target: Target): void => {
    if (this.levels.length === 0 || this.off) {
      this.laid = { lines: [], above: [], below: [] };
      this.edges = { above: null, below: null };
      return;
    }
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize: { width, height } }) => {
      ctx.save();
      ctx.font = TEXT;
      ctx.textBaseline = 'middle';
      const most = Math.max(40, width * 0.45 - ICON - CLOSE);
      const textWidth = (s: string): number => {
        let w = this.widths.get(s);
        if (w === undefined) this.widths.set(s, (w = ctx.measureText(s).width));
        return Math.min(w, most);
      };
      const upright = !this.c.scales.get(this.pane).invert;
      this.laid = layoutLevels(this.levels, height, width, this.y, (l) => ICON + textWidth(l.title) + CLOSE, upright);
      for (const p of this.laid.lines) {
        const hot = this.hot?.id === p.level.alert.id;
        ctx.strokeStyle = this.colour(p.level);
        ctx.lineWidth = hot ? 2 : 1;
        ctx.setLineDash(justFired(p.level.alert.id) ? [] : p.level.alert.enabled ? [6, 4] : [2, 4]);
        ctx.beginPath();
        const y = Math.round(p.y) + 0.5;
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      for (const p of this.laid.lines) {
        const hot = this.hot?.id === p.level.alert.id ? this.hot.part : null;
        this.label(ctx, p.box, p.level, textWidth(p.level.title), hot);
      }
      this.edges = {
        // In a narrow pane (phone, upright tablet) the legend takes the whole width at the top; else, of several panes, its buttons the corner.
        above: this.edge(ctx, this.laid.above, width, this.pane === MAIN && width < 760 ? 58 : this.c.panes.ids().length > 1 ? 30 : 4, '↑'),
        below: this.edge(ctx, this.laid.below, width, height - LABEL_H - 4, '↓'),
      };
      ctx.restore();
    });
  };

  private label(ctx: CanvasRenderingContext2D, b: Box, l: Level, textWidth: number, hot: LayerHit['part'] | null): void {
    const p = this.c.palette();
    const mid = Math.round(b.y) + b.h / 2 + 0.5;
    const fired = justFired(l.alert.id);
    const colour = this.colour(l);
    drawPill(ctx, b, fired ? colour : p.bg, colour, hot !== null);
    drawBell(ctx, b.x + 4, Math.round(b.y) + 3.5, fired ? ON_COLOUR : colour);
    ctx.fillStyle = fired ? ON_COLOUR : l.alert.enabled ? p.text : p.muted;
    ctx.save();
    ctx.beginPath();
    ctx.rect(b.x + ICON, b.y, textWidth, b.h);
    ctx.clip();
    ctx.fillText(l.title, b.x + ICON, mid);
    ctx.restore();
    const x = b.x + b.w - CLOSE / 2 - 1;
    ctx.strokeStyle = fired ? ON_COLOUR : hot === 'close' ? p.text : p.muted;
    ctx.lineWidth = hot === 'close' ? 2 : 1.3;
    ctx.beginPath();
    ctx.moveTo(x - 3, mid - 3.5);
    ctx.lineTo(x + 3, mid + 2.5);
    ctx.moveTo(x + 3, mid - 3.5);
    ctx.lineTo(x - 3, mid + 2.5);
    ctx.stroke();
  }

  /** One small mark for everything the scale does not show on that side. */
  private edge(ctx: CanvasRenderingContext2D, out: readonly Level[], width: number, y: number, arrow: string): Box | null {
    if (out.length === 0) return null;
    const alerts = new Set(out.map((l) => l.alert.id)).size;
    const text = `${arrow} ${alerts}`;
    const w = ICON + ctx.measureText(text).width + 6;
    const b = { x: width - LABEL_RIGHT - w, y, w, h: LABEL_H };
    const fired = out.some((l) => justFired(l.alert.id));
    const colour = fired || out.some((l) => l.alert.enabled) ? this.c.settings.get().trading.alertColor : this.c.palette().muted;
    drawPill(ctx, b, fired ? colour : this.c.palette().bg, colour, this.hot?.part === (arrow === '↑' ? 'above' : 'below'));
    drawBell(ctx, b.x + 4, Math.round(b.y) + 3.5, fired ? ON_COLOUR : colour);
    ctx.fillStyle = fired ? ON_COLOUR : this.c.palette().text;
    ctx.fillText(text, b.x + ICON, y + LABEL_H / 2 + 0.5);
    return b;
  }

  hit(p: PointerInfo): LayerHit | null {
    const slop = p.touch ? 8 : 0;
    // Labels lie over lines, and the ones drawn last over the others.
    for (const { level, box } of this.laid.lines.slice().reverse()) {
      if (!inBox(box, p.paneX, p.paneY, slop)) continue;
      return { part: p.paneX >= box.x + box.w - CLOSE ? 'close' : 'label', levels: [level] };
    }
    for (const part of ['above', 'below'] as const) {
      if (this.laid[part].length > 0 && inBox(this.edges[part], p.paneX, p.paneY, slop)) return { part, levels: this.laid[part] };
    }
    let best = p.touch ? 14 : 5;
    let near: Level | null = null;
    for (const { level, y } of this.laid.lines) {
      const d = Math.abs(y - p.paneY);
      if (d <= best) [best, near] = [d, level];
    }
    return near && { part: 'line', levels: [near] };
  }

  hover(h: LayerHit | null): void {
    const next = h ? { id: h.part === 'above' || h.part === 'below' ? '' : h.levels[0].alert.id, part: h.part } : null;
    if (next?.id === this.hot?.id && next?.part === this.hot?.part) return;
    this.hot = next;
    this.redraw();
  }

  /** For tests: what was drawn last. */
  get layout(): Layout {
    return this.laid;
  }
}

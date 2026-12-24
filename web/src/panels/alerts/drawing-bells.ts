import type { IPrimitivePaneView, ISeriesPrimitive, SeriesAttachedParameter, Time } from 'lightweight-charts';
import type { ChartController } from '../../chart/controller';
import { eventMarksOf } from '../../chart/events/marks';
import { MAIN } from '../../chart/panes';
import { HIT, type ChartPlugin } from '../../chart/plugins';
import type { PointerInfo } from '../../chart/pointer';
import { FONT } from '../../chart/theme';
import { commands } from '../../core/commands';
import type { Unsub } from '../../core/events';
import { t } from '../../core/i18n';
import { clipLine, type Pt } from '../../drawing/geometry';
import type { AlertDrawing, AlertItem } from '../../net/types';
import { drawingsOf, drawingSource } from './drawings';
import { alertName } from './format';
import { ratioPrice } from './fib';
import { justFired, onFired, shown } from './just-fired';
import { LABEL_H, LABEL_RIGHT, type Box } from './levels';
import { drawBell, drawPill, inBox, ON_COLOUR, type Target } from './line-layer';
import './messages';
import { alerts } from './service';

const W = 22;
const TEXT = `11px ${FONT}`;

interface Place {
  x(t: number): number;
  y(p: number): number;
  w: number;
  h: number;
  log?: boolean;
}

/** Most of the way to the right end of what is seen of a line, off its handles. */
function along(a: Pt, b: Pt, left: boolean, right: boolean, c: Place): Pt | null {
  const seen = clipLine(a, b, left, right, c.w, c.h, -W / 2);
  if (!seen) return null;
  const [p, q] = seen[0].x <= seen[1].x ? seen : [seen[1], seen[0]];
  const k = q.x - p.x > 6 * W ? 0.8 : 0.5;
  return { x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k };
}

/** Where on a drawing the bell of its alert is; null when that is out of sight. */
export function bellAt(d: AlertDrawing, c: Place): Pt | null {
  const at = d.points.map((p) => ({ x: c.x(p.t), y: c.y(p.p) }));
  const [a, b, third] = at;
  if (!a) return null;
  // Beside the labels of the price alerts, not under them
  const flat = (y: number, from: number, to: number): Pt | null => (y < 0 || y > c.h ? null : along({ x: Math.max(from, 0), y }, { x: Math.min(to, c.w - LABEL_RIGHT), y }, false, false, c));
  switch (d.shape) {
    case 'level':
      return flat(a.y, d.extendLeft ? 0 : a.x, c.w);
    case 'vwap': // where it begins
      return a.x < 0 || a.x > c.w || a.y < 0 || a.y > c.h ? null : a;
    case 'time':
      return a.x < 0 || a.x > c.w ? null : { x: a.x, y: c.h - LABEL_H / 2 - 4 };
    case 'plan':
      return b ? flat(a.y, Math.min(a.x, b.x), Math.max(a.x, b.x)) : null;
    case 'levels': {
      if (!b || d.level === undefined) return null;
      const xs = at.map((x) => x.x);
      return flat(c.y(ratioPrice(d, d.level)), d.extendLeft ? 0 : Math.min(...xs), d.extendRight ? c.w : Math.max(...xs));
    }
    case 'box': {
      if (!b) return null;
      const y = d.edge === 'lower' ? Math.max(a.y, b.y) : d.edge === 'middle' ? (a.y + b.y) / 2 : Math.min(a.y, b.y);
      return flat(y, d.extendLeft ? 0 : Math.min(a.x, b.x), d.extendRight ? c.w : Math.max(a.x, b.x));
    }
    case 'channel': {
      if (!b || !third) return null;
      // The third point is on the other line, above or below the first one.
      const off = third.y - (a.y + ((b.y - a.y) * (third.x - a.x)) / (b.x - a.x || 1));
      const dy = d.edge === 'middle' ? off / 2 : (d.edge === 'lower') === off > 0 ? off : 0;
      return along({ x: a.x, y: a.y + dy }, { x: b.x, y: b.y + dy }, Boolean(d.extendLeft), Boolean(d.extendRight), c);
    }
    default:
      return b ? along(a, b, Boolean(d.extendLeft), Boolean(d.extendRight), c) : null;
  }
}

/** Which alerts wait at which drawing. */
export function byDrawing(list: readonly AlertItem[], symbol: string, onlyActive: boolean): Map<string, AlertItem[]> {
  const out = new Map<string, AlertItem[]>();
  for (const a of list) {
    if (a.symbol !== symbol || a.watchlist || !shown(a, onlyActive)) continue;
    const ids = new Set(a.conditions.flatMap((c) => [c.right, c.right2]).flatMap((o) => (o?.type === 'drawing' && o.drawing?.id ? [o.drawing.id] : [])));
    for (const id of ids) out.set(id, [...(out.get(id) ?? []), a]);
  }
  return out;
}

interface Bell {
  drawing: string;
  alerts: AlertItem[];
  box: Box;
}

/** A bell on each drawing that has an alert: a click edits it. */
export class DrawingBellsPlugin implements ChartPlugin, ISeriesPrimitive<Time> {
  readonly id = 'drawing-bells';
  private c!: ChartController;
  private of = new Map<string, AlertItem[]>();
  /** What was drawn last */
  bells: Bell[] = [];
  private hot = '';
  private update: (() => void) | null = null;

  attached(p: SeriesAttachedParameter<Time>): void {
    this.update = p.requestUpdate;
  }

  detached(): void {
    this.update = null;
  }

  paneViews = (): readonly IPrimitivePaneView[] => [{ zOrder: () => 'top', renderer: () => ({ draw: this.draw }) }];

  /** Drawings are asked where they are at each picture: they move while they are dragged. */
  private lay(ctx: CanvasRenderingContext2D): Bell[] {
    const m = drawingsOf(this.c);
    const place = this.of.size > 0 && !this.c.replay && this.c.settings.get().trading.alertLines ? m?.context() : null;
    if (!m || !place) return [];
    return m.drawings(MAIN).flatMap((d) => {
      const mine = this.of.get(d.id);
      const now = mine && drawingSource(d, undefined, place.log);
      if (!now) return [];
      const own = mine[0].conditions.flatMap((c) => [c.right, c.right2]).find((o) => o?.drawing?.id === d.id)?.drawing;
      const at = bellAt({ ...now, edge: own?.edge, level: own?.level ?? now.level }, place);
      if (!at) return [];
      const w = mine.length > 1 ? W + 2 + ctx.measureText(String(mine.length)).width : W;
      const lift = now.shape === 'time' ? (eventMarksOf(this.c)?.stackAt(at.x, W / 2) ?? 0) : 0;
      return [{ drawing: d.id, alerts: mine, box: { x: Math.round(at.x - w / 2), y: Math.round(at.y - LABEL_H / 2 - lift), w, h: LABEL_H } }];
    });
  }

  private readonly draw = (target: Target): void => {
    target.useMediaCoordinateSpace(({ context: ctx }) => {
      ctx.save();
      ctx.font = TEXT;
      ctx.textBaseline = 'middle';
      this.bells = this.lay(ctx);
      const p = this.c.palette();
      for (const { box, alerts: mine, drawing } of this.bells) {
        const fired = mine.some((a) => justFired(a.id));
        const colour = fired || mine.some((a) => a.enabled) ? this.c.settings.get().trading.alertColor : p.muted;
        drawPill(ctx, box, fired ? colour : p.bg, colour, this.hot === drawing);
        drawBell(ctx, box.x + 5.5, box.y + 3.5, fired ? ON_COLOUR : colour);
        if (mine.length < 2) continue;
        ctx.fillStyle = fired ? ON_COLOUR : p.text;
        ctx.fillText(String(mine.length), box.x + W - 3, box.y + LABEL_H / 2 + 0.5);
      }
      ctx.restore();
    });
  };

  private hit = (p: PointerInfo | null): Bell | undefined =>
    p?.area === 'pane' && p.pane === MAIN ? [...this.bells].reverse().find((b) => inBox(b.box, p.paneX, p.paneY, p.touch ? 8 : 0)) : undefined;

  attach(c: ChartController): Unsub {
    this.c = c;
    const read = (): void => {
      this.of = byDrawing(alerts.list, c.symbol, c.settings.get().trading.alertActive);
      this.update?.();
    };
    const off = [
      c.panes.attachPrimitive(MAIN, this),
      alerts.events.on('changed', read),
      onFired(() => c.symbol, read),
      ...(['symbol', 'settings', 'theme'] as const).map((k) => c.events.on(k, read)),
      c.addHitTester({
        order: HIT.bell,
        test: (p) => {
          const b = this.hit(p);
          return b
            ? { target: 'alertLine', ids: b.alerts.map((a) => a.id), title: b.alerts.length > 1 ? t('alert.onDrawing', { n: b.alerts.length }) : alertName(b.alerts[0]), cursor: 'pointer' }
            : null;
        },
      }),
      c.events.on('click', (p) => {
        const b = this.hit(p);
        if (b) commands.run(b.alerts.length > 1 ? 'alert.locate' : 'alert.edit', { chart: c, ids: b.alerts.map((a) => a.id) });
      }),
      c.pointer.use(
        {
          clicks: true,
          hover: (p) => {
            const id = this.hit(p)?.drawing ?? '';
            if (id !== this.hot) {
              this.hot = id;
              this.update?.();
            }
            return null;
          },
          // Otherwise the press would choose the drawing below.
          down: (p) => p.button === 0 && this.hit(p) !== undefined,
        },
        { order: HIT.bell },
      ),
    ];
    read();
    // The drawings may still be on their way.
    queueMicrotask(() => {
      const m = drawingsOf(c);
      if (m) off.push(m.events.on('changed', () => this.update?.()));
    });
    return () => off.forEach((f) => f());
  }
}

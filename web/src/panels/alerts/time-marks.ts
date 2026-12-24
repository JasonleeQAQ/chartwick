import type { IPrimitivePaneView, ISeriesPrimitive, ISeriesPrimitiveAxisView, SeriesAttachedParameter, Time } from 'lightweight-charts';
import type { ChartController } from '../../chart/controller';
import { eventMarksOf } from '../../chart/events/marks';
import { MAIN } from '../../chart/panes';
import { HIT, type ChartPlugin } from '../../chart/plugins';
import type { PointerInfo } from '../../chart/pointer';
import type { Unsub } from '../../core/events';
import { t } from '../../core/i18n';
import { formatDateTime } from '../../core/time';
import type { AlertItem } from '../../net/types';
import { toast } from '../../ui/toast';
import { alertName, timeText, zoneNow } from './format';
import { justFired, onFired, shown } from './just-fired';
import { LABEL_H } from './levels';
import { drawBell, drawPill, inBox, ON_COLOUR, type Target } from './line-layer';
import './messages';
import { alerts } from './service';

interface Mark {
  alert: AlertItem;
  at: number;
}

const W = 22;

/** Times alerts wait for as upright lines with a bell. An alert on a vertical line has that line already. */
export class AlertTimesPlugin implements ChartPlugin, ISeriesPrimitive<Time> {
  readonly id = 'alert-times';
  private c!: ChartController;
  private marks: Mark[] = [];
  private axis: ISeriesPrimitiveAxisView[] = [];
  private hot = '';
  private height = 0;
  private update: (() => void) | null = null;

  attached(p: SeriesAttachedParameter<Time>): void {
    this.update = p.requestUpdate;
  }

  detached(): void {
    this.update = null;
  }

  timeAxisViews = (): readonly ISeriesPrimitiveAxisView[] => this.axis;
  paneViews = (): readonly IPrimitivePaneView[] => [{ zOrder: () => 'top', renderer: () => ({ draw: this.draw }) }];

  /** Where a mark is, or null when it is out of sight. */
  private x(m: Mark): number | null {
    // Alerts watch the clock, which a chart in a replay does not have.
    if (this.c.replay) return null;
    const x = this.c.time.timeToX(m.at);
    return x === null || x < 0 || x > this.c.lwc.timeScale().width() ? null : x;
  }

  private colour = (m: Mark): string => (m.alert.enabled || justFired(m.alert.id) ? this.c.settings.get().trading.alertColor : this.c.palette().muted);
  /** Above the marks of events, which often stand for the very same moment */
  private box = (x: number) => ({ x: Math.round(x - W / 2), y: this.height - LABEL_H - 4 - (eventMarksOf(this.c)?.stackAt(x, W / 2) ?? 0), w: W, h: LABEL_H });

  private readonly draw = (target: Target): void => {
    if (this.marks.length === 0 || !this.c.settings.get().trading.alertLines) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize: { height } }) => {
      this.height = height;
      ctx.save();
      for (const m of this.marks) {
        const x = this.x(m);
        if (x === null) continue;
        const hot = this.hot === m.alert.id;
        const fired = justFired(m.alert.id);
        const b = this.box(x);
        ctx.strokeStyle = this.colour(m);
        ctx.lineWidth = hot ? 2 : 1;
        ctx.setLineDash(fired ? [] : m.alert.enabled ? [6, 4] : [2, 4]);
        ctx.beginPath();
        ctx.moveTo(Math.round(x) + 0.5, 0);
        ctx.lineTo(Math.round(x) + 0.5, b.y);
        ctx.stroke();
        ctx.setLineDash([]);
        drawPill(ctx, b, fired ? this.colour(m) : this.c.palette().bg, this.colour(m), hot);
        drawBell(ctx, b.x + 5.5, b.y + 3.5, fired ? ON_COLOUR : this.colour(m));
      }
      ctx.restore();
    });
  };

  private hit(p: PointerInfo): { mark: Mark; bell: boolean } | null {
    if (p.area !== 'pane' || p.pane !== MAIN || !this.c.settings.get().trading.alertLines) return null;
    let best = p.touch ? 14 : 5;
    let near: Mark | null = null;
    for (const mark of this.marks) {
      const x = this.x(mark);
      if (x === null) continue;
      if (inBox(this.box(x), p.paneX, p.paneY, p.touch ? 8 : 0)) return { mark, bell: true };
      const d = Math.abs(x - p.paneX);
      if (d <= best) [best, near] = [d, mark];
    }
    return near && { mark: near, bell: false };
  }

  attach(c: ChartController): Unsub {
    this.c = c;
    let drag: { mark: Mark; from: number; x: number; moved: boolean } | null = null;

    const draw = (): void => {
      if (drag) return;
      const { alertLines, alertActive } = c.settings.get().trading;
      this.marks = alertLines
        ? alerts.list.flatMap((alert) => {
            const { left, right } = alert.conditions[0];
            return left.type === 'time' && right?.type === 'time' && right.at && alert.symbol === c.symbol && shown(alert, alertActive) ? [{ alert, at: right.at }] : [];
          })
        : [];
      this.axis = this.marks.map((m) => ({
        coordinate: () => this.x(m) ?? -200,
        text: () => formatDateTime(m.at, { zone: c.zone() }),
        textColor: () => ON_COLOUR,
        backColor: () => this.colour(m),
        visible: () => c.settings.get().trading.alertLabels && this.x(m) !== null,
        tickVisible: () => false,
      }));
      this.update?.();
    };

    const setTime = (id: string, at: number): void => {
      void alerts.patch(id, { conditions: [{ left: { type: 'time' }, op: 'reaches', right: { type: 'time', at } }] }).catch((err: Error) => {
        toast({ title: t('common.failed', { error: err.message }), kind: 'error' });
        draw();
      });
    };

    const off = [
      c.panes.attachPrimitive(MAIN, this),
      alerts.events.on('changed', draw),
      onFired(() => c.symbol, draw),
      ...(['symbol', 'settings', 'theme'] as const).map((k) => c.events.on(k, draw)),
      c.addHitTester({
        order: HIT.line,
        test: (p) => {
          const h = this.hit(p);
          return h && { target: 'alertLine', ids: [h.mark.alert.id], title: alertName(h.mark.alert), cursor: h.bell ? 'pointer' : 'ew-resize', open: 'alert.edit' };
        },
      }),
      c.pointer.use(
        {
          clicks: true,
          escape: true,
          hover: (p) => {
            const id = (p && this.hit(p)?.mark.alert.id) ?? '';
            if (id !== this.hot) {
              this.hot = id;
              this.update?.();
            }
            return null;
          },
          down: (p) => {
            const h = p.button === 0 ? this.hit(p) : null;
            // A finger scrolls the chart; it moves the line only by its bell.
            if (!h || (p.touch && !h.bell)) return false;
            drag = { mark: h.mark, from: h.mark.at, x: p.paneX, moved: false };
            return true;
          },
          move: (p) => {
            if (!drag || (!drag.moved && Math.abs(p.paneX - drag.x) < 3)) return;
            const to = c.time.snapX(p.paneX)?.time;
            if (to === undefined || to <= Date.now() / 1000) return;
            drag.moved = true;
            drag.mark.at = to;
            this.update?.();
          },
          up: () => {
            const d = drag;
            drag = null;
            if (!d?.moved || d.mark.at === d.from) return draw();
            const { id } = d.mark.alert;
            const [from, to] = [d.from, d.mark.at];
            setTime(id, to);
            c.undo.push({ label: t('alert.time.moved', { time: timeText(to, zoneNow(c)) }), undo: () => setTime(id, from), redo: () => setTime(id, to) });
          },
          cancel: () => {
            drag = null;
            draw();
          },
        },
        { order: HIT.line },
      ),
    ];
    draw();
    return () => off.forEach((f) => f());
  }
}

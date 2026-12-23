import type { IPrimitivePaneRenderer, ISeriesPrimitive, Time } from 'lightweight-charts';
import { isIntraday, wallClock } from '../../core/time';
import type { ChartController } from '../controller';
import type { ChartPlugin } from '../plugins';
import { dashOf } from '../theme';

/** A vertical line where a new trading day starts (intraday intervals only). */
export class SessionBreaksPlugin implements ChartPlugin {
  readonly id = 'session-breaks';

  attach(c: ChartController): () => void {
    /** Indices of the first bar of each day */
    let starts: number[] = [];
    let update: (() => void) | null = null;
    const collect = (): void => {
      starts = [];
      if (!c.settings.get().events.sessionBreaks || !isIntraday(c.tf)) return;
      const zone = c.info?.timezone ?? c.zone();
      let day = -1;
      c.data.bars.forEach((b, i) => {
        const d = wallClock(b.srcFrom, zone).getUTCDate();
        if (day >= 0 && d !== day) starts.push(i);
        day = d;
      });
    };
    const refresh = (): void => {
      collect();
      update?.();
    };
    const renderer: IPrimitivePaneRenderer = {
      draw: (target) => {
        if (starts.length === 0) return;
        const s = c.settings.get().events;
        target.useBitmapCoordinateSpace(({ context: ctx, bitmapSize, horizontalPixelRatio: hpr, verticalPixelRatio: vpr }) => {
          ctx.strokeStyle = s.sessionColor;
          ctx.lineWidth = Math.max(1, Math.floor(hpr));
          ctx.setLineDash(dashOf(s.sessionStyle).map((d) => d * vpr));
          ctx.beginPath();
          for (const i of starts) {
            const at = c.time.logicalToX(i - 0.5);
            if (at === null) continue;
            const x = Math.round(at * hpr) + 0.5;
            if (x < 0 || x > bitmapSize.width) continue;
            ctx.moveTo(x, 0);
            ctx.lineTo(x, bitmapSize.height);
          }
          ctx.stroke();
          ctx.setLineDash([]);
        });
      },
    };
    const make = (): ISeriesPrimitive<Time> => ({
      attached: (p) => (update = p.requestUpdate),
      paneViews: () => [{ zOrder: () => 'bottom', renderer: () => renderer }],
    });
    const attached = new Map<string, () => void>();
    const syncPanes = (): void => {
      for (const id of c.panes.ids()) {
        if (!attached.has(id)) attached.set(id, c.panes.attachPrimitive(id, make()));
      }
      for (const [id, off] of attached) {
        if (c.panes.has(id)) continue;
        off();
        attached.delete(id);
      }
    };
    const off = [
      c.events.on('bars', (ch) => {
        if (ch.reason !== 'live' || ch.from === c.data.length - 1) refresh();
      }),
      c.events.on('settings', refresh),
      c.events.on('info', refresh),
      c.events.on('panes', syncPanes),
    ];
    syncPanes();
    collect();
    return () => {
      off.forEach((f) => f());
      attached.forEach((f) => f());
    };
  }
}

import type { IPrimitivePaneRenderer, ISeriesPrimitive, Time } from 'lightweight-charts';
import { isIntraday } from '../../core/time';
import type { ChartController } from '../controller';
import type { ChartPlugin } from '../plugins';
import { clockOf, type SessionClock } from '../sessions';

interface Run {
  from: number;
  to: number;
  kind: 'pre' | 'post';
}

/** Neighbouring bars outside regular hours, as runs of indices. */
export function shadeRuns(times: readonly number[], clock: SessionClock): Run[] {
  const out: Run[] = [];
  if (!clock.known) return out;
  times.forEach((sec, i) => {
    const p = clock.phase(sec);
    if (p === 'regular' || p === 'closed') return;
    const last = out.at(-1);
    if (last && last.to === i - 1 && last.kind === p) last.to = i;
    else out.push({ from: i, to: i, kind: p });
  });
  return out;
}

/** Tints the background of bars before and after regular hours. */
export class SessionShadePlugin implements ChartPlugin {
  readonly id = 'session-shade';

  attach(c: ChartController): () => void {
    let runs: Run[] = [];
    let clock = clockOf(c.info);
    const updates = new Set<() => void>();
    const refresh = (): void => {
      const on = c.settings.get().events.sessionShade && isIntraday(c.tf);
      runs = on ? shadeRuns(c.data.bars.map((b) => b.srcFrom), clock) : [];
      updates.forEach((f) => f());
    };
    const renderer: IPrimitivePaneRenderer = {
      draw: (target) => {
        if (runs.length === 0) return;
        const s = c.settings.get().events;
        target.useBitmapCoordinateSpace(({ context: ctx, bitmapSize, horizontalPixelRatio: hpr }) => {
          for (const r of runs) {
            const a = c.time.logicalToX(r.from - 0.5);
            const b = c.time.logicalToX(r.to + 0.5);
            if (a === null || b === null || b * hpr < 0 || a * hpr > bitmapSize.width) continue;
            const x = Math.round(a * hpr);
            ctx.fillStyle = r.kind === 'pre' ? s.preColor : s.postColor;
            ctx.fillRect(x, 0, Math.round(b * hpr) - x, bitmapSize.height);
          }
        });
      },
    };
    const make = (): ISeriesPrimitive<Time> => {
      let own: (() => void) | null = null;
      return {
        attached: (p) => updates.add((own = p.requestUpdate)),
        detached: () => void (own && updates.delete(own)),
        paneViews: () => [{ zOrder: () => 'bottom', renderer: () => renderer }],
      };
    };
    const attached = new Map<string, () => void>();
    const syncPanes = (): void => {
      for (const id of c.panes.ids()) if (!attached.has(id)) attached.set(id, c.panes.attachPrimitive(id, make()));
      for (const [id, off] of attached) {
        if (c.panes.has(id)) continue;
        off();
        attached.delete(id);
      }
    };
    let count = 0;
    const off = [
      c.events.on('bars', (ch) => {
        if (ch.reason === 'live' && c.data.length === count) return;
        count = c.data.length;
        refresh();
      }),
      c.events.on('settings', refresh),
      c.events.on('info', (info) => {
        clock = clockOf(info);
        refresh();
      }),
      c.events.on('panes', syncPanes),
    ];
    syncPanes();
    return () => {
      off.forEach((f) => f());
      attached.forEach((f) => f());
    };
  }
}

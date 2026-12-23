import type { PointerHandler } from '../chart/pointer';
import { commands } from '../core/commands';
import type { Unsub } from '../core/events';
import { withAlpha } from '../ui/color';
import { smoothPts, type Pt } from './geometry';
import type { DrawingManager } from './manager';
import { session } from './session';
import { poly, type Shape } from './shapes';
import { RED } from './style';

const STAY = 3000;
const FADE = 700;

interface Trace {
  pane: string;
  pts: Pt[];
  /** When the button was let go; 0 while drawing */
  end: number;
}

/** Writing with Alt held, for showing something to somebody: it stays on the screen for some seconds and is not stored. */
export class Ink {
  private traces: Trace[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly m: DrawingManager) {}

  use(): Unsub {
    const handler: PointerHandler = {
      down: (p, ev) => {
        // With Ctrl too it opens the menu of the price (chart/plugins/plus.ts).
        if (!p.alt || p.ctrl || ev.button !== 0 || p.area !== 'pane' || session.tool) return false;
        this.traces.push({ pane: p.pane, pts: [{ x: p.paneX, y: p.paneY }], end: 0 });
        return true;
      },
      move: (p) => {
        const now = this.traces.at(-1);
        if (now?.end !== 0) return;
        now.pts.push(this.m.interact.local(p, now.pane));
        this.m.redraw();
      },
      up: (p) => {
        const still = this.traces.at(-1)?.pts.every((a) => Math.hypot(a.x - p.paneX, a.y - p.paneY) < 4);
        this.finish();
        // Not a stroke but a click: in a layout of several charts it shows this one alone, and again all of them.
        if (still && commands.enabled('layout.maximise')) commands.run('layout.maximise', { chart: this.m.c });
      },
      cancel: () => this.finish(),
    };
    const off = this.m.c.pointer.use(handler, { order: -1 });
    return () => {
      off();
      if (this.timer) clearTimeout(this.timer);
      this.traces = [];
    };
  }

  private finish(): void {
    const now = this.traces.at(-1);
    if (now?.end !== 0) return;
    now.end = performance.now();
    this.tick();
  }

  /** Redraws only while something is fading. */
  private tick = (): void => {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const now = performance.now();
    this.traces = this.traces.filter((k) => k.end === 0 || now - k.end < STAY + FADE);
    this.m.redraw();
    const next = Math.min(...this.traces.filter((k) => k.end > 0).map((k) => k.end + STAY - now));
    if (Number.isFinite(next)) this.timer = setTimeout(this.tick, Math.max(30, next));
  };

  shapes(pane: string): Shape[] {
    const now = performance.now();
    return this.traces
      .filter((k) => k.pane === pane && k.pts.length > 1)
      .map((k) => {
        const left = k.end === 0 ? 1 : Math.max(0, Math.min(1, (k.end + STAY + FADE - now) / FADE));
        return poly(smoothPts(k.pts), { stroke: { color: withAlpha(RED, left), width: 3 }, hit: false });
      });
  }
}

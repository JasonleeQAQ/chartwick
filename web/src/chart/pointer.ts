import type { Unsub } from '../core/events';
import { held } from '../ui/held';
import type { ChartController } from './controller';
import { MAIN } from './panes';

export interface PointerInfo {
  /** Relative to the chart's root */
  x: number;
  y: number;
  clientX: number;
  clientY: number;
  area: 'pane' | 'priceAxis' | 'timeAxis';
  side?: 'left' | 'right';
  pane: string;
  /** Relative to the pane */
  paneX: number;
  paneY: number;
  /** Exact price at the pointer in the pane's scale */
  price: number | null;
  /** Source time at the pointer (between bars: interpolated) */
  time: number | null;
  logical: number | null;
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
  touch: boolean;
  button: number;
}

/**
 * Gets pointer events of the panes before Lightweight Charts does. `down` returning
 * true takes the whole gesture: the chart does not scroll and no one else sees it.
 */
export interface PointerHandler {
  /** A press it took that did not move still counts as a click on the chart */
  clicks?: boolean;
  down?(p: PointerInfo, ev: PointerEvent): boolean;
  move?(p: PointerInfo, ev: PointerEvent): void;
  up?(p: PointerInfo, ev: PointerEvent): void;
  /** The gesture was taken away (second finger, lost pointer) */
  cancel?(): void;
  /** Escape gives the gesture up: `cancel` is called, and whatever still comes of it reaches no one. */
  escape?: boolean;
  /** Movement without a button. A string sets the cursor and ends the search. */
  hover?(p: PointerInfo | null): string | null;
  /** A right click: true when it was used up (e.g. it ended a drawing), then no menu opens. */
  menu?(p: PointerInfo): boolean;
}

/** Who is asked first; the numbers match those of the hit testers. */
export interface PointerOrder {
  /** Smaller is asked first: an active tool 0, drawings 10, lines 20, everything else 50 */
  order?: number;
}

/** A finger that stays longer wants the crosshair, or a menu. */
const TAP_MS = 240;
const TAP_SLOP = 8;

const SWALLOW = ['mousedown', 'mouseup', 'mousemove', 'touchstart', 'touchmove', 'touchend'] as const;

interface Gesture {
  id: number;
  handler: PointerHandler;
  /** The button is up again, only the click events are still to come */
  over?: boolean;
}

export class PointerRouter {
  private chain: Array<{ h: PointerHandler; order: number }> = [];
  private handlers: PointerHandler[] = [];
  private active: Gesture | null = null;
  private down: { x: number; y: number } | null = null;
  /** One finger that went down and may go up again as a tap */
  private tap: { id: number; at: number } | null = null;
  /** The last tap, whose own click event would be a second one */
  private tapped = -Infinity;
  private rect: DOMRect | null = null;
  /** Where the mouse rests over the canvas */
  private at: { x: number; y: number } | null = null;
  private readonly off: Unsub[] = [];

  constructor(
    private readonly c: ChartController,
    private readonly root: HTMLElement,
  ) {
    const on = <K extends keyof HTMLElementEventMap>(
      type: K,
      fn: (ev: HTMLElementEventMap[K]) => void,
      opts: AddEventListenerOptions = { capture: true },
    ): void => {
      root.addEventListener(type, fn, opts);
      this.off.push(() => root.removeEventListener(type, fn, opts));
    };
    on('pointerenter', () => (this.rect = null));
    on('pointerdown', (ev) => this.onDown(ev));
    on('pointermove', (ev) => this.onMove(ev));
    on('pointerup', (ev) => this.onUp(ev));
    on('pointercancel', () => this.cancel());
    on('pointerleave', () => {
      this.at = null;
      this.hover(null);
    }, {});
    for (const type of SWALLOW) {
      on(
        type,
        (ev) => {
          if (!this.active && !(this.c.stale && this.onCanvas(ev))) return;
          ev.stopPropagation();
          if (ev.cancelable) ev.preventDefault();
        },
        { capture: true, passive: false },
      );
    }
    on('click', (ev) => this.onClick(ev, 'click'));
    on('dblclick', (ev) => this.onClick(ev, 'dblclick'));
  }

  use(h: PointerHandler, { order = 50 }: PointerOrder = {}): Unsub {
    const set = (chain: typeof this.chain): void => {
      this.chain = chain.sort((a, b) => a.order - b.order);
      this.handlers = this.chain.map((x) => x.h);
    };
    set([...this.chain, { h, order }]);
    return () => {
      if (this.active?.handler === h) this.cancel();
      set(this.chain.filter((x) => x.h !== h));
    };
  }

  /** Did a handler use up this right click? */
  takesMenu(p: PointerInfo): boolean {
    return this.handlers.some((h) => h.menu?.(p) ?? false);
  }

  destroy(): void {
    this.cancel();
    this.off.forEach((f) => f());
  }

  /** Call when the root moved or changed its size. */
  invalidate(): void {
    this.rect = null;
  }

  /** Where the chart is in the window. Kept until it may have moved: measuring at every move costs a layout each time. */
  box(): DOMRect {
    return (this.rect ??= this.root.getBoundingClientRect());
  }

  /** Where a client position is on the chart. */
  locate(clientX: number, clientY: number, ev?: MouseEvent): PointerInfo {
    const box = this.box();
    const x = clientX - box.left;
    const y = clientY - box.top;
    const { c } = this;
    const rects = c.panes.rects();
    const last = rects[rects.length - 1];
    const pane = rects.find((r) => y < r.top + r.height + 1) ?? last;
    const plotX = x - (pane?.left ?? 0);
    const width = pane?.width ?? 0;
    const area =
      last && y > last.top + last.height ? 'timeAxis' : plotX < 0 || plotX > width ? 'priceAxis' : 'pane';
    const id = pane?.id ?? MAIN;
    const paneY = y - (pane?.top ?? 0);
    return {
      x,
      y,
      clientX,
      clientY,
      area,
      side: area === 'priceAxis' ? (plotX < 0 ? 'left' : 'right') : undefined,
      pane: id,
      paneX: plotX,
      paneY,
      price: area === 'timeAxis' ? null : c.panes.yToPrice(id, paneY),
      time: area === 'priceAxis' ? null : c.time.xToTime(plotX),
      logical: area === 'priceAxis' ? null : c.time.xToLogical(plotX),
      shift: ev?.shiftKey ?? false,
      alt: ev?.altKey ?? false,
      ctrl: ev ? ev.ctrlKey || ev.metaKey : false,
      touch: (ev as PointerEvent | undefined)?.pointerType === 'touch',
      button: ev?.button ?? 0,
    };
  }

  /** What is under the mouse now, for keys that do something there. */
  here(): PointerInfo | null {
    this.rect = null;
    return this.at && this.locate(this.at.x, this.at.y);
  }

  /** Buttons and legends on top of the canvas handle their own events. */
  private onCanvas(ev: Event): boolean {
    return !(ev.target as Element).closest?.('[data-over-chart]');
  }

  /** While the bars of another symbol are still there the chart takes nothing: what one points at is not what the title says. */
  private foreign(ev: Event): boolean {
    if (!this.c.stale) return false;
    this.cancel();
    ev.stopPropagation();
    return true;
  }

  private onDown(ev: PointerEvent): void {
    this.rect = null;
    this.tap = null;
    if (!this.onCanvas(ev) || this.foreign(ev)) return;
    if (ev.pointerType === 'touch' && ev.isPrimary) this.tap = { id: ev.pointerId, at: ev.timeStamp };
    // On a busy page the next press can come before the timer that ends the last gesture.
    if (this.active?.over) this.active = null;
    if (this.active) {
      if (ev.pointerId !== this.active.id) this.cancel();
      return;
    }
    this.down = { x: ev.clientX, y: ev.clientY };
    if (this.handlers.length === 0) return;
    const p = this.locate(ev.clientX, ev.clientY, ev);
    for (const h of this.handlers) {
      if (!h.down?.(p, ev)) continue;
      const gesture: Gesture = { id: ev.pointerId, handler: h };
      this.active = gesture;
      held.give = h.escape
        ? () => {
            // The button is still down: what comes of it goes nowhere.
            gesture.handler = {};
            h.cancel?.();
          }
        : undefined;
      ev.preventDefault();
      ev.stopPropagation();
      try {
        this.root.setPointerCapture(ev.pointerId);
      } catch {
        // A pointer that is already gone cannot be captured; the gesture then ends with pointercancel.
      }
      return;
    }
  }

  private onMove(ev: PointerEvent): void {
    this.at = ev.pointerType === 'mouse' && this.onCanvas(ev) ? { x: ev.clientX, y: ev.clientY } : null;
    if (this.onCanvas(ev) && this.foreign(ev)) return this.hover(null);
    if (this.active && !this.active.over) {
      if (ev.pointerId !== this.active.id) return;
      ev.stopPropagation();
      this.active.handler.move?.(this.locate(ev.clientX, ev.clientY, ev), ev);
      return;
    }
    if (ev.buttons === 0 && ev.pointerType !== 'touch') {
      this.hover(this.onCanvas(ev) ? this.locate(ev.clientX, ev.clientY, ev) : null);
    }
  }

  private hover(p: PointerInfo | null): void {
    let cursor: string | null = null;
    for (const h of this.handlers) {
      const want: string | null = h.hover?.(cursor === null ? p : null) ?? null;
      cursor ??= want;
    }
    this.setCursor(cursor);
  }

  setCursor(cursor: string | null): void {
    this.root.classList.toggle('has-cursor', cursor !== null);
    if (cursor) this.root.style.setProperty('--cursor', cursor);
  }

  private onUp(ev: PointerEvent): void {
    const gesture = this.active;
    if (!gesture) return this.endTap(ev);
    if (gesture.over || ev.pointerId !== gesture.id) return;
    ev.stopPropagation();
    gesture.over = true;
    held.give = undefined;
    gesture.handler.up?.(this.locate(ev.clientX, ev.clientY, ev), ev);
    if (gesture.handler.clicks) this.endTap(ev);
    // The compatibility mouse events of this gesture still follow in the same task.
    setTimeout(() => {
      if (this.active === gesture) this.active = null;
    }, 0);
  }

  /** Lightweight Charts cancels the touches of a tap, and with them the click the browser would send. */
  private endTap(ev: PointerEvent): void {
    const { tap, down } = this;
    this.tap = null;
    if (!tap || !down || tap.id !== ev.pointerId || ev.timeStamp - tap.at > TAP_MS) return;
    if (Math.hypot(ev.clientX - down.x, ev.clientY - down.y) > TAP_SLOP) return;
    this.tapped = ev.timeStamp;
    this.c.events.emit('click', this.locate(ev.clientX, ev.clientY, ev));
  }

  private cancel(): void {
    this.tap = null;
    const gesture = this.active;
    this.active = null;
    if (gesture) held.give = undefined;
    if (!gesture?.over) gesture?.handler.cancel?.();
  }

  private onClick(ev: MouseEvent, type: 'click' | 'dblclick'): void {
    if (!this.onCanvas(ev) || this.foreign(ev)) return;
    if (this.active) {
      ev.stopPropagation();
      if (!this.active.handler.clicks) return;
    }
    if (type === 'click' && ev.timeStamp - this.tapped < 700) return;
    if (this.down && Math.hypot(ev.clientX - this.down.x, ev.clientY - this.down.y) > 4) return;
    this.c.events.emit(type, this.locate(ev.clientX, ev.clientY, ev));
  }
}

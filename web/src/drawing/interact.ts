import { MAIN } from '../chart/panes';
import { HIT } from '../chart/plugins';
import type { PointerHandler, PointerInfo } from '../chart/pointer';
import type { Unsub } from '../core/events';
import { indicatorsOf } from '../indicators/manager';
import { backSteps } from '../ui/back';
import { withAlpha } from '../ui/color';
import { isTouch } from '../ui/dom';
import { books } from './book';
import type { GeoCtx } from './context';
import { Creator } from './create';
import { Cutter } from './cut';
import { dragHandle, moveBy, type Snap } from './edit';
import type { Pt } from './geometry';
import type { LayerHit } from './layer';
import type { DrawingManager } from './manager';
import { newId, type Anchor, type Drawing } from './model';
import { tool, type Handle } from './registry';
import { session } from './session';
import { line, rect, type Shape } from './shapes';
import { BLUE } from './style';
import { closeTextEditor } from './texteditor';
import { ZoomTool } from './zoom';

const SLOP = 3;
const TOUCH_SLOP = 8;
const WEAK = 16;
/** Radius of the partial eraser */
const CUT = 9;

interface Drag {
  hit: LayerHit;
  /** Exact time and price under the pointer at the start: they stay right when bars arrive meanwhile. */
  t0: number;
  p0: number;
  x: number;
  y: number;
  originals: Drawing[];
  now: Drawing[];
  moved: boolean;
  /** Ctrl was down at the start: a click toggles, a drag copies */
  ctrl: boolean;
  clone: boolean;
}

interface Box {
  kind: 'lasso' | 'zoom';
  pane: string;
  a: Pt;
  b: Pt;
}

/** What the pointer does on a chart: making, moving, selecting, erasing, measuring. */
export class Interaction {
  readonly creator: Creator;
  readonly zoom: ZoomTool;
  /** Touch: the place a tap puts the next point, moved by dragging anywhere */
  aim: { pane: string; x: number; y: number; in?: { w: number; h: number } } | null = null;
  private drag: Drag | null = null;
  private box: Box | null = null;
  /** Where the eraser was last */
  private erasing: PointerInfo | null = null;
  /** Where the mouse is, or the last tap was: some drawings say something of that place */
  private over: { pane: string; at: Pt; tapped?: { t: number; p: number } } | null = null;
  private readonly cutter: Cutter;
  /** The grip a finger has moved last */
  touched: { id: string; grip: string } | null = null;
  /** The last press was ours, so its click must not select again. */
  private took = false;
  /** Where the press began, relative to the chart's root */
  private press: { x: number; y: number; moved: boolean; aim: Pt | null } | null = null;
  private readonly off: Unsub[] = [];

  constructor(private readonly m: DrawingManager) {
    this.creator = new Creator(m, this);
    this.cutter = new Cutter(m);
    this.zoom = new ZoomTool(m.c);
    this.off.push(session.events.on('tool', () => this.toolChanged()));
  }

  destroy(): void {
    this.off.forEach((f) => f());
    closeTextEditor();
    this.creator.cancel();
  }

  private toolChanged(): void {
    if (session.tool) this.creator.clearRuler();
    this.creator.cancel();
    const r = this.m.c.panes.rect(MAIN);
    const aims = session.tool && session.tool !== 'eraser' && session.tool !== 'zoom' && !this.creator.freehand;
    this.aim = aims && isTouch() && r ? { pane: MAIN, x: r.width / 2, y: r.height / 2 } : null;
    // One crosshair is enough; the legend goes back to the newest bar.
    if (this.aim) this.m.c.syncCrosshair(null);
    this.setHover(null);
    this.m.c.pointer.setCursor(null);
    this.m.redraw();
  }

  handlers(): Unsub[] {
    const { pointer, events } = this.m.c;
    const tool: PointerHandler = {
      down: (p, ev) => this.toolDown(p, ev),
      move: (p) => this.toolMove(p),
      up: (p, ev) => this.toolUp(p, ev.timeStamp),
      cancel: () => this.toolCancel(),
      hover: (p) => this.toolHover(p),
      menu: (p) => this.takesMenu(p),
    };
    const body: PointerHandler = {
      clicks: true,
      down: (p, ev) => this.down(p, ev),
      move: (p) => this.move(p),
      up: (p) => this.up(p),
      cancel: () => this.cancelDrag(),
      hover: (p) => this.hover(p),
    };
    return [pointer.use(tool, { order: 0 }), pointer.use(body, { order: HIT.drawing }), events.on('click', (p) => this.click(p))];
  }

  /** Place of the pointer in a certain pane, also when it is over another one. */
  local(p: PointerInfo, pane: string): Pt {
    const r = this.m.c.panes.rect(pane);
    return { x: p.paneX, y: r ? p.y - r.top : p.paneY };
  }

  snap(pane: string, ctx: GeoCtx, ctrl: boolean, touch: boolean): Snap {
    const { c } = this.m;
    const magnet = session.magnetWith(ctrl);
    return {
      anchor: (at, exact) => {
        const time = ctx.t(at.x);
        const own = session.magnetPlots ? c.data.bars[ctx.index(time)] : undefined;
        const plots = own ? (indicatorsOf(c)?.valuesIn(pane, own.srcTo) ?? []) : [];
        if (magnet !== 'off' && (pane === MAIN || plots.length > 0)) {
          const bar = pane === MAIN ? ctx.bars[ctx.index(time)] : undefined;
          let best = magnet === 'strong' ? Infinity : touch ? WEAK * 1.5 : WEAK;
          let price: number | null = null;
          for (const v of bar ? [bar.open, bar.high, bar.low, bar.close, ...plots] : plots) {
            const d = Math.abs(ctx.y(v) - at.y);
            if (d < best) [best, price] = [d, v];
          }
          if (price !== null) return { t: time, p: price };
        }
        const raw = ctx.p(at.y);
        return { t: exact ? ctx.tf(at.x) : time, p: pane === MAIN && Number.isFinite(raw) ? c.roundToTick(raw) : raw };
      },
    };
  }

  // --- With a tool in hand (asked before everything else) ----------------------------

  private toolDown(p: PointerInfo, ev: PointerEvent): boolean {
    this.took = false;
    closeTextEditor();
    if (ev.button !== 0 || p.area !== 'pane') return false;
    const id = session.tool;
    const ctx = this.m.context(p.pane);
    if (!ctx) return false;
    const at = { x: p.paneX, y: p.paneY };
    const press = { x: p.x, y: p.y, moved: false, aim: null };
    if (this.creator.ruler === 'fixed') this.creator.clearRuler();
    if (!id) {
      if (this.creator.ruler !== 'open' && !(p.shift && !p.ctrl && !this.hitAt(p))) return false;
      this.press = press;
      this.creator.measureDown(p.pane, at, ctx, p);
      return (this.took = true);
    }
    this.took = true;
    this.press = press;
    if (id === 'eraser') {
      this.erasing = p;
      this.eraseAt(p);
    } else if (id === 'zoom') this.box = { kind: 'zoom', pane: p.pane, a: at, b: at };
    else if (p.touch && !this.creator.freehand) {
      this.aim ??= { pane: p.pane, ...at };
      this.press = { ...press, aim: { x: this.aim.x, y: this.aim.y } };
    } else {
      // The next point belongs to the pane of the first, also when it is set over another one.
      const pane = this.creator.pane ?? p.pane;
      this.creator.down(pane, this.local(p, pane), this.m.context(pane) ?? ctx, p, ev.timeStamp);
    }
    this.m.redraw();
    return true;
  }

  /** Makes a drawing of one point where the mouse is, with the magnet as a click would. */
  placeHere(id: string): void {
    const p = this.m.c.pointer.here();
    const ctx = p && this.m.context(p.pane);
    if (!ctx) return;
    session.setTool(id);
    this.creator.down(p.pane, { x: p.paneX, y: p.paneY }, ctx, p, performance.now());
    this.creator.up(p, false, performance.now());
    this.m.redraw();
  }

  private toolMove(p: PointerInfo): void {
    const { press } = this;
    if (!press) return;
    if (!press.moved && Math.hypot(p.x - press.x, p.y - press.y) > (p.touch ? TOUCH_SLOP : SLOP)) press.moved = true;
    if (this.erasing) this.eraseTo(p, this.erasing);
    else if (this.box) this.box.b = this.local(p, this.box.pane);
    else if (press.aim && this.aim) {
      if (!press.moved) return;
      const r = this.m.c.panes.rect(this.aim.pane);
      this.aim.x = Math.max(0, Math.min(r?.width ?? 0, press.aim.x + p.x - press.x));
      this.aim.y = Math.max(0, Math.min(r?.height ?? 0, press.aim.y + p.y - press.y));
      const ctx = this.m.context(this.aim.pane);
      if (ctx) this.creator.point(this.aim.pane, this.aim, ctx, p);
    } else this.creator.move(p, press.moved);
    this.m.redraw();
  }

  private toolUp(p: PointerInfo, time: number): void {
    const { press, box } = this;
    this.press = null;
    this.erasing = null;
    this.cutter.end(true);
    if (box) {
      this.box = null;
      if (press?.moved) this.zoom.into(box.pane, box.a, box.b);
      if (!session.keep) session.setTool(null);
    } else if (press?.aim && this.aim) {
      const ctx = this.m.context(this.aim.pane);
      if (!press.moved && ctx) {
        this.creator.down(this.aim.pane, this.aim, ctx, p, time);
        this.creator.up(p, false, time);
      }
    } else if (session.tool !== 'eraser') this.creator.up(p, press?.moved ?? false, time);
    // A point more is a step more for Back.
    backSteps.changed();
    this.m.redraw();
  }

  private toolCancel(): void {
    this.press = this.box = null;
    this.erasing = null;
    this.cutter.end(false);
    this.creator.release();
    this.m.redraw();
  }

  private toolHover(p: PointerInfo | null): string | null {
    const id = session.tool;
    if (!id && this.creator.ruler !== 'open') return null;
    if (!p || p.area !== 'pane') return null;
    if (id === 'eraser') {
      this.setHover(this.hitAt(p)?.d.id ?? null);
      return ERASER;
    }
    if (id === 'zoom') return 'zoom-in';
    if (this.creator.ruler === 'fixed') return 'crosshair';
    const pane = this.creator.pane ?? p.pane;
    const ctx = this.m.context(pane);
    // The preview is on the top layer, which is repainted with the crosshair anyway.
    if (ctx) this.creator.point(pane, this.local(p, pane), ctx, p);
    return 'crosshair';
  }

  private takesMenu(p: PointerInfo): boolean {
    if (this.drag && !this.drag.moved) this.cancelDrag();
    if (this.creator.ruler) {
      this.creator.clearRuler();
      return true;
    }
    if (!session.tool) return false;
    // Holding still while aiming with a finger is no wish for a menu, and must not end the drawing either.
    if (!p.touch && !this.press) this.escape();
    return true;
  }

  /** A quick sweep sends few events; what lies between them is meant too. */
  private eraseTo(p: PointerInfo, from: PointerInfo): void {
    const [dx, dy] = [p.paneX - from.paneX, p.paneY - from.paneY];
    const n = from.pane === p.pane ? Math.min(400, Math.ceil(Math.hypot(dx, dy) / 5)) : 1;
    for (let i = 1; i <= n; i++) this.eraseAt({ ...p, paneX: p.paneX - dx * (1 - i / n), paneY: p.paneY - dy * (1 - i / n) });
    this.erasing = p;
  }

  private eraseAt(p: PointerInfo): void {
    const d = this.hitAt(p)?.d;
    if (!d || this.frozen(d)) return;
    const ctx = this.m.context(p.pane);
    // Ctrl takes only a piece out of a line drawn by hand.
    if (p.ctrl && ctx && tool(d.tool)?.points === 'freehand') this.cutter.cut(d, { x: p.paneX, y: p.paneY }, CUT, ctx);
    else this.m.remove([d.id], { label: 'dr.do.erase' });
  }

  // --- Without a tool: select, move, copy, lasso ---------------------------------------

  private hitAt = (p: PointerInfo): LayerHit | null => (p.area === 'pane' ? (this.m.layer(p.pane)?.hit({ x: p.paneX, y: p.paneY }, p.touch) ?? null) : null);
  private frozen = (d: Drawing): boolean => Boolean(d.locked) || session.lockAll;

  private down(p: PointerInfo, ev: PointerEvent): boolean {
    this.took = false;
    if (p.area !== 'pane') return false;
    const hit = this.hitAt(p);
    if (ev.button === 1) {
      if (!hit || this.frozen(hit.d)) return false;
      this.m.remove([hit.d.id]);
      return true;
    }
    if (ev.button !== 0) return false;
    if (!hit) {
      if (!p.ctrl) return false;
      const at = { x: p.paneX, y: p.paneY };
      this.box = { kind: 'lasso', pane: p.pane, a: at, b: at };
      return (this.took = true);
    }
    const chosen = this.m.isSelected(hit.d.id);
    // Fixed ones let the chart scroll below them; a finger must have selected a drawing before it can move it.
    if (this.frozen(hit.d) || (p.touch && !chosen)) return false;
    const layer = this.m.layer(p.pane);
    const ctx = this.m.context(p.pane);
    if (!ctx || !layer) return false;
    if (!chosen && !p.ctrl) this.m.select([hit.d.id]);
    layer.touch = p.touch;
    const ids = hit.handle || (p.ctrl && !chosen) ? [hit.d.id] : this.m.selected;
    const originals = this.m.many(ids).filter((d) => !this.frozen(d));
    this.drag = {
      hit,
      t0: ctx.tf(p.paneX),
      p0: ctx.p(p.paneY),
      x: p.paneX,
      y: p.paneY,
      originals,
      now: originals,
      moved: false,
      ctrl: p.ctrl,
      clone: p.ctrl && !hit.handle,
    };
    return (this.took = true);
  }

  private move(p: PointerInfo): void {
    if (this.box) {
      this.box.b = this.local(p, this.box.pane);
      this.m.redraw();
      return;
    }
    const g = this.drag;
    if (!g) return;
    const { pane } = g.hit.d;
    const ctx = this.m.context(pane);
    if (!ctx) return;
    const at = this.local(p, pane);
    if (!g.moved) {
      if (Math.hypot(at.x - g.x, at.y - g.y) <= (p.touch ? TOUCH_SLOP : SLOP)) return;
      g.moved = true;
      if (g.clone) g.originals = g.originals.map((d) => ({ ...d, id: newId(), createdAt: Date.now(), group: undefined }));
    }
    if (g.hit.handle) {
      const snap = this.snap(pane, ctx, p.ctrl, p.touch);
      const grip = g.hit.handle.id;
      // The finger seldom meets the middle of the grip: that must not make it jump, and what is beside it stays in sight.
      const to = p.touch ? { x: at.x + g.hit.handle.x - g.x, y: at.y + g.hit.handle.y - g.y } : at;
      if (p.touch) this.touched = { id: g.hit.d.id, grip };
      g.now = g.originals.map((d) => dragHandle(d, grip, to, ctx, snap, p.shift));
    } else g.now = this.moved(g, at, ctx, p.shift);
    for (const doc of this.docsOf(g.now)) books.preview(doc, g.now.filter((d) => this.m.docOf(d) === doc));
  }

  private moved(g: Drag, at: Pt, ctx: GeoCtx, shift: boolean): Drawing[] {
    const { pane } = g.hit.d;
    const dx = at.x - ctx.xf(g.t0);
    let bars = Math.round(dx / ctx.spacing);
    let dy = Number.isFinite(g.p0) ? at.y - ctx.y(g.p0) : at.y - g.y;
    if (shift) {
      // One direction only: the one that has gone farther.
      if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
      else bars = 0;
    }
    if (Math.abs(dy) < 0.5) dy = 0;
    const round = pane === MAIN ? (v: number): number => this.m.c.roundToTick(v) : undefined;
    // Prices of other panes mean something else: drawings there only move in time.
    return g.originals.map((d) => moveBy(d, bars, d.pane === pane ? dy : 0, this.m.context(d.pane) ?? ctx, round));
  }

  private docsOf = (list: readonly Drawing[]): Set<string> => new Set(list.map((d) => this.m.docOf(d)));

  private up(p: PointerInfo): void {
    if (this.box) {
      const { pane, a, b } = this.box;
      this.box = null;
      const found = this.m.layer(pane)?.inRect(a, b) ?? [];
      this.m.select([...new Set([...this.m.selected, ...found])]);
      this.m.redraw();
      return;
    }
    const g = this.drag;
    this.drag = null;
    if (!g) return;
    const { id } = g.hit.d;
    if (!g.moved) {
      if (g.ctrl) this.m.toggle(id);
      else if (this.m.selected.length > 1 && !p.touch) this.m.select([id]);
      return;
    }
    for (const doc of this.docsOf(g.now)) books.drop(doc);
    if (g.clone) {
      this.m.add(g.now, 'dr.do.clone');
      this.m.select(g.now.map((d) => d.id));
      return;
    }
    const after = new Map(g.now.map((d) => [d.id, d]));
    // What another tab changed meanwhile (a colour, say) is kept; only the place is ours.
    this.m.update([...after.keys()], 'dr.do.move', (d) => {
      const n = after.get(d.id);
      return n ? { ...d, points: n.points, style: n.style === d.style ? d.style : n.style, ...(n.data ? { data: n.data } : {}) } : null;
    });
  }

  private cancelDrag(): void {
    const g = this.drag;
    this.drag = this.box = null;
    if (g?.moved) for (const doc of this.docsOf(g.now)) books.drop(doc);
    this.m.redraw();
  }

  /** Clicks the drag handler left to the chart: empty places, fixed drawings, first taps. */
  private click(p: PointerInfo): void {
    if (this.took || session.tool) return;
    const hit = this.hitAt(p);
    const layer = this.m.layer(p.pane);
    if (layer) layer.touch = p.touch;
    const ctx = p.touch ? this.m.context(p.pane) : null;
    // After a tap the chart may be scrolled; the figures stay with their bar.
    if (ctx) this.over = { pane: p.pane, at: { x: p.paneX, y: p.paneY }, tapped: { t: ctx.tf(p.paneX), p: ctx.p(p.paneY) } };
    if (!hit) session.select(null, []);
    else if (p.ctrl) this.m.toggle(hit.d.id);
    else this.m.select([hit.d.id]);
  }

  private hover(p: PointerInfo | null): string | null {
    // A finger that is lifted leaves the chart: what the tap asked for stays.
    if (p || !this.over?.tapped) this.over = p?.area === 'pane' ? { pane: p.pane, at: { x: p.paneX, y: p.paneY } } : null;
    if (session.tool) return null;
    const hit = p ? this.hitAt(p) : null;
    this.setHover(hit?.d.id ?? null);
    return hit ? (hit.handle?.cursor ?? 'pointer') : null;
  }

  private setHover(id: string | null): void {
    if (id === this.m.hover) return;
    this.m.hover = id;
    this.m.redraw();
  }

  // --- For commands ----------------------------------------------------------------------

  /** Anything Escape could end? */
  get busy(): boolean {
    return session.tool !== null || this.drag !== null || this.creator.ruler !== null || this.m.selected.length > 0;
  }

  /** Something is being moved: bars that would be in the way hide. */
  get dragging(): boolean {
    return this.drag?.moved === true;
  }

  /** Escape: the smallest thing first. */
  escape(): void {
    if (this.drag) this.cancelDrag();
    else if (this.creator.started && !this.creator.isRuler) {
      this.creator.cancel();
      this.m.redraw();
      if (!session.keep) session.setTool(null);
    } else if (this.creator.ruler) this.creator.clearRuler();
    else if (session.tool) session.setTool(null);
    else session.select(null, []);
  }

  /** The chart shows something else now. */
  cancel(): void {
    closeTextEditor();
    this.cancelDrag();
    this.creator.cancel();
    this.creator.clearRuler();
  }

  /** What the drawing under the mouse, or the one that was tapped, says of that place */
  private readout(pane: string, ctx: GeoCtx): Shape[] {
    const { over } = this;
    if (!over || over.pane !== pane || session.tool || this.dragging) return [];
    const id = over.tapped ? this.m.selected[0] : this.m.hover;
    const d = id ? this.m.get(id) : undefined;
    const say = d && this.m.isShown(d) && d.pane === pane ? tool(d.tool)?.readout : undefined;
    const at = over.tapped ? { x: ctx.xf(over.tapped.t), y: ctx.y(over.tapped.p) } : over.at;
    return (d && say?.(d, ctx, at)) ?? [];
  }

  /** Where the point would be if it were set now, for the labels on the axes: the finger is elsewhere, and nothing else says it. */
  aimed(pane: string): Anchor | null {
    const ctx = this.aim?.pane === pane ? this.m.context(pane) : null;
    if (!this.aim || !ctx) return null;
    this.keepAim(pane, ctx);
    const a = this.snap(pane, ctx, false, true).anchor(this.aim, session.tool ? (tool(session.tool)?.exact ?? false) : false);
    return Number.isFinite(a.p) && Number.isFinite(a.t) ? a : null;
  }

  /** The phone was turned: the cross keeps its place in the pane, not its pixels, which may be under the edge now. */
  private keepAim(pane: string, { w, h }: GeoCtx): void {
    const { aim } = this;
    if (aim?.pane !== pane) return;
    if (aim.in && (aim.in.w !== w || aim.in.h !== h)) {
      aim.x *= w / aim.in.w;
      aim.y *= h / aim.in.h;
    }
    aim.in = { w, h };
  }

  overlay(pane: string, ctx: GeoCtx): { shapes: Shape[]; handles: Handle[] } {
    const shapes: Shape[] = this.readout(pane, ctx);
    this.keepAim(pane, ctx);
    const { box, aim } = this;
    if (box?.pane === pane) shapes.push(rect(box.a, box.b, { fill: withAlpha(BLUE, 0.12), stroke: { color: BLUE, width: 1, dash: 'dashed' } }));
    const made = this.creator.overlay(pane, ctx);
    shapes.push(...made.shapes);
    if (aim) {
      const look = { color: ctx.theme === 'dark' ? '#b2b5be' : '#5d606b', width: 1, dash: 'dashed' as const };
      shapes.push(line({ x: aim.x, y: 0 }, { x: aim.x, y: ctx.h }, look));
      if (aim.pane === pane) {
        shapes.push(line({ x: 0, y: aim.y }, { x: ctx.w, y: aim.y }, look));
        shapes.push(rect({ x: aim.x - 5, y: aim.y - 5 }, { x: aim.x + 5, y: aim.y + 5 }, { stroke: { color: BLUE, width: 2 } }));
      }
    }
    return { shapes, handles: made.handles };
  }
}

const ERASER = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="white" stroke="black" stroke-width="1.5" stroke-linejoin="round"><path d="m7 21-4.3-4.3a1.6 1.6 0 0 1 0-2.4l9.6-9.6a1.6 1.6 0 0 1 2.4 0l5.6 5.6a1.6 1.6 0 0 1 0 2.4L13 21zM5.5 11.5l7 7"/></svg>',
)}") 7 20, cell`;

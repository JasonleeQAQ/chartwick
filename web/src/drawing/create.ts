import { MAIN } from '../chart/panes';
import type { PointerInfo } from '../chart/pointer';
import { t } from '../core/i18n';
import { backSteps } from '../ui/back';
import { toast } from '../ui/toast';
import { books } from './book';
import type { GeoCtx } from './context';
import { simplify, type Pt } from './geometry';
import type { Interaction } from './interact';
import type { DrawingManager } from './manager';
import type { Anchor, Drawing } from './model';
import { tool, type Handle, type ToolDef } from './registry';
import { isSpecial, session } from './session';
import type { Shape } from './shapes';
import { editText } from './texteditor';

interface Making {
  def: ToolDef;
  d: Drawing;
  pane: string;
  /** Points that are fixed */
  points: Anchor[];
  /** The next one, following the pointer */
  next: Anchor | null;
  /** Screen places of a stroke drawn by hand */
  stroke?: Pt[];
  /** When (by the event's own clock) and where the last point was set, to see double clicks */
  last?: { at: number; x: number; y: number };
  /** The first point was set by the press that is still going on */
  pressed: boolean;
}

const RULER = 'measure';
/** As systems have it for a double click */
const DOUBLE_MS = 500;
const NOTHING = { shapes: [], handles: [] };

/** Makes a drawing point by point, with a preview that follows the pointer. */
export class Creator {
  private making: Making | null = null;
  /** The quick ruler: being drawn, or left on the chart until the next click. It is never stored. */
  ruler: 'open' | 'fixed' | null = null;
  /** A drawing that gets new points instead of a new one being made */
  private old: Drawing | null = null;

  constructor(
    private readonly m: DrawingManager,
    private readonly io: Interaction,
  ) {}

  /** The next clicks set the points of this drawing again. */
  again(d: Drawing): void {
    session.setTool(null);
    session.setTool(d.tool);
    this.old = d;
  }

  get freehand(): boolean {
    return tool(session.tool ?? '')?.points === 'freehand';
  }
  get isRuler(): boolean {
    return this.making?.def.id === RULER;
  }
  /** Points that are set of the drawing in work */
  get points(): readonly Anchor[] {
    return this.making?.points ?? [];
  }
  /** At least one point is set. */
  get started(): boolean {
    return (this.making?.points.length ?? 0) > 0;
  }
  /** Points that can be taken back one by one: not those of a stroke, nor the one whose press goes on */
  get taken(): number {
    const k = this.making;
    return !k || k.stroke || k.pressed || this.ruler ? 0 : k.points.length;
  }
  /** Takes the last point back; the tool stays in hand. */
  takeBack(): void {
    if (!this.making || this.taken === 0) return;
    this.making.points = this.making.points.slice(0, -1);
    // The next tap begins no double click with the point that is gone.
    this.making.last = undefined;
    this.m.redraw();
    backSteps.changed();
  }
  /** Pane the drawing in work belongs to; none before its first point. */
  get pane(): string | null {
    return this.started ? (this.making?.pane ?? null) : null;
  }

  private start(id: string, pane: string): Making | null {
    const def = tool(id);
    if (!def) return null;
    return (this.making = { def, d: this.old ? { ...this.old, pane } : this.m.blank(id, pane), pane, points: [], next: null, pressed: false });
  }

  private anchor(k: Making, at: Pt, ctx: GeoCtx, p: PointerInfo): Anchor {
    if (k.def.screen) return { t: at.x / ctx.w, p: at.y / ctx.h };
    const a = this.io.snap(k.pane, ctx, p.ctrl, p.touch).anchor(at, k.def.exact ?? false);
    const shift = p.shift && k.def.id !== RULER;
    return k.def.constrain?.([...k.points, a], k.points.length, ctx, shift).at(-1) ?? a;
  }

  /** The pointer is at a new place; the preview follows. */
  point(pane: string, at: Pt, ctx: GeoCtx, p: PointerInfo): void {
    const id = session.tool;
    if (pane !== MAIN && !this.started && id && tool(id)?.mainOnly) return void (this.making = null);
    const k = this.making ?? (id && !isSpecial(id) && !this.freehand ? this.start(id, pane) : null);
    if (!k) return;
    if (k.points.length === 0 && k.pane !== pane) {
      k.pane = pane;
      k.d = { ...k.d, pane };
    }
    k.next = this.anchor(k, at, ctx, p);
  }

  down(pane: string, at: Pt, ctx: GeoCtx, p: PointerInfo, time: number): void {
    const id = session.tool;
    if (!id) return;
    if (this.freehand) {
      const k = this.start(id, pane);
      if (!k) return;
      k.stroke = [at];
      k.points = [this.exact(at, ctx)];
      return;
    }
    this.point(pane, at, ctx, p);
    if (!this.making && tool(id)?.mainOnly) toast({ title: t('dr.mainOnly'), timeout: 3000 });
    const k = this.making;
    if (!k?.next || !Number.isFinite(k.next.p) || k.points.length > 0) return;
    k.points = [k.next];
    k.pressed = true;
    k.last = { at: time, x: at.x, y: at.y };
  }

  private exact = (at: Pt, ctx: GeoCtx): Anchor => ({ t: ctx.tf(at.x), p: Number(ctx.p(at.y).toPrecision(8)) });

  move(p: PointerInfo, moved: boolean): void {
    const k = this.making;
    const ctx = k && this.m.context(k.pane);
    if (!k || !ctx) return;
    const at = this.io.local(p, k.pane);
    if (k.stroke) {
      const prev = k.stroke[k.stroke.length - 1];
      if (Math.hypot(at.x - prev.x, at.y - prev.y) < 2) return;
      k.stroke.push(at);
      k.points.push(this.exact(at, ctx));
    } else if (moved || !k.pressed) this.point(k.pane, at, ctx, p);
  }

  /** The button was let go: that sets a point, except when it only ends the click that set the first one. */
  up(p: PointerInfo, moved: boolean, time: number): void {
    const k = this.making;
    const ctx = k && this.m.context(k.pane);
    if (!k || !ctx) return;
    if (k.stroke) {
      const { points, stroke } = k;
      k.points = stroke.length < 3 ? points.slice(0, 1) : simplify(stroke, 0.8).map((i) => points[i]);
      this.finish(ctx);
      return;
    }
    const first = k.pressed;
    k.pressed = false;
    if (first && (!moved || k.def.points === 1)) {
      if (moved && k.next) k.points = [k.next];
      if (k.def.points === 1) this.finish(ctx);
      return;
    }
    const at = p.touch && this.io.aim ? this.io.aim : this.io.local(p, k.pane);
    if (k.def.points === 'path' && this.endsPath(k, at, ctx, p.touch, time)) {
      this.finish(ctx);
      return;
    }
    if (!k.next || !Number.isFinite(k.next.p)) return;
    const prev = k.points.at(-1);
    // Two points in one place would make a drawing nobody can see.
    if (prev && prev.t === k.next.t && prev.p === k.next.p) return;
    k.points = [...k.points, k.next];
    k.last = { at: time, x: at.x, y: at.y };
    if (typeof k.def.points === 'number' && k.points.length >= k.def.points) this.finish(ctx);
  }

  /** A double click ends a path; a click on its first point closes it. */
  private endsPath(k: Making, at: Pt, ctx: GeoCtx, touch: boolean, time: number): boolean {
    const near = (x: number, y: number, r: number): boolean => Math.hypot(at.x - x, at.y - y) < r;
    if (k.last && k.points.length > 1 && time - k.last.at < DOUBLE_MS && near(k.last.x, k.last.y, 6)) return true;
    const home = k.points[0];
    if (k.points.length < 3 || !('closed' in k.def.defaults) || !near(ctx.x(home.t), ctx.y(home.p), touch ? 18 : 9)) return false;
    k.d = { ...k.d, style: { ...k.d.style, closed: true } };
    return true;
  }

  /** The gesture was taken away (a second finger): keep the points set so far. */
  release(): void {
    if (!this.making) return;
    if (this.making.stroke) this.making = null;
    else if (this.making.pressed) {
      this.making.pressed = false;
      this.making.points = [];
    }
  }

  get canFinish(): boolean {
    return this.making?.def.points === 'path' && this.making.points.length > 1;
  }
  /** Enter ends a path. */
  finishPath(): void {
    const ctx = this.making && this.m.context(this.making.pane);
    if (this.canFinish && ctx) this.finish(ctx);
  }

  private finish(ctx: GeoCtx): void {
    const k = this.making;
    if (!k) return;
    this.making = null;
    backSteps.changed();
    if (k.def.id === RULER) {
      this.making = { ...k, next: null };
      this.ruler = 'fixed';
      if (!session.keep) session.setTool(null);
      this.m.redraw();
      return;
    }
    let d: Drawing = { ...k.d, points: k.def.complete?.(k.points, ctx) ?? k.points, createdAt: Date.now() };
    const data = k.def.capture?.(d, ctx);
    if (data) d = { ...d, data };
    const { old } = this;
    this.old = null;
    if (old || !session.keep) session.setTool(null);
    if (old) {
      this.m.update([old.id], 'dr.do.points', (x) => ({ ...x, points: d.points, pane: d.pane, data: data ?? x.data }));
      this.m.select([old.id]);
      return;
    }
    if (k.def.text === 'body') {
      // Not stored before it has a text: an empty one would be invisible.
      books.preview(this.m.docOf(d), [d]);
      this.m.select([d.id]);
      editText(this.m, d, true);
      return;
    }
    this.m.add([d]);
    if (!session.keep) this.m.select([d.id]);
  }

  /** Escape, another tool, another symbol. The finished ruler stays until the next click. */
  cancel(): void {
    if (this.ruler === 'fixed') return;
    this.making = null;
    this.ruler = null;
    this.old = null;
    backSteps.changed();
  }

  // --- Ruler ------------------------------------------------------------------------------

  /** Shift+click starts it, the next click ends it. */
  measureDown(pane: string, at: Pt, ctx: GeoCtx, p: PointerInfo): void {
    if (this.ruler === 'open') {
      const own = this.making ? this.m.context(this.making.pane) : null;
      if (this.making && own) this.point(this.making.pane, this.io.local(p, this.making.pane), own, p);
      return;
    }
    const k = this.start(RULER, pane);
    if (!k) return;
    this.ruler = 'open';
    k.points = [this.anchor(k, at, ctx, p)];
    k.next = k.points[0];
    k.pressed = true;
  }

  clearRuler(): void {
    if (!this.ruler) return;
    this.ruler = null;
    this.making = null;
    this.m.redraw();
  }

  overlay(pane: string, ctx: GeoCtx): { shapes: Shape[]; handles: Handle[] } {
    const k = this.making;
    if (!k || (k.pane !== pane && !k.def.allPanes)) return NOTHING;
    let points = k.stroke || !k.next || k.next === k.points[0] ? k.points : [...k.points, k.next];
    if (points.length === 0) return NOTHING;
    if (points.length === k.def.points && k.def.complete) points = k.def.complete(points, ctx);
    let d: Drawing = { ...k.d, points };
    const data = points.length >= (typeof k.def.points === 'number' ? k.def.points : 2) ? k.def.capture?.(d, ctx) : undefined;
    if (data) d = { ...d, data };
    const bare = k.stroke || k.def.screen || k.pane !== pane;
    const handles = bare ? [] : k.points.map((a, i) => ({ id: `p${i}`, x: k.def.exact ? ctx.xf(a.t) : ctx.x(a.t), y: ctx.y(a.p) }));
    return { shapes: k.def.geometry(d, ctx), handles };
  }
}

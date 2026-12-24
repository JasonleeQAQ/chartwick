import moveSvg from 'lucide-static/icons/move.svg?raw';
import leftSvg from 'lucide-static/icons/arrow-left.svg?raw';
import rightSvg from 'lucide-static/icons/arrow-right.svg?raw';
import { MAIN } from '../chart/panes';
import { commands } from '../core/commands';
import { t } from '../core/i18n';
import { menuTarget } from '../ui/contextmenu';
import { h, setText } from '../ui/dom';
import { icon, registerIcons } from '../ui/icons';
import type { GeoCtx } from './context';
import { dragHandle, handlesOf, type Snap } from './edit';
import type { DrawingManager } from './manager';
import type { Drawing } from './model';

registerIcons({ move: moveSvg, 'arrow-left': leftSvg, 'arrow-right': rightSvg });

const STEPS = { left: [-1, 0], up: [0, 1], down: [0, -1], right: [1, 0] } as const;
type Way = keyof typeof STEPS;

/** How long a button is held before it goes on by itself, and how fast */
const WAIT = 400;
const EVERY = 80;

/** One grip moved by whole bars and by ticks, or by pixels where a tick cannot be seen. The magnet stays out of it. */
export function nudgeGrip(d: Drawing, grip: string, bars: number, steps: number, ctx: GeoCtx, tick: number, round: (p: number) => number): Drawing | null {
  const at = handlesOf(d, ctx).find((x) => x.id === grip);
  if (!at) return null;
  const pixel = Math.abs(ctx.p(ctx.h / 2) - ctx.p(ctx.h / 2 + 1));
  const to = { x: at.x + bars * ctx.spacing, y: steps === 0 ? at.y : ctx.y(round(ctx.p(at.y)) + steps * Math.max(tick, round(pixel))) };
  const snap: Snap = { anchor: (p, exact) => ({ t: exact ? ctx.tf(p.x) : ctx.t(p.x), p: round(ctx.p(p.y)) }) };
  return dragHandle(d, grip, to, ctx, snap, false);
}

/** Buttons that move what is selected, or one of its points, step by step: a finger covers what it drags. */
export class NudgePad {
  readonly items: HTMLElement[];
  private grip: string | null;
  private readonly what = h('button', { type: 'button', class: 'nudge-what', tip: t('dr.nudge.what'), data: { bar: 'nudge-what' }, on: { click: () => this.next() } });
  private readonly ring = h('span', { class: 'nudge-ring', 'aria-hidden': 'true', hidden: true });
  private timer = 0;

  constructor(
    private readonly m: DrawingManager,
    private readonly id: string,
    grip: string | null,
    close: () => void,
  ) {
    this.grip = grip;
    const arrow = (way: Way): HTMLElement => {
      const el = h('button', { type: 'button', class: 'icon-btn', tip: t(`dr.nudge.${way}`), data: { bar: `nudge-${way}` }, on: { click: (ev) => ev.detail === 0 && this.go(way) } }, icon(`arrow-${way}`));
      el.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        this.go(way);
        const again = (): void => {
          this.go(way);
          this.timer = window.setTimeout(again, EVERY);
        };
        this.timer = window.setTimeout(again, WAIT);
      });
      for (const end of ['pointerup', 'pointercancel', 'pointerleave'] as const) el.addEventListener(end, () => this.stop());
      // Held it goes on by itself; the menu of the bar would open meanwhile.
      menuTarget(el, (p) => (p.origin === 'touch' ? 'none' : null));
      return el;
    };
    this.items = [this.what, ...(Object.keys(STEPS) as Way[]).map(arrow), h('button', { type: 'button', class: 'icon-btn', tip: t('common.close'), data: { bar: 'nudge-close' }, on: { click: close } }, icon('x'))];
    document.body.append(this.ring);
    this.mark();
  }

  private stop = (): void => window.clearTimeout(this.timer);

  private get drawing(): Drawing | undefined {
    return this.m.many([this.id])[0];
  }

  private grips(): string[] {
    const d = this.drawing;
    const ctx = d && this.m.context(d.pane);
    return ctx ? handlesOf(d, ctx).map((x) => x.id) : [];
  }

  private next(): void {
    const all = [null, ...this.grips()];
    this.grip = all[(all.indexOf(this.grip) + 1) % all.length];
    this.mark();
  }

  private go(way: Way): void {
    const { m, id, grip } = this;
    const [bars, steps] = STEPS[way];
    if (grip === null) commands.run(`drawing.nudge.${way}`, { chart: m.c, ids: [id] });
    else {
      m.update([id], 'dr.do.move', (d) => {
        const ctx = m.context(d.pane);
        const main = d.pane === MAIN;
        return ctx && nudgeGrip(d, grip, bars, steps, ctx, main ? m.c.tick() : 0, main ? (p) => m.c.roundToTick(p) : (p) => p);
      }, 'nudge');
    }
  }

  /** Says and shows what is moved. Called again after every change and when the chart has moved. */
  mark(): void {
    const all = this.grips();
    if (this.grip !== null && !all.includes(this.grip)) this.grip = null;
    setText(this.what, this.grip === null ? t('dr.nudge.all') : t('dr.nudge.point', { n: all.indexOf(this.grip) + 1 }));
    const d = this.drawing;
    const ctx = d && this.m.context(d.pane);
    const at = ctx && handlesOf(d, ctx).find((x) => x.id === this.grip);
    const r = d && this.m.c.panes.rect(d.pane);
    this.ring.hidden = !at || !r || at.x < 0 || at.y < 0 || at.x > r.width || at.y > r.height;
    if (this.ring.hidden || !at || !r) return;
    const box = this.m.c.root.getBoundingClientRect();
    this.ring.style.left = `${box.left + r.left + at.x}px`;
    this.ring.style.top = `${box.top + r.top + at.y}px`;
  }

  /** While a finger drags it */
  rest(): void {
    this.ring.hidden = true;
  }

  destroy(): void {
    this.stop();
    this.ring.remove();
  }
}

import type { ChartController } from '../../chart/controller';
import { MAIN } from '../../chart/panes';
import type { PointerInfo } from '../../chart/pointer';
import { computeProfile, developing, type ProfileBar } from '../../chart/profile/engine';
import { spanOf, type LayerItem, type LayerLook, type ProfileHit } from '../../chart/profile/layer';
import { rowsFrom, volumeLook } from '../../chart/profile/options';
import { calendarOf, sessionKey, type Period } from '../../chart/profile/sessions';
import { ProfileView, type ViewResult } from '../../chart/profile/view';
import { intervalSeconds, isIntraday } from '../../core/time';
import type { Values } from '../../ui/options';
import type { NativeHost, NativeView } from './registry';

/** One profile of all bars in a time span. */
abstract class SpanView extends ProfileView implements NativeView {
  private made: { stamp: string; item: LayerItem } | null = null;

  constructor(
    c: ChartController,
    protected readonly native: NativeHost,
  ) {
    super(c, native);
  }

  protected makeLook(v: Values): LayerLook {
    return volumeLook(v, this.c);
  }

  /** Opening times of the first and last bar, or null */
  protected abstract span(v: Values): { from: number; to: number } | null;
  protected abstract place(item: LayerItem, v: Values, width: number): ReturnType<LayerItem['box']>;

  protected compute(v: Values, id: string): ViewResult {
    const s = this.span(v);
    if (!s) return { items: [], tf: '', loading: false };
    const got = this.source.get(s.from, s.to + intervalSeconds(this.c.tf));
    const last: ProfileBar | undefined = got.bars[got.bars.length - 1];
    const stamp = `${id}|${got.tf}|${s.from}|${s.to}|${got.bars.length}|${last?.close}|${last?.volume}|${this.c.tick()}`;
    if (this.made?.stamp !== stamp) {
      const o = { ...rowsFrom(v, this.c.tick())(0, 0), valueArea: Number(v.valueArea) || 70 };
      const volume = computeProfile(got.bars, o);
      this.made = null;
      if (volume) {
        const item: LayerItem = {
          id: 'span',
          from: s.from,
          to: s.to,
          volume,
          developing: v.devPoc === true || v.devVa === true ? developing(got.bars, o, intervalSeconds(this.c.tf)) : undefined,
          box: (width) => this.place(item, this.native.values(), width),
        };
        this.made = { stamp, item };
      }
    }
    return { items: this.made ? [this.made.item] : [], tf: got.tf, loading: got.loading };
  }
}

const share = (v: Values): number => Math.max(0.05, Math.min(1, (Number(v.width) || 30) / 100));

/** The bars on screen; at the edge of the pane, always. */
export class VisibleRangeView extends SpanView {
  protected span(): { from: number; to: number } | null {
    const { from, to } = this.c.visibleBars();
    const { bars } = this.c.data;
    return bars[from] && bars[to] ? { from: bars[from].srcFrom, to: bars[to].srcFrom } : null;
  }

  protected place(_: LayerItem, v: Values, width: number): ReturnType<LayerItem['box']> {
    const w = width * share(v);
    return v.side === 'left' ? { left: 0, right: w, side: 'left' } : { left: width - w, right: width, side: 'right' };
  }
}

/** Between two times that can be dragged. */
export class FixedRangeView extends SpanView {
  private drag: { edge: 'start' | 'end'; value: number } | null = null;

  constructor(c: ChartController, native: NativeHost) {
    super(c, native);
    const hold = (): number[] => [Number(native.values().start), Number(native.values().end)];
    c.holds.add(hold);
    this.off.add(
      () => c.holds.delete(hold),
      c.pointer.use(
        {
          down: (p) => {
            const edge = p.button === 0 ? this.edgeAt(p) : null;
            if (!edge) return false;
            this.drag = { edge, value: Number(this.native.values()[edge]) };
            return true;
          },
          move: (p) => {
            const time = this.timeAt(p);
            if (!this.drag || time === null || time === this.drag.value) return;
            this.drag.value = time;
            this.refresh();
          },
          up: () => {
            const d = this.drag;
            this.drag = null;
            if (d) this.native.change(ordered({ ...this.native.values(), [d.edge]: d.value }));
          },
          cancel: () => {
            this.drag = null;
            this.refresh();
          },
          hover: (p) => (p && this.edgeAt(p) ? 'ew-resize' : null),
        },
        { order: 30 },
      ),
    );
  }

  private timeAt(p: PointerInfo): number | null {
    const { bars } = this.c.data;
    if (p.logical === null || bars.length === 0) return null;
    return bars[Math.max(0, Math.min(bars.length - 1, Math.round(p.logical)))].srcFrom;
  }

  private edgeAt(p: PointerInfo): 'start' | 'end' | null {
    if (p.pane !== MAIN || p.area !== 'pane' || !this.native.visible()) return null;
    const s = this.span(this.native.values());
    const box = s && spanOf(this.c, s.from, s.to);
    if (!box) return null;
    const near = p.touch ? 14 : 4;
    if (Math.abs(p.paneX - box.right) <= near) return 'end';
    return Math.abs(p.paneX - box.left) <= near ? 'start' : null;
  }

  protected span(v: Values): { from: number; to: number } | null {
    const o = ordered(this.drag ? { ...v, [this.drag.edge]: this.drag.value } : v);
    const from = Number(o.start);
    const to = Number(o.end);
    const { bars } = this.c.data;
    if (!(from > 0) || !(to > 0) || bars.length === 0) return null;
    // Bars that are not loaded cannot be placed on the time axis.
    if (to < bars[0].srcFrom || from > bars[bars.length - 1].srcTo) return null;
    return { from, to };
  }

  protected place(item: LayerItem, v: Values): ReturnType<LayerItem['box']> {
    const s = spanOf(this.c, item.from, item.to);
    return s && { ...s, side: v.side === 'right' ? 'right' : 'left', fill: share(v), edges: true };
  }

  hit(p: PointerInfo): ProfileHit | null {
    const edge = this.edgeAt(p);
    const item = edge ? this.layer.list()[0] : undefined;
    return item && p.price !== null ? { item, price: p.price } : super.hit(p);
  }
}

const ordered = (v: Values): Values => (Number(v.start) > Number(v.end) ? { ...v, start: v.end, end: v.start } : v);

/** Period an automatic anchor starts with: the day, the week, the quarter or the year, by the chart's interval. */
export function anchorPeriod(tf: string): Period {
  const s = intervalSeconds(tf);
  if (isIntraday(tf)) return s < 1800 ? 'day' : 'week';
  return s < 7 * 86_400 ? 'quarter' : 'year';
}

/** From an anchor that finds itself to the newest bar. */
export class AutoAnchoredView extends SpanView {
  /** Index of the display bar the profile begins with; -1 without bars */
  private anchor(v: Values): number {
    const { bars } = this.c.data;
    const last = bars.length - 1;
    if (last < 0) return -1;
    if (v.anchor === 'highest' || v.anchor === 'lowest') {
      let best = Math.max(0, bars.length - Math.max(1, Number(v.length) || 200));
      for (let i = best + 1; i <= last; i++) {
        if (v.anchor === 'highest' ? bars[i].high >= bars[best].high : bars[i].low <= bars[best].low) best = i;
      }
      return best;
    }
    const cal = calendarOf(this.c.info, this.c.zone());
    const period = v.anchor === 'auto' ? anchorPeriod(this.c.tf) : (v.anchor as Period);
    const key = sessionKey(bars[last].srcFrom, cal, period);
    let i = last;
    while (i > 0 && sessionKey(bars[i - 1].srcFrom, cal, period) === key) i--;
    return i;
  }

  protected span(v: Values): { from: number; to: number } | null {
    const { bars } = this.c.data;
    const i = this.anchor(v);
    return i < 0 ? null : { from: bars[i].srcFrom, to: bars[bars.length - 1].srcFrom };
  }

  protected place(item: LayerItem, v: Values): ReturnType<LayerItem['box']> {
    const s = spanOf(this.c, item.from, item.to);
    return s && { ...s, side: v.side === 'right' ? 'right' : 'left', fill: share(v) };
  }
}

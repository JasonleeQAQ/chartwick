import { h } from '../../ui/dom';
import type { ChartController } from '../controller';
import { MAIN } from '../panes';
import type { ChartPlugin } from '../plugins';
import type { PointerInfo } from '../pointer';
import type { ScaleState } from '../state';
import './nav.css';

interface View {
  /** In times: older bars may come and go meanwhile. */
  at: ReturnType<ChartController['view']>;
  scale: ScaleState;
  prices: { from: number; to: number } | null;
}

/** Drag a rectangle and the chart shows just that; each step can be taken back. */
export class ZoomAreaPlugin implements ChartPlugin {
  readonly id = 'zoom-area';
  private c: ChartController | null = null;
  private off: (() => void) | null = null;
  private views: View[] = [];

  attach(c: ChartController): () => void {
    this.c = c;
    const forget = (): void => void (this.views = []);
    const off = [c.events.on('symbol', forget), c.events.on('tf', forget)];
    return () => {
      this.stop();
      off.forEach((f) => f());
    };
  }

  get active(): boolean {
    return this.off !== null;
  }

  get canGoBack(): boolean {
    return this.views.length > 0;
  }

  toggle(): void {
    if (this.off) this.stop();
    else this.start();
  }

  private stop(): void {
    this.off?.();
    this.off = null;
    this.c?.pointer.setCursor(null);
  }

  private start(): void {
    const { c } = this;
    if (!c) return;
    const box = h('div', { class: 'zoom-area', hidden: true });
    c.root.append(box);
    let a: PointerInfo | null = null;
    const draw = (b: PointerInfo): void => {
      if (!a) return;
      const r = c.panes.rect(a.pane);
      if (!r) return;
      const clip = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
      const x = [a.x, clip(b.x, r.left, r.left + r.width)].sort((m, n) => m - n);
      const y = [a.y, clip(b.y, r.top, r.top + r.height)].sort((m, n) => m - n);
      Object.assign(box.style, { left: `${x[0]}px`, top: `${y[0]}px`, width: `${x[1] - x[0]}px`, height: `${y[1] - y[0]}px` });
      box.hidden = false;
    };
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape') return;
      ev.stopPropagation();
      this.stop();
    };
    window.addEventListener('keydown', onKey, true);
    const release = c.pointer.use(
      {
        hover: (p) => (p?.area === 'pane' ? 'zoom-in' : null),
        down: (p) => {
          if (p.area !== 'pane' || p.button !== 0) return false;
          a = p;
          return true;
        },
        move: draw,
        up: (b) => {
          const from = a;
          this.stop();
          if (from) this.zoomTo(from, b);
        },
        cancel: () => this.stop(),
      },
      { order: 0 },
    );
    this.off = () => {
      release();
      window.removeEventListener('keydown', onKey, true);
      box.remove();
    };
  }

  private zoomTo(a: PointerInfo, b: PointerInfo): void {
    const { c } = this;
    const ts = c?.lwc.timeScale();
    const r = ts?.getVisibleLogicalRange();
    const pane = c?.panes.rect(a.pane);
    if (!c || !ts || !r || !pane || Math.abs(a.x - b.x) < 6 || Math.abs(a.y - b.y) < 6) return;
    this.views.push({ at: c.view(), scale: c.scales.get(), prices: c.scales.api()?.getVisibleRange() ?? null });
    const x = [a.paneX, Math.max(0, Math.min(pane.width, b.paneX))].map((v) => c.time.xToLogical(v) ?? 0).sort((m, n) => m - n);
    const y = [a.paneY, Math.max(0, Math.min(pane.height, b.y - pane.top))].map((v) => c.panes.yToPrice(a.pane, v));
    ts.setVisibleLogicalRange({ from: x[0], to: Math.max(x[1], x[0] + 2) });
    if (a.pane !== MAIN || y[0] === null || y[1] === null) return;
    c.scales.set(MAIN, { auto: false, ratio: undefined });
    c.scales.api()?.setVisibleRange({ from: Math.min(y[0], y[1]), to: Math.max(y[0], y[1]) });
  }

  back(): void {
    const v = this.views.pop();
    const { c } = this;
    if (!v || !c) return;
    c.setView(v.at);
    c.scales.set(MAIN, { auto: undefined, ratio: undefined, ...v.scale });
    if (v.scale.auto === false && v.prices) c.scales.api()?.setVisibleRange(v.prices);
  }
}

export const zoomAreaOf = (c: ChartController): ZoomAreaPlugin | undefined => c.plugin<ZoomAreaPlugin>('zoom-area');

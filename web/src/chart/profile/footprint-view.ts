import type { IPrimitivePaneRenderer, ISeriesPrimitive, Time } from 'lightweight-charts';
import { Disposer } from '../../core/events';
import { formatVolume } from '../../core/format';
import { t } from '../../core/i18n';
import { perFrame } from '../../core/scheduler';
import { intervalSeconds } from '../../core/time';
import { countUntil } from '../data';
import type { ChartController } from '../controller';
import type { LegendValue } from '../legend';
import { MAIN } from '../panes';
import type { PointerInfo } from '../pointer';
import { FONT } from '../theme';
import { wilderAtr } from '../transforms/box';
import { compact } from './draw';
import { drawFootprint, type FootprintMode, type FootprintStyle } from './draw-footprint';
import { niceStep } from './engine';
import { computeFootprint, directions, insideSizes, type Footprint } from './footprint';
import './messages';
import { useBarSource, type BarSource } from './source';

/** More bars than this have no room for anything inside them. */
const MOST = 400;
/** Small bars: minutes for as many hours. With more on screen than that there is no room for numbers. */
const MOST_INSIDE = 24_000;
const LIVE_MS = 250;

/** Volume by price inside every bar on screen. */
export class FootprintView {
  private readonly off = new Disposer();
  private readonly source: BarSource;
  private made = new Map<number, { stamp: string; f: Footprint | null }>();
  private shown: Array<{ index: number; f: Footprint }> = [];
  private max = 0;
  private size: { id: string; value: number } | null = null;
  private request: (() => void) | null = null;
  private timer = 0;
  private state = '';
  tf = '';
  loading = false;
  /** The split is a guess from the direction of smaller bars */
  estimated = true;

  constructor(
    private readonly c: ChartController,
    private readonly changed: () => void,
  ) {
    const { source, release } = useBarSource(c);
    this.source = source;
    const renderer: IPrimitivePaneRenderer = {
      draw: (target) =>
        target.useBitmapCoordinateSpace((s) => {
          s.context.save();
          this.draw(s.context, s.mediaSize.width, s.mediaSize.height, s.horizontalPixelRatio, s.verticalPixelRatio);
          s.context.restore();
        }),
    };
    const primitive: ISeriesPrimitive<Time> = {
      attached: (p) => (this.request = p.requestUpdate),
      detached: () => (this.request = null),
      paneViews: () => [{ zOrder: () => 'normal', renderer: () => renderer }],
    };
    this.off.add(
      release,
      c.panes.attachPrimitive(MAIN, primitive),
      source.onChange(() => this.soon()),
      c.events.on('bars', ({ reason }) => {
        if (reason !== 'live') return this.soon();
        this.timer ||= window.setTimeout(() => {
          this.timer = 0;
          this.soon();
        }, LIVE_MS);
      }),
      ...(['range', 'info', 'theme', 'settings', 'panes'] as const).map((k) => c.events.on(k, () => this.soon())),
      () => {
        window.clearTimeout(this.timer);
        this.soon.cancel();
      },
    );
    this.soon();
  }

  private readonly soon = perFrame(() => this.refresh());

  destroy(): void {
    this.off.dispose();
  }

  restyle(): void {
    this.soon();
  }

  problem(): string {
    const key = this.source.problem();
    return key ? t(key, { symbol: this.c.symbol }) : '';
  }

  /** Fixed until other bars are loaded: rows that change under way could not be compared. */
  private rowSize(): number {
    const { c } = this;
    const o = c.typeOptions();
    const tick = c.tick();
    if (o.rowLayout === 'ticks') return Math.max(1, Number(o.ticks) || 1) * tick;
    const id = `${c.symbol}|${c.tf}|${c.session}|${tick}`;
    if (this.size?.id !== id) {
      const atr = wilderAtr(c.data.allSourceBars(), 14);
      this.size = { id, value: niceStep(atr * 0.2, tick) };
    }
    return this.size.value;
  }

  private refresh(): void {
    const { c } = this;
    const vis = c.visibleBars();
    const { bars } = c.data;
    this.shown = [];
    this.max = 0;
    this.loading = false;
    const problem = this.problem();
    if (!problem && bars.length > 0 && vis.to >= vis.from && vis.to - vis.from <= MOST) {
      const o = c.typeOptions();
      const rowSize = this.rowSize();
      const to = bars[vis.to + 1]?.srcFrom ?? 1e11;
      // From the bar before on: the first small bar inside may go by the close before it.
      const got = this.source.get(bars[Math.max(0, vis.from - 1)].srcFrom, to, { most: MOST_INSIDE, sizes: insideSizes(intervalSeconds(c.tf)) });
      const ups = directions(got.bars);
      this.tf = got.tf;
      this.loading = got.loading;
      this.estimated = got.bars.some((b) => b.buy === undefined);
      const id = `${rowSize}|${o.imbalance}|${o.stack}|${o.valueArea}|${got.tf}`;
      if (this.made.size > 3000) this.made.clear();
      let at = countUntil(got.bars, bars[vis.from].srcFrom - 1);
      for (let i = vis.from; i <= vis.to; i++) {
        const next = bars[i + 1]?.srcFrom ?? Infinity;
        const end = next === Infinity ? got.bars.length : countUntil(got.bars, next - 1);
        const part = got.bars.slice(at, end);
        const up = ups.slice(at, end);
        at = end;
        const last = part[part.length - 1];
        if (!last) continue;
        // How the first counts depends on what came before; the others follow from it.
        const stamp = `${id}|${part.length}|${up[0]}|${last.close}|${last.volume}`;
        let m = this.made.get(bars[i].srcFrom);
        if (m?.stamp !== stamp) {
          m = {
            stamp,
            f: computeFootprint(
              part,
              {
                rowSize,
                imbalance: Number(o.imbalance) || 300,
                stack: Number(o.stack) || 3,
                valueArea: Number(o.valueArea) || 70,
              },
              up,
            ),
          };
          this.made.set(bars[i].srcFrom, m);
        }
        if (!m.f) continue;
        this.shown.push({ index: i, f: m.f });
        this.max = Math.max(this.max, m.f.max);
      }
    }
    this.request?.();
    const state = `${problem}|${this.loading}|${this.tf}|${this.shown.length > 0}`;
    if (state === this.state) return;
    this.state = state;
    this.changed();
  }

  private style(): FootprintStyle {
    const o = this.c.typeOptions();
    return {
      mode: o.mode as FootprintMode,
      up: String(o.up),
      down: String(o.down),
      neutral: String(o.neutral),
      poc: String(o.pocColor),
      text: this.c.palette().text,
      imbalances: o.imbalances === true,
      showPoc: o.pocShow === true,
      showArea: o.vaShow === true,
    };
  }

  private cell(): number {
    return this.c.lwc.timeScale().options().barSpacing * 0.86;
  }

  private draw(ctx: CanvasRenderingContext2D, width: number, height: number, hpr: number, vpr: number): void {
    const { c } = this;
    const s = this.style();
    const cell = this.cell();
    const p = c.palette();
    const y = (price: number): number => c.panes.priceToY(MAIN, price) ?? NaN;
    const summary = c.typeOptions().summary === true && cell >= 34;
    const foot = summary ? 32 : 0;
    if (cell >= 5) {
      for (const { index, f } of this.shown) {
        const x = c.time.logicalToX(index);
        if (x !== null) drawFootprint(ctx, f, { x, width: cell, y, height, hpr, vpr }, s, this.max);
      }
    }
    if (summary && this.shown.length > 0) {
      ctx.fillStyle = p.bg;
      ctx.fillRect(0, (height - foot) * vpr, width * hpr, foot * vpr);
      ctx.fillStyle = p.border;
      ctx.fillRect(0, (height - foot) * vpr, width * hpr, 1);
      ctx.font = `${Math.round(11 * vpr)}px ${FONT}`;
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      for (const { index, f } of this.shown) {
        const x = c.time.logicalToX(index);
        if (x === null) continue;
        const d = f.bought - f.sold;
        ctx.fillStyle = d >= 0 ? s.up : s.down;
        ctx.fillText(`Δ ${compact(d)}`, x * hpr, (height - 23) * vpr);
        ctx.fillStyle = p.muted;
        ctx.fillText(compact(f.bought + f.sold), x * hpr, (height - 9) * vpr);
      }
    }
    const note = this.problem() || (cell < 5 ? t('footprint.zoom') : this.estimated ? t(width < 560 ? 'footprint.estimateShort' : 'footprint.estimate', { tf: this.tf }) : '');
    if (note) {
      ctx.font = `${Math.round(11 * vpr)}px ${FONT}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      const w = ctx.measureText(note).width;
      const top = height - foot - 26;
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = p.bg;
      ctx.fillRect((width - 14) * hpr - w, top * vpr, w + 12 * hpr, 20 * vpr);
      ctx.globalAlpha = 1;
      ctx.fillStyle = p.muted;
      ctx.fillText(note, (width - 8) * hpr, (top + 10) * vpr);
    }
  }

  hit(p: PointerInfo): boolean {
    if (p.pane !== MAIN || p.logical === null || p.price === null) return false;
    const i = Math.round(p.logical);
    const f = this.shown.find((x) => x.index === i)?.f;
    const x = this.c.time.logicalToX(i);
    if (!f || x === null || Math.abs(x - p.paneX) > this.cell() / 2) return false;
    return p.price >= f.rows[0].price && p.price <= f.rows[f.rows.length - 1].price + f.step;
  }

  legend(index: number | null): LegendValue[] {
    const f = index === null ? this.shown.at(-1)?.f : this.shown.find((x) => x.index === index)?.f;
    if (!f) return [];
    const o = this.c.typeOptions();
    const d = f.bought - f.sold;
    const text = (v: number): string => formatVolume(v);
    return [
      { label: t('footprint.bought'), text: text(f.bought), color: String(o.up) },
      { label: t('footprint.sold'), text: text(f.sold), color: String(o.down) },
      { label: 'Δ', text: `${d < 0 ? '−' : '+'}${text(Math.abs(d))}`, color: String(d < 0 ? o.down : o.up) },
      { label: 'POC', text: this.c.formatPrice(f.rows[f.pocRow].price + f.step / 2), color: String(o.pocColor) },
    ];
  }
}

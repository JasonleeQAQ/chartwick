import { Disposer } from '../../core/events';
import { formatVolume } from '../../core/format';
import { t } from '../../core/i18n';
import { perFrame } from '../../core/scheduler';
import { isIntraday } from '../../core/time';
import type { Values } from '../../ui/options';
import type { ChartController } from '../controller';
import type { LegendValue } from '../legend';
import { MAIN } from '../panes';
import type { PointerInfo } from '../pointer';
import { profileInputs } from './alert-spec';
import { ProfileLayer, type LayerItem, type LayerLook, type ProfileHit } from './layer';
import './messages';
import { periodConfig, rowsForZoom, rowsFrom, tpoLook, volumeLook } from './options';
import { PeriodProfiles } from './periods';
import { calendarOf } from './sessions';
import { useBarSource, type BarSource } from './source';

export interface ViewResult {
  items: LayerItem[];
  tf: string;
  loading: boolean;
  empty?: boolean;
}

export interface ViewHost {
  values(): Values;
  visible(): boolean;
  order(): 'bottom' | 'top';
  /** Status or legend values may be different now */
  changed?(): void;
}

const LIVE_MS = 250;

/** Keeps profiles on a chart up to date: with new bars, scrolling, zooming and options. */
export abstract class ProfileView {
  readonly layer: ProfileLayer;
  protected readonly source: BarSource;
  protected readonly off = new Disposer();
  private look: LayerLook | null = null;
  private timer = 0;
  private state = '';
  private empty = false;
  tf = '';
  loading = false;

  constructor(
    protected readonly c: ChartController,
    protected readonly host: ViewHost,
  ) {
    const { source, release } = useBarSource(c);
    this.source = source;
    this.layer = new ProfileLayer(c, () => (this.look ??= this.makeLook(host.values())), () => host.order());
    this.off.add(
      release,
      source.onChange(() => this.soon()),
      c.events.on('bars', ({ reason }) => {
        if (reason !== 'live') return this.soon();
        this.timer ||= window.setTimeout(() => {
          this.timer = 0;
          this.soon();
        }, LIVE_MS);
      }),
      ...(['range', 'info', 'type', 'panes'] as const).map((k) => c.events.on(k, () => this.soon())),
      ...(['theme', 'settings'] as const).map((k) => c.events.on(k, () => this.restyle())),
      () => {
        window.clearTimeout(this.timer);
        this.soon.cancel();
        this.layer.destroy();
      },
    );
    this.soon();
  }

  private readonly soon = perFrame(() => this.refresh());

  protected abstract makeLook(v: Values): LayerLook;
  protected abstract compute(v: Values, id: string): ViewResult;
  protected needsVolume(): boolean {
    return true;
  }
  protected note(): string {
    return '';
  }

  /** Why nothing is drawn, as text; '' when all is well. */
  problem(): string {
    const key = this.needsVolume() ? this.source.problem() : '';
    if (key) return t(key, { symbol: this.c.symbol });
    return this.empty ? t('profile.noVolumeHours') : '';
  }

  /** Options changed. */
  restyle(): void {
    this.look = null;
    this.soon();
    this.layer.redraw();
  }

  refresh(): void {
    const { host } = this;
    if (!host.visible() || this.c.data.length === 0) {
      this.layer.set([]);
      return;
    }
    this.empty = false;
    const blocked = this.problem();
    const v = host.values();
    const r: ViewResult = blocked ? { items: [], tf: '', loading: false } : this.compute(v, JSON.stringify(v));
    this.tf = r.tf;
    this.loading = r.loading;
    this.empty = r.empty ?? false;
    const problem = this.problem();
    this.layer.set(r.items, problem || this.note());
    const state = `${problem}|${r.loading}|${r.tf}|${r.items.length}`;
    if (state === this.state) return;
    this.state = state;
    host.changed?.();
  }

  hit(p: PointerInfo): ProfileHit | null {
    return this.host.visible() ? this.layer.hit(p) : null;
  }

  /** Levels of the profile under the crosshair (null: the newest). */
  legend(index: number | null): LegendValue[] {
    const { c } = this;
    const item = this.layer.at(index === null ? null : (c.data.bars[index]?.srcFrom ?? null));
    const p = item?.volume ?? item?.tpo;
    if (!item || !p) return [];
    const look = (this.look ??= this.makeLook(this.host.values()));
    const s = look.volume ?? look.tpo;
    const out: LegendValue[] = [
      { label: 'POC', text: c.formatPrice(p.poc), color: s?.poc.color },
      { label: 'VAH', text: c.formatPrice(p.vah), color: s?.vah.color },
      { label: 'VAL', text: c.formatPrice(p.val), color: s?.val.color },
    ];
    if (item.volume) {
      const d = item.volume.up - item.volume.down;
      out.push(
        { label: t('legend.v'), text: formatVolume(item.volume.total) },
        { label: 'Δ', text: `${d < 0 ? '−' : '+'}${formatVolume(Math.abs(d))}`, color: d < 0 ? 'var(--down)' : 'var(--up)' },
      );
    }
    if (item.tpo) {
      out.push(
        { label: 'IB', text: `${c.formatPrice(item.tpo.balance.low)}–${c.formatPrice(item.tpo.balance.high)}` },
        { label: 'RF', text: String(item.tpo.rotation) },
      );
    }
    return out;
  }

  destroy(): void {
    this.off.dispose();
  }
}

/** One profile per day, week, month …: chart types and indicators. */
export class PeriodView extends ProfileView {
  readonly profiles: PeriodProfiles;
  private scale = 0;

  constructor(
    c: ChartController,
    host: ViewHost,
    private readonly kind: 'volume' | 'tpo',
    /** hd: rows follow the zoom; intraday: of no use on daily and longer bars */
    private readonly how: { hd?: boolean; intraday?: boolean } = {},
  ) {
    super(c, host);
    this.profiles = new PeriodProfiles(c, this.source);
    if (how.hd) {
      // The price scale has no event of its own.
      const id = window.setInterval(() => {
        const now = this.pixels();
        if (now > 0 && Math.abs(Math.log(now / (this.scale || now))) > 0.2) this.refresh();
        this.scale ||= now;
      }, 300);
      this.off.add(() => window.clearInterval(id));
    }
  }

  private pixels(): number {
    const a = this.c.panes.yToPrice(MAIN, 0);
    const b = this.c.panes.yToPrice(MAIN, 100);
    return a === null || b === null ? 0 : Math.abs(a - b);
  }

  protected needsVolume(): boolean {
    return this.kind === 'volume';
  }

  problem(): string {
    return this.how.intraday && !isIntraday(this.c.tf) ? t('profile.intradayOnly') : super.problem();
  }

  protected makeLook(v: Values): LayerLook {
    return this.kind === 'tpo' ? tpoLook(v, this.c) : volumeLook(v, this.c);
  }

  config(v: Values = this.host.values()): ReturnType<typeof periodConfig> {
    return periodConfig(this.kind, v, this.how.hd ? rowsForZoom(this.c) : rowsFrom(v, this.c.tick()), calendarOf(this.c.info, this.c.zone()).zone);
  }

  /** What an alert on this profile needs to know; null when the server cannot follow it. */
  alertInputs(item: LayerItem): Record<string, unknown> | null {
    const v = this.host.values();
    return profileInputs(this.c, this.profiles, this.config(v), v, this.tf, item);
  }

  protected compute(v: Values, id: string): ViewResult {
    if (this.how.hd) this.scale = this.pixels();
    return this.profiles.update(this.config(v), id);
  }
}

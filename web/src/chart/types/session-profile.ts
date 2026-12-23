import type { CandlestickSeriesPartialOptions } from 'lightweight-charts';
import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { withAlpha } from '../../ui/color';
import type { ChartController } from '../controller';
import { MAIN } from '../panes';
import { HIT } from '../plugins';
import type { ProfileHit } from '../profile/layer';
import { periodDefaults, tpoDefaults, volumeDefaults } from '../profile/defaults';
import { LazyView } from '../profile/lazy';
import type { PeriodView, ViewHost } from '../profile/view';
import { candleHandle } from './candles';
import type { ChartTypeDef, MainSeriesHandle } from './registry';
import { NONE } from './shared';

/** What a right click on a profile of the chart type is about. */
export interface TypeHit {
  profile: ProfileHit;
  view: PeriodView;
}

/** The candles, shown as much as the option says. They keep the scale, the legend and the crosshair going. */
export function quietCandles(c: ChartController): MainSeriesHandle {
  const base = candleHandle(c);
  const dim = (): void => {
    const how = c.typeOptions().bars;
    if (how === 'full') return;
    const s = c.settings.get().symbol;
    const look = (color: string): string => (how === 'none' ? NONE : withAlpha(color, 0.3));
    base.series.applyOptions({
      upColor: look(s.up),
      downColor: look(s.down),
      borderUpColor: look(s.borderUp),
      borderDownColor: look(s.borderDown),
      wickUpColor: look(s.wickUp),
      wickDownColor: look(s.wickDown),
      priceLineColor: s.up,
    } satisfies CandlestickSeriesPartialOptions as never);
  };
  dim();
  return {
    ...base,
    restyle: () => {
      base.restyle();
      dim();
    },
  };
}

/** Candles with one profile per period behind or over them. */
function profileHandle(c: ChartController, kind: 'volume' | 'tpo', title: string): MainSeriesHandle {
  const base = quietCandles(c);
  let row: { refresh(): void; remove(): void } | null = null;
  let gone = false;
  const changed = (): void => row?.refresh();
  const host: ViewHost = { values: () => c.typeOptions(), visible: () => !gone, order: () => 'bottom', changed };
  const lazy = new LazyView(() => import('../profile/view').then((m) => () => new m.PeriodView(c, host, kind)), changed);
  const settings = (): void => commands.run('chart.typeOptions', { chart: c });
  // The first type of a chart is made before its legend.
  queueMicrotask(() => {
    if (gone) return;
    row = c.legend.add({
      id: 'type-profile',
      pane: MAIN,
      order: -1,
      title: () => t(title),
      detail: () => lazy.tf,
      visible: () => true,
      values: (i) => lazy.legend(i),
      status: () => {
        const text = lazy.problem();
        return text ? { kind: 'error', text } : lazy.loading ? { kind: 'loading', text: '…' } : null;
      },
      actions: () => [{ id: 'settings', icon: 'settings', tip: t('menu.settings'), run: settings }],
      target: 'chart.series',
      onOpen: settings,
    });
  });
  const off = c.addHitTester({
    order: HIT.series - 1,
    test: (p) => {
      const { view } = lazy;
      const profile = view?.hit(p);
      return view && profile
        ? { target: 'chart.series', title: t(title), data: { profile, view } satisfies TypeHit, cursor: 'pointer', open: 'chart.typeOptions' }
        : null;
    },
  });
  return {
    ...base,
    restyle: () => {
      base.restyle();
      lazy.restyle();
    },
    destroy: () => {
      gone = true;
      off();
      row?.remove();
      lazy.destroy();
      base.destroy();
    },
  };
}

export const sessionProfile: ChartTypeDef = {
  id: 'svp',
  title: 'type.svp',
  icon: 'type-svp',
  group: 5,
  defaults: { ...volumeDefaults, ...periodDefaults, bars: 'faint' },
  options: [], // from ../profile/type-options
  candles: true,
  create: (c) => profileHandle(c, 'volume', 'type.svp'),
};

export const marketProfile: ChartTypeDef = {
  id: 'tpo',
  title: 'type.tpo',
  icon: 'type-tpo',
  group: 5,
  defaults: { ...tpoDefaults, bars: 'none' },
  options: [], // from ../profile/type-options
  create: (c) => profileHandle(c, 'tpo', 'type.tpo'),
};

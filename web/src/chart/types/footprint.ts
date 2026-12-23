import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { shortSymbol } from '../../core/format';
import type { ChartController } from '../controller';
import { MAIN } from '../panes';
import { HIT } from '../plugins';
import type { FootprintView } from '../profile/footprint-view';
import { LazyView } from '../profile/lazy';
import type { ChartTypeDef, MainSeriesHandle } from './registry';
import { quietCandles } from './session-profile';

/**
 * Volume bought and sold at each price inside a bar. Our sources have no trades: the volume of
 * the finest bars that cover the screen is counted as bought when they rose and as sold when
 * they fell. The chart says so.
 */
function create(c: ChartController): MainSeriesHandle {
  const base = quietCandles(c);
  let row: { refresh(): void; remove(): void } | null = null;
  let gone = false;
  const changed = (): void => row?.refresh();
  const view = new LazyView<FootprintView>(() => import('../profile/footprint-view').then((m) => () => new m.FootprintView(c, changed)), changed);
  const settings = (): void => commands.run('chart.typeOptions', { chart: c });
  // The first type of a chart is made before its legend.
  queueMicrotask(() => {
    if (gone) return;
    row = c.legend.add({
      id: 'type-footprint',
      pane: MAIN,
      order: -1,
      title: () => t('type.footprint'),
      detail: () => (view.view?.estimated && view.tf ? t('footprint.estimateShort', { tf: view.tf }) : view.tf),
      visible: () => true,
      values: (i) => view.legend(i),
      status: () => {
        const text = view.problem();
        return text ? { kind: 'error', text } : view.loading ? { kind: 'loading', text: '…' } : null;
      },
      actions: () => [{ id: 'settings', icon: 'settings', tip: t('menu.settings'), run: settings }],
      target: 'chart.series',
      onOpen: settings,
    });
  });
  const off = c.addHitTester({
    order: HIT.series - 1,
    test: (p) =>
      view.hit(p) ? { target: 'chart.series', title: shortSymbol(c.symbol), cursor: 'pointer', open: 'chart.typeOptions' } : null,
  });
  return {
    ...base,
    restyle: () => {
      base.restyle();
      view.restyle();
    },
    destroy: () => {
      gone = true;
      off();
      row?.remove();
      view.destroy();
      base.destroy();
    },
  };
}

export const footprint: ChartTypeDef = {
  id: 'footprint',
  title: 'type.footprint',
  icon: 'type-footprint',
  group: 5,
  ownVolume: true,
  readable: 76,
  defaults: {
    mode: 'bidask',
    rowLayout: 'auto',
    ticks: 100,
    imbalances: true,
    imbalance: 300,
    stack: 3,
    valueArea: 70,
    bars: 'none',
    summary: true,
    up: '#089981',
    down: '#f23645',
    neutral: '#2962ff',
    pocShow: true,
    pocColor: '#ff9800',
    vaShow: true,
  },
  options: [], // from ../profile/type-options
  create,
};

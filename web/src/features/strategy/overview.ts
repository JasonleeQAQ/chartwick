import { formatDate } from '../../core/time';
import { t } from '../../core/i18n';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { money, percent, ratio, tone } from './format';
import { equityPlot, type EquityPlot } from './overview-data';
import { checkbox, segments, type TabContext, type TabView } from './parts';
import { createPlot, legendOf } from './plot';
import { tester } from './service';
import type { StrategyDetail } from './types';
import { view, type ViewFlag } from './view';

export const EQUITY_FLAGS: ViewFlag[] = ['hold', 'drawdown', 'excursions', 'swings'];

export function createOverview(): TabView {
  let ctx: TabContext | null = null;
  let shown: EquityPlot | null = null;
  const tiles = h('dl', { class: 'st-tiles' });
  const bar = h('div', { class: 'st-bar' });
  const plot = createPlot({
    label: t('strategy.equity'),
    onPick: (i) => {
      const at = shown?.at(i);
      if (!at || !ctx) return;
      if (at.trade) void tester.locate(ctx.s, at.trade);
      else void ctx.s.c.goTo(at.time);
    },
  });
  const foot = h('div', { class: 'st-hint' }, t('strategy.simulated'));
  foot.style.margin = '0';
  const el = h('div', { class: 'st-overview' }, tiles, bar, plot.el, foot);
  menuTarget(plot.el, () => (ctx?.detail ? { target: 'strategy.chart', chart: ctx.s.c, ids: [ctx.s.key], title: t('strategy.equity'), data: { equity: true, image: plot.image } } : null));

  const drawBar = (): void => {
    const v = view.get();
    const flags = v.axis === 'trade' ? EQUITY_FLAGS.filter((f) => f !== 'swings') : EQUITY_FLAGS;
    bar.replaceChildren(
      legendOf([{ label: t('strategy.equity'), color: '--st-equity' }, ...(v.hold ? [{ label: t('strategy.hold'), color: '--st-hold' }] : [])]),
      h('span', { class: 'spacer' }),
      ...flags.map((f) => checkbox(f, t(`strategy.show.${f}`), v[f], () => view.toggle(f))),
      segments({
        label: t('strategy.axis'),
        items: [
          { id: 'time', title: t('strategy.axis.time') },
          { id: 'trade', title: t('strategy.axis.trade') },
        ],
        value: v.axis,
        onPick: (id) => view.set('axis', id),
      }),
      segments({
        label: t('strategy.unit'),
        items: [
          { id: 'money', title: ctx?.detail?.config.currency || t('strategy.unit.money') },
          { id: 'percent', title: '%' },
        ],
        value: v.unit,
        onPick: (id) => view.set('unit', id),
      }),
    );
  };

  const draw = (): void => {
    const d = ctx?.detail;
    if (!d || !ctx) return;
    const { c } = ctx.s;
    const v = view.get();
    shown = equityPlot(d, v, (sec) => c.formatTime(sec));
    const byDate = (i: number): string => (v.axis === 'trade' ? (shown?.data.label(i) ?? '') : formatDate(d.series.t[i], c.timeStyle()));
    plot.set({ ...shown.data, label: byDate });
    tiles.replaceChildren(...tilesOf(d));
    drawBar();
  };
  const off = view.events.on('changed', draw);
  return {
    el,
    update(next) {
      const same = ctx?.detail === next.detail && ctx?.s.key === next.s.key;
      ctx = next;
      if (!same) draw();
    },
    destroy() {
      off();
      plot.destroy();
    },
  };
}

function tilesOf(d: StrategyDetail): HTMLElement[] {
  const cur = d.config.currency;
  const a = d.all;
  const tile = (id: string, title: string, value: string, small = '', cls = '', why?: string): HTMLElement =>
    h('div', { class: 'st-tile', data: { tile: id } }, h('dt', null, t(title)), h('dd', { class: cls, tip: why ? t(`strategy.why.${why}`) : undefined }, value, small ? h('small', null, small) : null));
  return [
    tile('netProfit', 'strategy.fig.netProfit', `${money(a.netProfit, true)} ${cur}`, percent(a.netProfitPct, true), tone(a.netProfit)),
    tile('maxDrawdown', 'strategy.fig.maxDrawdown', `${money(d.account.maxDrawdown)} ${cur}`, percent(d.account.maxDrawdownPct)),
    tile('winRate', 'strategy.profitable', percent(a.winRate), t('strategy.wonOf', { n: a.wins ?? 0, of: a.trades ?? 0 }), '', a.winRate === null ? d.why['all.winRate'] : undefined),
    tile('profitFactor', 'strategy.fig.profitFactor', ratio(a.profitFactor), '', '', a.profitFactor === null ? d.why['all.profitFactor'] : undefined),
    tile('buyHold', 'strategy.hold', `${money(d.account.buyHold, true)} ${cur}`, percent(d.account.buyHoldPct, true)),
    ...(a.openTrades ? [tile('openPnl', 'strategy.fig.openPnl', `${money(a.openPnl, true)} ${cur}`, percent(a.openPnlPct, true), tone(a.openPnl))] : []),
  ];
}

import { sourceIndex } from '../../indicators/data';
import { t } from '../../core/i18n';
import { money, percent, tone } from './format';
import type { PlotData, PlotPane, PlotSeries, TipRow } from './plot';
import { closedTrades, type Trade } from './trades';
import type { StrategyDetail } from './types';
import type { StrategyView } from './view';

type Row = number | null;

/** How far each value lies below the highest before it, 0 or less; in the unit of the curve. */
export function drawdowns(equity: readonly Row[], start: number, unit: 'money' | 'percent'): Row[] {
  let peak = start;
  return equity.map((v) => {
    if (v === null) return null;
    peak = Math.max(peak, v);
    return unit === 'money' ? v - peak : peak > 0 ? (v / peak - 1) * 100 : 0;
  });
}

export interface EquityPlot {
  data: PlotData;
  /** The trade at a position, or the time there */
  at(i: number): { trade?: Trade; time: number };
}

/** The curves of the overview: by bars, or by closed trades. */
export function equityPlot(d: StrategyDetail, v: StrategyView, time: (sec: number) => string): EquityPlot {
  const start = d.config.initialCapital;
  const pct = v.unit === 'percent';
  const scale = (x: Row): Row => (x === null ? null : pct ? (x / start - 1) * 100 : x);
  const trades = closedTrades(d);
  const byTrade = v.axis === 'trade';
  const { t: times, equity: curve, hold: held } = d.series;
  const equity = byTrade ? trades.map((x) => (x.cum === null ? null : start + x.cum)) : curve;
  const holdAt = (x: Trade): Row => held[Math.max(0, sourceIndex(times, x.exitT))] ?? null;
  const hold = byTrade ? trades.map(holdAt) : held;
  const before = byTrade && trades[0] ? start + (trades[0].cum ?? 0) - (trades[0].pnl ?? 0) : start;
  const falls = drawdowns(equity, Math.max(start, before), v.unit);
  const text = (x: Row, signed = false): string => (pct ? percent(x, signed) : money(x, signed));
  const n = equity.length;

  const main: PlotSeries[] = [];
  if (v.hold) main.push({ label: t('strategy.hold'), color: '--st-hold', kind: 'line', y: hold.map(scale) });
  main.push({ label: t('strategy.equity'), color: '--st-equity', kind: 'line', y: equity.map(scale) });
  const panes: PlotPane[] = [{ share: 3, series: main, level: pct ? 0 : start }];
  if (v.drawdown) {
    panes.push({ share: 1, title: t('strategy.drawdown'), zero: true, series: [{ label: t('strategy.drawdown'), color: '--down', fill: '--down-soft', kind: 'line', y: falls }] });
  }
  if (v.excursions && trades.length > 0) {
    const x = byTrade ? undefined : trades.map((e) => Math.max(0, sourceIndex(times, e.exitT)));
    const neg = (a: Row): Row => (a === null ? null : -a);
    panes.push({
      share: 1.2,
      title: t('strategy.excursions'),
      zero: true,
      series: [
        { label: t('strategy.fig.up'), color: '--up', kind: 'bars', x, y: trades.map((e) => (pct ? e.upPct : e.up)) },
        { label: t('strategy.fig.down'), color: '--down', kind: 'bars', x, y: trades.map((e) => neg(pct ? e.downPct : e.down)) },
      ],
    });
  }
  const bands =
    v.swings && !byTrade
      ? (d.swings ?? []).map((s) => ({ from: Math.max(0, sourceIndex(times, s.from)), to: Math.max(0, sourceIndex(times, s.to)), color: s.up ? '--up-soft' : '--down-soft' }))
      : undefined;

  const curves = (i: number): TipRow[] => [
    { label: t('strategy.equity'), value: `${money(equity[i])} (${percent(pct ? scale(equity[i]) : equity[i] === null ? null : ((equity[i] as number) / start - 1) * 100, true)})`, color: '--st-equity' },
    ...(v.hold ? [{ label: t('strategy.hold'), value: money(hold[i]), color: '--st-hold' }] : []),
    ...(v.drawdown ? [{ label: t('strategy.drawdown'), value: text(falls[i]), color: '--down' }] : []),
  ];
  return {
    data: {
      n,
      panes,
      bands,
      label: (i) => (byTrade ? `#${trades[i].no}` : time(times[i])),
      tip: (i) => {
        if (!byTrade) return { title: time(times[i]), rows: curves(i) };
        const x = trades[i];
        return {
          title: `#${x.no} ${t(x.side > 0 ? 'strategy.long' : 'strategy.short')} · ${time(x.exitT)}`,
          rows: [
            { label: t('strategy.fig.netPnl'), value: `${money(x.pnl, true)} (${percent(x.pct, true)})`, tone: tone(x.pnl) },
            ...curves(i),
            ...(v.excursions
              ? [
                  { label: t('strategy.fig.up'), value: `${money(x.up)} (${percent(x.upPct)})`, color: '--up' },
                  { label: t('strategy.fig.down'), value: `${money(x.down)} (${percent(x.downPct)})`, color: '--down' },
                ]
              : []),
          ],
        };
      },
    },
    at: (i) => (byTrade ? { trade: trades[i], time: trades[i].exitT } : { time: times[i] }),
  };
}

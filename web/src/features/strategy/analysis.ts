import { getLang, t } from '../../core/i18n';
import { formatDate, isIntraday, type TimeStyle } from '../../core/time';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { breakdown, byTime, histogram, meanHold, streaks } from './analysis-data';
import { TRADE_FIGURES } from './figures';
import { count, money, percent, ratio, tone } from './format';
import { figureTable, segments, type TabContext, type TabView } from './parts';
import { createPlot, legendOf, type PlotData } from './plot';
import { closedTrades, type Trade } from './trades';
import type { PeriodUnit, StrategyDetail } from './types';
import { ANALYSIS_PARTS, view, type StrategyView } from './view';

interface Part {
  data: PlotData;
  legend?: Array<{ label: string; color: string }>;
  facts?: Array<[string, string]>;
  /** Choices of this part */
  picker?: HTMLElement;
  extra?: HTMLElement;
}

export const PERIODS: PeriodUnit[] = ['day', 'week', 'month', 'quarter', 'year'];
const names = (unit: 'weekday' | 'month', n: number): string => {
  // The first Monday of 1970 was the fifth.
  const d = unit === 'weekday' ? new Date(Date.UTC(1970, 0, 5 + n)) : new Date(Date.UTC(1970, n, 1));
  return new Intl.DateTimeFormat(getLang(), { [unit]: 'short', timeZone: 'UTC' }).format(d);
};

function pick<K extends 'breakdown' | 'period' | 'streak' | 'times'>(key: K, ids: ReadonlyArray<StrategyView[K]>, now = view.get()[key]): HTMLElement {
  return segments<StrategyView[K]>({ label: t(`strategy.pick.${key}`), items: ids.map((id) => ({ id, title: t(`strategy.${key}.${id}`) })), value: now, onPick: (id) => view.set(key, id) });
}

function breakdownPart(trades: Trade[], v: StrategyView): Part {
  const list = breakdown(trades, v.breakdown);
  const bars = (['profit', 'loss', 'fee', 'net'] as const).map((k, i) => ({
    label: t(`strategy.part.${k}`),
    color: ['--up', '--down', '--st-hold', '--st-equity'][i],
    kind: 'bars' as const,
    y: list.map((s) => s[k]),
    slot: [i, 4] as [number, number],
  }));
  const name = (i: number): string => (list[i].name === '…' ? t('strategy.others') : v.breakdown === 'signal' ? list[i].name || '—' : t(`strategy.${list[i].name || 'all'}`));
  return {
    legend: bars,
    picker: pick('breakdown', ['total', 'side', 'signal']),
    data: {
      n: list.length,
      categories: true,
      panes: [{ share: 1, zero: true, series: bars }],
      label: name,
      tip: (i) => ({
        title: name(i),
        rows: [
          ...bars.map((b) => ({ label: b.label, value: money(b.y[i], true), color: b.color })),
          { label: t('strategy.fig.trades'), value: `${count(list[i].trades)} (${percent(list[i].trades ? (100 * list[i].wins) / list[i].trades : null)})` },
        ],
      }),
    },
  };
}

function periodPart(d: StrategyDetail, v: StrategyView): Part {
  const list = d.periods[v.period] ?? [];
  const style: TimeStyle = { zone: d.timezone };
  const name = (i: number): string => {
    const text = formatDate(list[i].t, style);
    if (v.period === 'year') return text.slice(0, 4);
    if (v.period === 'quarter') return `${text.slice(0, 4)} Q${Math.floor((Number(text.slice(5, 7)) - 1) / 3) + 1}`;
    return v.period === 'month' ? text.slice(0, 7) : text;
  };
  const bars = [
    { label: t('strategy.strategy'), color: '--st-equity', kind: 'bars' as const, y: list.map((p) => p.pnl), slot: [0, 2] as [number, number] },
    { label: t('strategy.hold'), color: '--st-hold', kind: 'bars' as const, y: list.map((p) => p.hold), slot: [1, 2] as [number, number] },
  ];
  const better = list.filter((p) => (p.pnl ?? 0) > (p.hold ?? 0)).length;
  return {
    legend: bars,
    picker: pick('period', PERIODS),
    facts: [
      [t('strategy.period.won'), `${list.filter((p) => (p.pnl ?? 0) > 0).length} / ${list.length}`],
      [t('strategy.period.better'), `${better} / ${list.length}`],
    ],
    data: {
      n: list.length,
      categories: list.length <= 60,
      panes: [{ share: 1, zero: true, series: bars }],
      label: name,
      tip: (i) => ({
        title: name(i),
        rows: [
          { label: bars[0].label, value: money(list[i].pnl, true), color: '--st-equity' },
          { label: bars[1].label, value: money(list[i].hold, true), color: '--st-hold' },
          { label: t('strategy.fig.trades'), value: count(list[i].trades) },
          { label: t('strategy.period.up'), value: money(list[i].up) },
          { label: t('strategy.period.down'), value: money(list[i].down) },
        ],
      }),
    },
  };
}

function distributionPart(d: StrategyDetail, trades: Trade[]): Part {
  const returns = trades.map((x) => x.pct).filter((v): v is number => v !== null);
  const bins = histogram(returns);
  const step = bins.length > 0 ? bins[0].to - bins[0].from : 1;
  // Bins are positions; a return lies between two of them.
  const place = (v: number | null): number | null => (v === null || bins.length === 0 || step === 0 ? null : (v - bins[0].from) / step - 0.5);
  const a = d.all;
  const marks = [
    { x: place(a.avgLossPct), label: `${t('strategy.fig.avgLoss')} ${percent(a.avgLossPct)}` },
    { x: place(a.avgWinPct), label: `${t('strategy.fig.avgWin')} ${percent(a.avgWinPct)}` },
  ].filter((m): m is { x: number; label: string } => m.x !== null);
  const won = bins.map((b) => (b.from >= 0 ? b.count : 0));
  const lost = bins.map((b) => (b.from < 0 ? b.count : 0));
  const parts = [
    { n: a.wins ?? 0, color: '--up', label: t('strategy.fig.wins') },
    { n: a.losses ?? 0, color: '--down', label: t('strategy.fig.losses') },
    { n: a.even ?? 0, color: '--text-muted', label: t('strategy.fig.even') },
  ];
  const edge = (v: number): string => percent(v, true).replace(/\.?0+%$/, '%');
  return {
    legend: parts.map((p) => ({ label: `${p.label} ${count(p.n)}${a.trades ? ` (${percent((100 * p.n) / a.trades)})` : ''}`, color: p.color })),
    extra: h('div', { class: 'st-split', 'aria-hidden': 'true' }, parts.filter((p) => p.n > 0).map((p) => h('i', { style: { flex: String(p.n), background: `var(${p.color})` } }))),
    data: {
      n: bins.length,
      categories: true,
      marks,
      panes: [
        {
          share: 1,
          zero: true,
          series: [
            { label: '', color: '--up', kind: 'bars', y: won },
            { label: '', color: '--down', kind: 'bars', y: lost },
          ],
        },
      ],
      label: (i) => edge(bins[i].from),
      tip: (i) => ({ title: `${edge(bins[i].from)} … ${edge(bins[i].to)}`, rows: [{ label: t('strategy.fig.trades'), value: count(bins[i].count) }] }),
    },
  };
}

function streakPart(trades: Trade[], v: StrategyView, when: (sec: number) => string): Part {
  const list = streaks(trades);
  const byCount = v.streak === 'count';
  const most = (win: boolean): number => list.filter((s) => s.win === win).reduce((n, s) => Math.max(n, s.count), 0);
  const mean = (win: boolean): number | null => {
    const l = list.filter((s) => s.win === win);
    return l.length > 0 ? l.reduce((n, s) => n + s.count, 0) / l.length : null;
  };
  return {
    picker: pick('streak', ['count', 'money']),
    facts: [
      [t('strategy.fig.winStreak'), count(most(true))],
      [t('strategy.streak.meanWin'), ratio(mean(true), 1)],
      [t('strategy.fig.lossStreak'), count(most(false))],
      [t('strategy.streak.meanLoss'), ratio(mean(false), 1)],
    ],
    data: {
      n: list.length,
      panes: [{ share: 1, zero: true, series: [{ label: '', color: '--up', negative: '--down', kind: 'bars', y: list.map((s) => (byCount ? (s.win ? s.count : -s.count) : s.pnl)) }] }],
      label: (i) => String(i + 1),
      tip: (i) => ({
        title: t(list[i].win ? 'strategy.streak.win' : 'strategy.streak.loss', { n: list[i].count }),
        rows: [
          { label: t('strategy.fig.netPnl'), value: money(list[i].pnl, true), tone: tone(list[i].pnl) },
          { label: t('strategy.from'), value: when(list[i].from) },
          { label: t('strategy.to'), value: when(list[i].to) },
        ],
      }),
    },
  };
}

function timePart(d: StrategyDetail, trades: Trade[], v: StrategyView): Part {
  const hours = isIntraday(d.tf);
  const unit = v.times === 'hour' && !hours ? 'weekday' : v.times;
  const list = byTime(trades, unit, d.timezone);
  const name = (i: number): string => (unit === 'hour' ? `${String(i).padStart(2, '0')}:00` : names(unit, i));
  const best = list.reduce((a, b) => (b.pnl > a.pnl ? b : a), list[0]);
  const held = meanHold(trades);
  const days = held === null ? null : held / 86_400;
  return {
    legend: [
      { label: t('strategy.fig.wins'), color: '--up' },
      { label: t('strategy.fig.losses'), color: '--down' },
    ],
    picker: pick('times', hours ? ['hour', 'weekday', 'month'] : ['weekday', 'month'], unit),
    facts: [
      [t('strategy.times.best'), best.pnl > 0 ? `${name(best.at)} (${money(best.pnl, true)})` : '—'],
      [t('strategy.times.held'), days === null ? '—' : days >= 1 ? t('strategy.days', { n: ratio(days, 1) }) : t('strategy.hours', { n: ratio(days * 24, 1) })],
      [t('strategy.times.zone'), d.timezone],
    ],
    data: {
      n: list.length,
      categories: true,
      panes: [
        {
          share: 1,
          zero: true,
          format: (x) => String(Math.abs(x)),
          series: [
            { label: '', color: '--up', kind: 'bars', y: list.map((s) => s.wins) },
            { label: '', color: '--down', kind: 'bars', y: list.map((s) => -s.losses) },
          ],
        },
      ],
      label: name,
      tip: (i) => ({
        title: name(i),
        rows: [
          { label: t('strategy.fig.wins'), value: count(list[i].wins), color: '--up' },
          { label: t('strategy.fig.losses'), value: count(list[i].losses), color: '--down' },
          { label: t('strategy.fig.netPnl'), value: money(list[i].pnl, true), tone: tone(list[i].pnl) },
        ],
      }),
    },
  };
}

function marginPart(d: StrategyDetail, when: (sec: number) => string, day: (sec: number) => string): Part {
  const { t: times, margin } = d.series;
  return {
    facts: [
      [t('strategy.fig.avgMargin'), money(d.all.avgMargin)],
      [t('strategy.fig.maxMargin'), money(d.all.maxMargin)],
      [t('strategy.fig.marginCalls'), count(d.all.marginCalls)],
    ],
    data: {
      n: times.length,
      panes: [{ share: 1, zero: true, format: (x) => percent(x).replace(/\.00%$/, '%'), series: [{ label: '', color: '--st-equity', kind: 'line', y: margin }] }],
      label: (i) => day(times[i]),
      tip: (i) => ({ title: when(times[i]), rows: [{ label: t('strategy.margin.used'), value: percent(margin[i]) }] }),
    },
  };
}

/** What the trades have in common: numbers, then one question at a time as a chart. */
export function createAnalysis(): TabView {
  let ctx: TabContext | null = null;
  const bar = h('div', { class: 'st-bar' });
  const facts = h('div', { class: 'st-facts' });
  const extra = h('div');
  const plot = createPlot({ label: t('strategy.tab.analysis') });
  const table = h('div');
  const box = h('div', { class: 'st-analysis' }, bar, facts, extra, plot.el);
  const el = h('div', null, box, table);
  menuTarget(box, () => (ctx?.detail ? { target: 'strategy.chart', chart: ctx.s.c, ids: [ctx.s.key], title: t('strategy.tab.analysis'), data: { image: plot.image } } : null));
  let shown: StrategyDetail | null = null;
  let trades: Trade[] = [];

  const draw = (): void => {
    const d = ctx?.detail;
    if (!d || !ctx) return;
    const { c } = ctx.s;
    if (d !== shown) {
      shown = d;
      trades = closedTrades(d);
      table.replaceChildren(figureTable(d, TRADE_FIGURES));
    }
    const v = view.get();
    const when = (sec: number): string => c.formatTime(sec);
    const make: Record<StrategyView['analysis'], () => Part> = {
      breakdown: () => breakdownPart(trades, v),
      periods: () => periodPart(d, v),
      distribution: () => distributionPart(d, trades),
      streaks: () => streakPart(trades, v, when),
      times: () => timePart(d, trades, v),
      margin: () => marginPart(d, when, (sec) => formatDate(sec, c.timeStyle())),
    };
    const part = make[v.analysis]();
    bar.replaceChildren(
      segments({ label: t('strategy.tab.analysis'), items: ANALYSIS_PARTS.map((id) => ({ id, title: t(`strategy.analysis.${id}`) })), value: v.analysis, onPick: (id) => view.set('analysis', id) }),
      ...(part.picker ? [part.picker] : []),
      h('span', { class: 'spacer' }),
      ...(part.legend ? [legendOf(part.legend)] : []),
    );
    facts.replaceChildren(...(part.facts ?? []).map(([k, x]) => h('span', null, `${k} `, h('b', null, x))));
    facts.hidden = !part.facts;
    extra.replaceChildren(...(part.extra ? [part.extra] : []));
    extra.hidden = !part.extra;
    plot.set(part.data);
  };
  const off = view.events.on('changed', draw);
  return {
    el,
    update(next) {
      ctx = next;
      if (next.detail !== shown) draw();
    },
    destroy() {
      off();
      plot.destroy();
    },
  };
}

import { formatPrice } from '../../core/format';
import { t } from '../../core/i18n';
import { h, type Child } from '../../ui/dom';
import { money, signedMoney, signedPercent, tone } from './format';
import type { History, PaperAccount, Stats } from './types';

const SVG = 'http://www.w3.org/2000/svg';

/** The equity after every change, as one line over the start balance. */
export function equityCurve(points: History['equity'], start: number, now: number): HTMLElement {
  const values = [...points.map((p) => p.equity), now];
  const box = h('div', { class: 'paper-curve', role: 'img', 'aria-label': t('paper.curve') });
  const lo = Math.min(start, ...values);
  const hi = Math.max(start, ...values);
  const span = hi - lo || Math.max(1, Math.abs(hi) * 0.01);
  const [W, H, PAD] = [600, 120, 6];
  const y = (v: number): number => PAD + (1 - (v - lo) / span) * (H - 2 * PAD);
  const x = (i: number): number => (values.length < 2 ? 0 : (i / (values.length - 1)) * W);
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  const line = (points_: string, cls: string): void => {
    const el = document.createElementNS(SVG, 'polyline');
    el.setAttribute('points', points_);
    el.setAttribute('class', cls);
    el.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.append(el);
  };
  line(`0,${y(start)} ${W},${y(start)}`, 'base');
  line(values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' '), now >= start ? 'up' : 'down');
  box.append(svg, h('span', { class: 'paper-curve-hi' }, formatPrice(hi, 2)), h('span', { class: 'paper-curve-lo' }, formatPrice(lo, 2)));
  return box;
}

export function heldText(sec: number): string {
  if (sec >= 2 * 86_400) return t('paper.held.days', { n: (sec / 86_400).toFixed(1) });
  if (sec >= 7200) return t('paper.held.hours', { n: (sec / 3600).toFixed(1) });
  return t('paper.held.minutes', { n: Math.round(sec / 60) });
}

/** The figures of closed trades: all, long and short. */
export function statsTable(a: PaperAccount, x: History): HTMLElement {
  const { report: r } = x;
  const signed = (v: number): Child => h('span', { class: tone(v) }, signedMoney(v, a.currency));
  const rows: Array<[string, (s: Stats) => Child]> = [
    ['net', (s) => signed(s.net)],
    ['trades', (s) => String(s.trades)],
    ['winRate', (s) => (s.trades ? `${s.winRate.toFixed(1)}% (${s.wins} / ${s.losses})` : '—')],
    ['profitFactor', (s) => (s.grossLoss > 0 ? s.profitFactor.toFixed(2) : s.grossProfit > 0 ? '∞' : '—')],
    ['average', (s) => signed(s.average)],
    ['averageWin', (s) => money(s.averageWin, a.currency)],
    ['averageLoss', (s) => money(s.averageLoss, a.currency)],
    ['largestWin', (s) => money(s.largestWin, a.currency)],
    ['largestLoss', (s) => money(s.largestLoss, a.currency)],
    ['grossProfit', (s) => money(s.grossProfit, a.currency)],
    ['grossLoss', (s) => money(s.grossLoss, a.currency)],
    ['streak', (s) => `${s.winStreak} / ${s.lossStreak}`],
    ['held', (s) => (s.trades ? heldText(s.held) : '—')],
    ['fees', (s) => money(s.fees, a.currency)],
  ];
  const ratio = (v: number): string => (v ? v.toFixed(2) : `— (${t('paper.stats.few')})`);
  const one = (key: string, value: Child): HTMLElement => h('tr', null, h('th', { scope: 'row' }, t(`paper.stats.${key}`)), h('td', { class: 'right', data: { stat: key } }, value));
  return h(
    'div',
    { class: 'paper-stats' },
    h(
      'table',
      { class: 'table' },
      h('thead', null, h('tr', null, h('th'), h('th', { class: 'right' }, t('paper.stats.all')), h('th', { class: 'right' }, t('paper.long')), h('th', { class: 'right' }, t('paper.short')))),
      h('tbody', null, rows.map(([key, f]) => h('tr', { data: { stat: key } }, h('th', { scope: 'row' }, t(`paper.stats.${key}`)), h('td', { class: 'right' }, f(r.all)), h('td', { class: 'right' }, f(r.long)), h('td', { class: 'right' }, f(r.short))))),
    ),
    h(
      'table',
      { class: 'table' },
      h(
        'tbody',
        null,
        one('return', h('span', { class: tone(r.returnPct) }, signedPercent(r.returnPct))),
        one('maxDD', `${money(r.maxDD, a.currency)} (${r.maxDDPct.toFixed(2)}%)`),
        one('sharpe', ratio(r.sharpe)),
        one('sortino', ratio(r.sortino)),
        one('fees', money(r.commission, a.currency)),
      ),
    ),
  );
}

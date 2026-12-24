import { formatPrice, shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { formatLocal } from '../../core/time';
import { h, setText, type Child } from '../../ui/dom';
import { money, signedMoney, signedPercent, tone } from './format';
import type { History, PaperAccount, Payout, Stats } from './types';

const SVG = 'http://www.w3.org/2000/svg';

/** The equity over time, as one line over the start balance; the pointer reads off a moment of it. */
export function equityCurve(a: Pick<PaperAccount, 'start' | 'currency' | 'clock'>, points: History['equity'], now: number, payouts: readonly Payout[] = []): HTMLElement {
  const { start } = a;
  const end = Math.max(points.at(-1)?.t ?? 0, a.clock || Date.now() / 1000);
  const all = [...points.map((p) => ({ t: p.t, v: p.equity })), { t: end, v: now }];
  const read = h('span', { class: 'paper-curve-read', hidden: true });
  const cursor = h('i', { class: 'paper-curve-at', hidden: true });
  const box = h('div', { class: 'paper-curve', role: 'img', 'aria-label': t('paper.curve') });
  const lo = all.reduce((n, p) => Math.min(n, p.v), start);
  const hi = all.reduce((n, p) => Math.max(n, p.v), start);
  const from = all[0].t;
  const long = end - from || 1;
  const [W, H, PAD] = [600, 120, 6];
  // Nothing won or lost: one line through the middle, with its value once
  const flat = hi === lo;
  const y = (v: number): number => (flat ? H / 2 : PAD + (1 - (v - lo) / (hi - lo)) * (H - 2 * PAD));
  const x = (at: number): number => ((at - from) / long) * W;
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
  line(all.map((p) => `${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(' '), now >= start ? 'up' : 'down');
  box.append(svg, h('span', { class: 'paper-curve-hi' }, formatPrice(hi, 2)), cursor, read);
  if (!flat) box.append(h('span', { class: 'paper-curve-lo' }, formatPrice(lo, 2)));
  // The nearest point; between two of them nothing was noted.
  const nearest = (when: number): number => {
    const i = all.findIndex((p) => p.t >= when);
    return i <= 0 ? Math.max(i, 0) : when - all[i - 1].t < all[i].t - when ? i - 1 : i;
  };
  const paid = payouts.filter((p) => p.t && p.t >= from).map((p) => ({ p, at: all[nearest(p.t ?? 0)] }));
  for (const spot of new Set(paid.map((d) => d.at))) box.append(h('i', { class: 'paper-curve-paid', style: { left: `${(x(spot.t) / W) * 100}%`, top: `${(y(spot.v) / H) * 100}%` } }));
  const off = (): void => {
    cursor.hidden = read.hidden = true;
  };
  const at = (ev: PointerEvent): void => {
    const r = svg.getBoundingClientRect();
    if (!(r.width > 0)) return;
    const px = Math.min(Math.max(ev.clientX - r.left, 0), r.width);
    // On a mark it is that moment: many points may lie within a pixel of it.
    const near = paid.filter((d) => Math.abs((x(d.at.t) / W) * r.width - px) < 5);
    const p = near.at(-1)?.at ?? all[nearest(from + (px / r.width) * long)];
    const dividends = near.map((d) => `${shortSymbol(d.p.symbol)} ${signedMoney(d.p.amount, a.currency)}`).join(', ');
    cursor.style.left = `${(x(p.t) / W) * 100}%`;
    setText(read, `${formatLocal(p.t)} · ${money(p.v, a.currency)} · ${signedPercent(start > 0 ? ((p.v - start) / start) * 100 : 0)}${dividends ? ` · ${t('paper.stats.dividends')} ${dividends}` : ''}`);
    cursor.hidden = read.hidden = false;
  };
  box.addEventListener('pointermove', at);
  box.addEventListener('pointerdown', at);
  box.addEventListener('pointerleave', off);
  return box;
}

export function heldText(sec: number): string {
  if (sec >= 2 * 86_400) return t('paper.held.days', { n: (sec / 86_400).toFixed(1) });
  if (sec >= 7200) return t('paper.held.hours', { n: (sec / 3600).toFixed(1) });
  return t('paper.held.minutes', { n: Math.round(sec / 60) });
}

/** The figures of closed trades: all, long and short; and what is still open, which none of them counts. */
export function statsTable(a: PaperAccount, x: History, open: number): HTMLElement {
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
        Object.keys(a.positions).length > 0 ? one('open', signed(open)) : null,
        one('return', h('span', { class: tone(r.returnPct) }, signedPercent(r.returnPct))),
        one('maxDD', `${money(r.maxDD, a.currency)} (${r.maxDDPct.toFixed(2)}%)`),
        one('sharpe', ratio(r.sharpe)),
        one('sortino', ratio(r.sortino)),
        one('fees', money(r.commission, a.currency)),
        a.kind === 'paper' ? one('dividends', signed(r.dividends ?? 0)) : null,
      ),
    ),
  );
}

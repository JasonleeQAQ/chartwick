import { formatPrice } from '../../core/format';
import { t } from '../../core/i18n';
import { h } from '../../ui/dom';
import type { Rating, Vote } from './api';
import type { Block, Ctx } from './block';
import { detailSettings, RATING_TFS } from './settings';
import { svg } from './svg';

/** Limits between strong sell, sell, neutral, buy and strong buy */
const LIMITS = [-1, -0.5, -0.1, 0.1, 0.5, 1];
const GRADES = ['strongSell', 'sell', 'neutral', 'buy', 'strongBuy'] as const;
export type Grade = (typeof GRADES)[number];

/** What a rating between -1 and 1 is called. */
export function gradeOf(v: number): Grade {
  if (v < -0.5) return 'strongSell';
  if (v < -0.1) return 'sell';
  if (v <= 0.1) return 'neutral';
  return v <= 0.5 ? 'buy' : 'strongBuy';
}

const at = (v: number, r: number): [number, number] => {
  const a = (Math.PI * (1 - v)) / 2;
  return [60 + r * Math.cos(a), 58 - r * Math.sin(a)];
};
const xy = (p: [number, number]): string => p.map((n) => n.toFixed(2)).join(' ');

/** A half circle in five parts with a needle. */
function dial(value: number): SVGElement {
  const now = gradeOf(value);
  const arcs = GRADES.map((g, i) => {
    // A small gap between the parts
    const [a, b] = [LIMITS[i] + (i > 0 ? 0.015 : 0), LIMITS[i + 1] - (i < 4 ? 0.015 : 0)];
    return svg('path', { d: `M${xy(at(a, 50))}A50 50 0 0 1 ${xy(at(b, 50))}`, class: `dt-arc ${g}${g === now ? ' on' : ''}` });
  });
  const tip = at(Math.max(-1, Math.min(1, value)), 40);
  return svg(
    'svg',
    { viewBox: '0 0 120 66', class: 'dt-dial', 'aria-hidden': 'true' },
    ...arcs,
    svg('path', { d: `M60 58L${xy(tip)}`, class: 'dt-needle' }),
    svg('circle', { cx: '60', cy: '58', r: '3.5', class: 'dt-pin' }),
  );
}

const count = (list: Vote[], v: Vote['vote']): number => list.filter((x) => x.vote === v).length;

function gauge(c: Ctx, id: 'all' | 'averages' | 'oscillators', value: number, list: Vote[], tf: string): HTMLElement {
  const grade = t(`det.grade.${gradeOf(value)}`);
  const el = h(
    'div',
    { class: `dt-gauge ${id}`, data: { gauge: id, grade: gradeOf(value) }, tip: `${value.toFixed(2)} (−1 … 1)` },
    dial(value),
    h('b', { class: `dt-grade ${gradeOf(value)}` }, grade),
    h('span', { class: 'dt-gauge-name' }, t(`det.rating.${id}`)),
    h(
      'span',
      { class: 'dt-counts' },
      ([-1, 0, 1] as const).map((v) => h('span', null, h('b', null, count(list, v)), t(v < 0 ? 'det.vote.sell' : v > 0 ? 'det.vote.buy' : 'det.vote.neutral'))),
    ),
  );
  return c.item(el, () => ({ label: `${t(`det.rating.${id}`)} ${tf}`, value: `${grade} (${value.toFixed(2)})`, tf }));
}

const isLine = (id: string): boolean => !['rsi', 'stochastic', 'cci', 'adx', 'ao', 'momentum', 'macd', 'stochRsi', 'williams', 'power', 'ultimate'].includes(id);

function voteTables(c: Ctx, r: Rating): HTMLElement {
  const row = (v: Vote): HTMLElement => {
    const average = /^([se]ma)(\d+)$/.exec(v.id);
    const name = average ? `${average[1].toUpperCase()} (${average[2]})` : t(`det.vote.${v.id}`);
    const value = v.value === null ? '—' : isLine(v.id) ? c.price(v.value) : formatPrice(v.value, Math.abs(v.value) < 1 ? 4 : 2);
    const says = t(v.vote < 0 ? 'det.vote.sell' : v.vote > 0 ? 'det.vote.buy' : 'det.vote.neutral');
    const el = h('div', { class: 'dt-vote', data: { vote: v.id } }, h('span', null, name), h('b', null, value), h('span', { class: v.vote < 0 ? 'down' : v.vote > 0 ? 'up' : 'muted' }, says));
    return c.item(el, () => ({ label: name, value: `${value}, ${says}`, ...(isLine(v.id) && v.value !== null ? { price: v.value } : {}), tf: r.tf }));
  };
  const table = (id: 'averages' | 'oscillators'): HTMLElement => h('div', { class: 'dt-votes' }, h('div', { class: 'dt-sub' }, t(`det.rating.${id}`)), r.votes[id].map(row));
  return h('div', { class: 'dt-vote-tables' }, table('oscillators'), table('averages'));
}

export const ratingBlock: Block = {
  id: 'rating',
  draw(c) {
    const { tf, votes } = detailSettings.get();
    const open = c.large || votes;
    const r = c.get('rating', tf);
    const chips = h(
      'div',
      { class: 'dt-chips', role: 'group' },
      RATING_TFS.map((x) => h('button', { type: 'button', class: `dt-chip${x === tf ? ' on' : ''}`, 'aria-pressed': String(x === tf), data: { tf: x }, on: { click: () => detailSettings.set({ tf: x }) } }, x)),
    );
    const say = (text: string) => ({ body: [chips, h('div', { class: 'dt-wait' }, t(text))] });
    if (r === undefined) return say('det.wait');
    if (r === null) return say('det.failed');
    if (r.bars < 30) return say('det.rating.few');
    const all = [...r.votes.averages, ...r.votes.oscillators];
    return {
      body: [
        chips,
        h(
          'div',
          { class: 'dt-gauges' },
          gauge(c, 'oscillators', r.oscillators, r.votes.oscillators, tf),
          gauge(c, 'all', r.rating, all, tf),
          gauge(c, 'averages', r.averages, r.votes.averages, tf),
        ),
        !c.large && h('button', { type: 'button', class: 'btn sm dt-more', 'aria-expanded': String(open), data: { act: 'votes' }, on: { click: () => detailSettings.set({ votes: !open }) } }, t(open ? 'det.votes.hide' : 'det.votes.show')),
        open && voteTables(c, r),
        h('div', { class: 'dt-note' }, t('det.rating.note')),
      ],
      source: r.source,
      date: new Date(r.time * 1000).toLocaleString([], { dateStyle: 'medium', timeStyle: /[mh]$/.test(tf) ? 'short' : undefined }),
    };
  },
};

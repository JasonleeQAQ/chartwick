import { commands } from '../../core/commands';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { formatClock } from '../../core/time';
import { zoneNow } from '../../panels/alerts/format';
import { outside } from '../../panels/details/news';
import { menuTarget } from '../../ui/contextmenu';
import { h, setTip } from '../../ui/dom';
import { dateAt, dateText } from '../calendar/week';
import { toTabs } from '../paper/csv';
import type { Story } from './api';
import type { Surface } from './state';
import { titleOf } from './title';

const FEW = 3;

/** Of a filing whose time is not known only the day is, wherever one looks from. */
export const dayOf = (s: Story, zone = zoneNow()): string => dateAt(s.time, s.dayOnly ? 'UTC' : zone);
const clock = (time: number): string => formatClock(time, { zone: zoneNow() }).slice(0, 5);

/** The list for the clipboard, which may be pasted into a spreadsheet: titles come from outside. */
export const linesOf = (list: readonly Story[]): string => list.map((s) => toTabs([`${dayOf(s)} ${s.dayOnly ? '' : clock(s.time)}`.trim(), s.symbols?.map(shortSymbol).join(' '), titleOf(s), s.paper || s.source, s.url].filter((v): v is string => Boolean(v)))).join('\n');

/** A story: when, what, whose, and about which symbols. Its parts change places with the width. */
export function storyRow(s: Story, on: Surface, o: { fresh: boolean; open: boolean; toggle(): void }): HTMLElement {
  const symbols = s.symbols ?? [];
  const more = s.more ?? [];
  const tags = [
    ...symbols.slice(0, FEW).map((symbol) => h('button', { type: 'button', class: 'nw-code', data: { symbol }, tip: t('news.chart', { name: shortSymbol(symbol) }), on: { click: () => commands.run('news.chart', { symbol }) } }, shortSymbol(symbol))),
    symbols.length > FEW && h('span', { class: 'nw-tag' }, `+${symbols.length - FEW}`),
    ...(symbols.length === 0 ? (s.markets ?? []).map((m) => h('span', { class: 'nw-tag' }, t(`news.market.${m}`))) : []),
  ];
  const others = h('button', { type: 'button', class: 'nw-more', 'aria-expanded': String(o.open), data: { act: 'others' }, on: { click: o.toggle } }, t(more.length === 1 ? 'news.others.one' : 'news.others', { n: more.length }));
  setTip(others, more.slice(0, 6).map((c) => c.paper).join(', '));
  const row = h(
    'div',
    { class: `nw-row${o.fresh ? ' fresh' : ''}`, data: { id: s.id, kind: s.kind } },
    h('span', { class: 'nw-time' }, s.dayOnly ? '' : clock(s.time)),
    outside(s.url, 'nw-title', titleOf(s)),
    h('span', { class: 'nw-meta' }, h('span', { class: 'nw-tags' }, tags), h('span', { class: 'nw-paper' }, s.paper || s.source), more.length > 0 && others),
  );
  menuTarget(row, () => ({ target: 'news.story', title: titleOf(s), data: { story: s, on } }));
  if (!o.open || more.length === 0) return row;
  const list = more.map((c) => {
    const el = h('div', { class: 'nw-row nw-other', data: { other: c.url } }, h('span', { class: 'nw-time' }, clock(c.time)), outside(c.url, 'nw-title', c.title), h('span', { class: 'nw-meta' }, h('span', { class: 'nw-paper' }, c.paper)));
    menuTarget(el, () => ({ target: 'news.story', title: c.title, data: { story: { ...s, ...c, more: undefined }, on } }));
    return el;
  });
  return h('div', { class: 'nw-group', data: { id: s.id } }, row, list);
}

export const dayHead = (day: string): HTMLElement => h('h2', { class: 'nw-day', data: { day } }, day === dateAt(Date.now() / 1000, zoneNow()) ? `${t('news.today')} · ${dateText(day)}` : dateText(day));

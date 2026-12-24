import { charts } from '../../chart/host';
import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { debounce } from '../../core/scheduler';
import { workspace } from '../../layout/workspace';
import { menuTarget } from '../../ui/contextmenu';
import { h, isPhone } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { moversCountry } from './countries';
import { hasChart } from './coins';
import { isSigned, numberText, rowCode } from './format';
import { rowLogo } from './logo';
import { colName, market, mt } from './market';
import type { NumberId } from './model';
import { floor, venue } from './state';
import type { ListsReply, StockRow } from './types';

/** The number a list is ordered by, where it is not the change of the day */
const SHOWS: Record<string, NumberId> = { active: 'turnover', unusual: 'relVolume', gapUp: 'gap', gapDown: 'gap', extGainers: 'extPct', extLosers: 'extPct', extActive: 'extVolume', volatile: 'range', nearHigh: 'fromHigh', nearLow: 'fromLow', oversold: 'rsi', overbought: 'rsi', newest: 'age', weekUp: 'pct7d', weekDown: 'pct7d' };

export const tone = (id: NumberId, v: number | undefined): string => (isSigned(id) && v ? (v > 0 ? ' up' : ' down') : '');
const number = (id: NumberId, v: number | undefined): string => (id === 'relVolume' && v !== undefined ? `${v.toFixed(1)}×` : numberText(id, v));

/** What is asked for: so many of each list, of the size and the exchange that are chosen */
export const listsOf = (n: number): string => `n=${n}${floor.get() > 0 ? `&f=cap:${floor.get()}:` : ''}${venue.get() ? `&venue=${venue.get()}` : ''}${moversCountry.get() ? `&country=${moversCountry.get()}` : ''}${market.now.sets.extended ? '&cols=extPct' : ''}`;

export interface Cards {
  el: HTMLElement;
  draw(tops: ListsReply['tops']): void;
  destroy(): void;
}

/** The lists of what moves in the market that is shown, a card each. */
export function createCards(): Cards {
  let active = charts.active()?.symbol ?? '';
  const follow = debounce((symbol: string) => commands.run('markets.show', { symbol }), 250);
  const el = h('div', { class: 'mv-cards' });

  const line = (r: StockRow, shows: NumberId | undefined): HTMLElement => {
    const row = h(
      'button',
      {
        type: 'button',
        class: `mv-row${r.symbol === active ? ' current' : ''}`,
        data: { symbol: r.symbol },
        tip: hasChart(r.symbol) ? undefined : t('mkt.noChart'),
        on: {
          // A phone has no room for both: there a tap opens the chart.
          click: () => (isPhone() ? commands.run('markets.chart', { symbol: r.symbol }) : follow(r.symbol)),
          dblclick: () => {
            follow.cancel();
            commands.run('markets.chart', { symbol: r.symbol });
          },
        },
      },
      rowLogo(r),
      h('span', { class: 'mk-code' }, rowCode(r)),
      h('span', { class: 'mk-name' }, r.name),
      h('span', { class: 'mv-num' }, numberText('price', r.price)),
      h('span', { class: `mv-num${tone('pct', r.pct)}` }, numberText('pct', r.pct)),
      shows && h('span', { class: `mv-num strong${tone(shows, r[shows])}` }, number(shows, r[shows])),
    );
    menuTarget(row, () => ({ target: 'markets.stock', ids: [r.symbol], data: { row: r, from: 'movers' }, title: `${rowCode(r)} · ${r.name}` }));
    return row;
  };

  const card = ({ id, rows }: ListsReply['tops'][number]): HTMLElement => {
    const name = mt(`mkt.preset.${id}`);
    const shows = SHOWS[id];
    const head = h(
      'div',
      { class: 'mv-head' },
      h('button', { type: 'button', class: 'mv-title', tip: t('mkt.showAll'), on: { click: () => commands.run('markets.showAll', { preset: id }) } }, name, icon('chevron-right')),
      shows && h('span', { class: 'mv-shows' }, colName(shows)),
    );
    menuTarget(head, () => ({ target: 'markets.list', data: { id, rows }, title: name }));
    return h('section', { class: `mv-card${shows ? ' more' : ''}`, 'aria-label': name, data: { list: id } }, head, rows.map((r) => line(r, shows)));
  };

  const off = workspace.events.on('active', (c) => {
    active = c?.symbol ?? '';
    el.querySelectorAll<HTMLElement>('.mv-row').forEach((row) => row.classList.toggle('current', row.dataset.symbol === active));
  });
  return {
    el,
    draw(tops) {
      // What had the focus has it again in the new list.
      const had = document.activeElement instanceof HTMLElement && el.contains(document.activeElement) ? [document.activeElement.closest<HTMLElement>('[data-list]')?.dataset.list, document.activeElement.dataset.symbol] : null;
      el.replaceChildren(...tops.map(card));
      if (had?.[1]) el.querySelector<HTMLElement>(`[data-list="${had[0]}"] [data-symbol="${CSS.escape(had[1])}"]`)?.focus({ preventScroll: true });
    },
    destroy() {
      off();
      follow.cancel();
    },
  };
}

/** How many rose and fell */
export function fillBreadth(place: HTMLElement, { breadth: { up, down, same, high, low } }: ListsReply): void {
  place.replaceChildren(
    h('span', { class: 'up' }, t('mkt.breadth.up', { n: up })),
    bar(up, down),
    h('span', { class: 'down' }, t('mkt.breadth.down', { n: down })),
    h('span', { class: 'mv-quiet' }, [same > 0 && t('mkt.breadth.same', { n: same }), market.id !== 'coins' && t('mkt.breadth.ends', { high, low })].filter(Boolean).join(' · ')),
  );
  place.hidden = up + down + same === 0;
}

/** Risers against fallers */
export function bar(up: number, down: number): HTMLElement {
  const all = up + down;
  return h(
    'span',
    { class: 'mv-bar', role: 'img', 'aria-label': `${up} : ${down}`, tip: t('mkt.breadth.tip', { up, down }) },
    all > 0 && h('span', { class: 'mv-bar-up', style: { flexGrow: String(up) } }),
    all > 0 && h('span', { class: 'mv-bar-down', style: { flexGrow: String(down) } }),
  );
}

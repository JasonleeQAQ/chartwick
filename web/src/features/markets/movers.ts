import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { isAbort } from '../../net/api';
import { menuTarget } from '../../ui/contextmenu';
import { h, isPhone, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { commandItem, compactItems, openMenu } from '../../ui/menu';
import { countriesByName, countryName, moversCountry } from './countries';
import { createBreadth } from './breadth';
import { askLists, Poll } from './data';
import { groupName, numberText, sectorName } from './format';
import { market, mt } from './market';
import { isAbroad } from './tabs';
import { shortNumber } from './model';
import { bar, createCards, fillBreadth, listsOf, tone } from './movers-cards';
import type { View } from './page';
import { floor, floors, groupArg, groupBy, venue } from './state';
import type { Status } from './status';
import type { GroupRow, ListsReply } from './types';

export const floorText = (v: number): string => (v > 0 ? `≥ ${shortNumber(v)}` : t('mkt.floor.none'));

const venueText = (v: string): string => (v ? t(`mkt.venue.${v}`) : t('mkt.venue.all'));

const countryText = (c: string): string => (c ? countryName(c) : t('mkt.country.all'));

type GroupColumn = 'id' | 'count' | 'cap' | 'pct' | 'up' | 'turnover' | 'pe' | 'divYield' | 'best' | 'worst';

/** The ends of the table, how many rose and fell, and the sectors as a whole. */
export function createMovers(status: Status): View {
  let last: ListsReply | null = null;
  let asking: AbortController | null = null;
  let sort: { by: GroupColumn; up: boolean } = { by: 'cap', up: false };

  const cards = createCards();
  const groups = h('div', { class: 'mv-groups' });
  const none = h('div', { class: 'mk-none', hidden: true }, h('p', null, mt('mkt.none')));
  const wide = market.id === 'stocks' ? createBreadth() : null;
  const scroll = h('div', { class: 'mv-scroll', tabIndex: -1 }, cards.el, wide?.el, groups, none);
  const breadth = h('div', { class: 'mv-breadth' });
  const size = h('span', { class: 'mk-pill-text' });
  const pill: HTMLButtonElement = h(
    'button',
    {
      type: 'button',
      class: 'mk-pill',
      'aria-haspopup': 'true',
      data: { pill: 'floor' },
      on: { click: () => void openMenu(pill, compactItems(floors().map((v) => commandItem('markets.floor', { arg: { floor: v }, label: floorText(v), icon: undefined }))), { sheet: true, title: mt('mkt.floor') }) },
    },
    size,
    icon('chevron-down'),
  );

  const at = h('span', { class: 'mk-pill-text' });
  const venues: HTMLButtonElement = h(
    'button',
    {
      type: 'button',
      class: 'mk-pill',
      'aria-haspopup': 'true',
      data: { pill: 'venue' },
      on: { click: () => void openMenu(venues, compactItems(['', ...market.now.venues].map((v) => commandItem('markets.venue', { arg: { venue: v }, label: venueText(v), icon: undefined }))), { sheet: true, title: t('mkt.venue') }) },
    },
    at,
    icon('chevron-down'),
  );

  const from = h('span', { class: 'mk-pill-text' });
  const country: HTMLButtonElement = h(
    'button',
    {
      type: 'button',
      class: 'mk-pill',
      'aria-haspopup': 'true',
      tip: t('mkt.about.country'),
      data: { pill: 'country' },
      on: { click: () => void openMenu(country, compactItems(['', ...countriesByName()].map((c) => commandItem('markets.moversCountry', { arg: { country: c }, label: countryText(c), icon: undefined }))), { sheet: true, title: t('mkt.country') }) },
    },
    from,
    icon('chevron-down'),
  );

  const groupColumns = (): GroupColumn[] => ['id', 'count', 'cap', 'pct', 'up', 'turnover', ...(['pe', 'divYield'] as const).filter((c) => last?.groups.some((g) => g[c] !== undefined)), 'best', 'worst'];
  const groupCell = (c: GroupColumn, g: GroupRow): HTMLElement => {
    const cell = (cls: string, ...inner: Parameters<typeof h>[2][]): HTMLElement => h('div', { class: `mk-cell ${cls}`, role: 'gridcell', data: { col: c } }, ...inner);
    switch (c) {
      case 'id':
        return cell('mv-group', h('span', null, groupName(g)), g.sector && h('span', { class: 'mv-quiet' }, sectorName(g.sector)));
      case 'count':
        return cell('num', String(g.count));
      case 'up':
        return cell('num', bar(g.up, g.down));
      case 'best':
      case 'worst':
        return cell('num', g[c] ?? '');
      default:
        return cell(`num${tone(c, g[c])}`, numberText(c, g[c]));
    }
  };
  const drawGroups = (): void => {
    if (!last || last.groups.length === 0) return groups.replaceChildren();
    const cols = groupColumns();
    const value = (g: GroupRow): number | string => (sort.by === 'id' ? groupName(g) : sort.by === 'up' ? g.up / Math.max(1, g.up + g.down) : (g[sort.by] ?? -Infinity));
    const rows = [...last.groups].sort((a, b) => {
      const [x, y] = [value(a), value(b)];
      return (x < y ? -1 : x > y ? 1 : 0) * (sort.up ? 1 : -1);
    });
    const style = { gridTemplateColumns: cols.map((c) => (c === 'id' ? 'minmax(140px, 2fr)' : c === 'up' ? 'minmax(120px, 1.4fr)' : c === 'cap' || c === 'turnover' ? 'minmax(108px, 1fr)' : 'minmax(84px, 1fr)')).join(' ') };
    groups.replaceChildren(
      h(
        'div',
        { class: 'mv-groups-head' },
        h('h2', null, mt('mkt.groups')),
        (market.now.indices || isAbroad(market.id)) &&
          h(
            'div',
            { class: 'mk-markets', role: 'group', 'aria-label': t('mkt.groupBy') },
            (['sector', 'industry'] as const).map((by) =>
              h('button', { type: 'button', class: `mk-market${groupBy.get() === by ? ' active' : ''}`, 'aria-pressed': String(groupBy.get() === by), data: { by }, on: { click: () => commands.run('markets.groupBy', { by }) } }, t(`mkt.groupBy.${by}`)),
            ),
          ),
      ),
      h(
        'div',
        { class: 'mv-table', role: 'grid' },
        h(
          'div',
          { class: 'mv-tr mv-th', role: 'row', style },
          cols.map((c) =>
            h(
              'div',
              { class: `mk-cell${c === 'id' ? ' mv-group' : ' num'}`, role: 'columnheader', 'aria-sort': sort.by === c ? (sort.up ? 'ascending' : 'descending') : undefined, data: { col: c } },
              h(
                'button',
                {
                  type: 'button',
                  class: `mk-sort${sort.by === c ? ' on' : ''}`,
                  on: {
                    click: () => {
                      sort = { by: c, up: sort.by === c ? !sort.up : c === 'id' };
                      drawGroups();
                    },
                  },
                },
                c === 'id' && groupBy.get() === 'industry' ? t('mkt.col.industry') : mt(`mkt.group.col.${c}`),
                sort.by === c ? icon(sort.up ? 'arrow-up' : 'arrow-down') : null,
              ),
            ),
          ),
        ),
        rows.map((g) => {
          const open = (): void => void commands.run('markets.toScreener', groupArg(g));
          const el = h('div', { class: 'mv-tr', role: 'row', tabIndex: 0, data: { group: g.id }, style, on: { click: open, keydown: (ev) => ev.key === 'Enter' && open() } }, cols.map((c) => groupCell(c, g)));
          menuTarget(el, () => ({ target: 'markets.group', data: { group: g }, title: groupName(g) }));
          return el;
        }),
      ),
    );
  };

  const draw = (): void => {
    setText(size, `${mt('mkt.floor')}: ${floorText(floor.get())}`);
    setText(at, `${t('mkt.venue')}: ${venueText(venue.get())}`);
    setText(from, `${t('mkt.country')}: ${countryText(moversCountry.get())}`);
    if (!last) return;
    fillBreadth(breadth, last);
    const tops = last.tops.filter((x) => x.rows.length > 0);
    cards.draw(tops);
    none.hidden = tops.length > 0 || last.count === 0;
    drawGroups();
  };

  const load = (): void => {
    asking?.abort();
    const own = new AbortController();
    asking = own;
    const least = floor.get();
    askLists(`${listsOf(isPhone() ? 6 : 10)}&by=${groupBy.get()}`, own.signal).then(
      (r) => {
        if (own.signal.aborted) return;
        last = r;
        poll.answered(r.state);
        // During the regular hours those lists are not there, and nobody asked for them.
        status.answered({ ...r, rows: [], extended: r.extended?.session ? r.extended : undefined }, least > 0 || venue.get() || moversCountry.get() ? null : mt('mkt.all', { n: r.total.toLocaleString('en-US') }));
        draw();
      },
      (err: Error) => {
        if (own.signal.aborted || isAbort(err)) return;
        poll.answered('ok');
        status.failed(err);
      },
    );
  };
  const poll = new Poll(load);
  const off = [
    ...[floor, venue, moversCountry, groupBy].map((x) =>
      x.on(() => {
        draw();
        load();
      }),
    ),
  ];
  draw();
  load();
  return {
    el: h('div', { class: 'mk-view' }, h('div', { class: 'mk-bar', role: 'toolbar' }, pill, market.now.venues.length > 0 && venues, market.now.countries.length > 0 && country, breadth), scroll),
    refresh: () => {
      load();
      wide?.refresh();
    },
    destroy: () => {
      off.forEach((f) => f());
      cards.destroy();
      wide?.destroy();
      poll.destroy();
      asking?.abort();
    },
  };
}

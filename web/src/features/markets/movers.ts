import { charts } from '../../chart/host';
import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { debounce } from '../../core/scheduler';
import { workspace } from '../../layout/workspace';
import { isAbort } from '../../net/api';
import { menuTarget } from '../../ui/contextmenu';
import { h, isPhone, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { commandItem, compactItems, openMenu } from '../../ui/menu';
import { hasChart } from './coins';
import { askLists, Poll } from './data';
import { isSigned, numberText, rowCode, sectorName } from './format';
import { colName, market, mt } from './market';
import { shortNumber, type NumberId } from './model';
import type { View } from './page';
import { floor, FLOORS } from './state';
import type { Status } from './status';
import type { GroupRow, ListsReply, StockRow } from './types';

/** The number a list is ordered by, where it is not the change of the day */
const SHOWS: Record<string, NumberId> = { active: 'turnover', unusual: 'relVolume', gapUp: 'gap', gapDown: 'gap', volatile: 'range', nearHigh: 'fromHigh', nearLow: 'fromLow', weekUp: 'pct7d', weekDown: 'pct7d' };

export const floorText = (v: number): string => (v > 0 ? `≥ ${shortNumber(v)}` : t('mkt.floor.none'));

const tone = (id: NumberId, v: number | undefined): string => (isSigned(id) && v ? (v > 0 ? ' up' : ' down') : '');
const number = (id: NumberId, v: number | undefined): string => (id === 'relVolume' && v !== undefined ? `${v.toFixed(1)}×` : numberText(id, v));

type GroupColumn = 'id' | 'count' | 'cap' | 'pct' | 'up' | 'turnover' | 'pe' | 'best' | 'worst';

/** The ends of the table, how many rose and fell, and the sectors as a whole. */
export function createMovers(status: Status): View {
  let last: ListsReply | null = null;
  let asking: AbortController | null = null;
  let sort: { by: GroupColumn; up: boolean } = { by: 'cap', up: false };
  let active = charts.active()?.symbol ?? '';

  const follow = debounce((symbol: string) => commands.run('markets.show', { symbol }), 250);
  const cards = h('div', { class: 'mv-cards' });
  const groups = h('div', { class: 'mv-groups' });
  const none = h('div', { class: 'mk-none', hidden: true }, h('p', null, mt('mkt.none')));
  const scroll = h('div', { class: 'mv-scroll', tabIndex: -1 }, cards, groups, none);
  const breadth = h('div', { class: 'mv-breadth' });
  const size = h('span', { class: 'mk-pill-text' });
  const pill: HTMLButtonElement = h(
    'button',
    {
      type: 'button',
      class: 'mk-pill',
      'aria-haspopup': 'true',
      data: { pill: 'floor' },
      on: { click: () => void openMenu(pill, compactItems(FLOORS[market.id].map((v) => commandItem('markets.floor', { arg: { floor: v }, label: floorText(v), icon: undefined }))), { sheet: true, title: mt('mkt.floor') }) },
    },
    size,
    icon('chevron-down'),
  );

  const line = (r: StockRow, shows: NumberId | undefined): HTMLElement => {
    const el = h(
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
      h('span', { class: 'mk-code' }, rowCode(r)),
      h('span', { class: 'mk-name' }, r.name),
      h('span', { class: 'mv-num' }, numberText('price', r.price)),
      h('span', { class: `mv-num${tone('pct', r.pct)}` }, numberText('pct', r.pct)),
      shows && h('span', { class: `mv-num strong${tone(shows, r[shows])}` }, number(shows, r[shows])),
    );
    menuTarget(el, () => ({ target: 'markets.stock', ids: [r.symbol], data: { row: r, from: 'movers' }, title: `${rowCode(r)} · ${r.name}` }));
    return el;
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

  const groupColumns = (): GroupColumn[] => ['id', 'count', 'cap', 'pct', 'up', 'turnover', ...(last?.groups.some((g) => g.pe !== undefined) ? (['pe'] as const) : []), 'best', 'worst'];
  const groupCell = (c: GroupColumn, g: GroupRow): HTMLElement => {
    const cell = (cls: string, ...inner: Parameters<typeof h>[2][]): HTMLElement => h('div', { class: `mk-cell ${cls}`, role: 'gridcell', data: { col: c } }, ...inner);
    switch (c) {
      case 'id':
        return cell('mv-group', sectorName(g.id));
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
    const value = (g: GroupRow): number | string => (sort.by === 'id' ? sectorName(g.id) : sort.by === 'up' ? g.up / Math.max(1, g.up + g.down) : (g[sort.by] ?? -Infinity));
    const rows = [...last.groups].sort((a, b) => {
      const [x, y] = [value(a), value(b)];
      return (x < y ? -1 : x > y ? 1 : 0) * (sort.up ? 1 : -1);
    });
    const style = { gridTemplateColumns: cols.map((c) => (c === 'id' ? 'minmax(140px, 2fr)' : c === 'up' ? 'minmax(120px, 1.4fr)' : 'minmax(84px, 1fr)')).join(' ') };
    groups.replaceChildren(
      h('h2', null, mt('mkt.groups')),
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
                mt(`mkt.group.col.${c}`),
                sort.by === c ? icon(sort.up ? 'arrow-up' : 'arrow-down') : null,
              ),
            ),
          ),
        ),
        rows.map((g) => {
          const open = (): void => void commands.run('markets.toScreener', { sector: g.id, tab: 'movers' });
          const el = h('div', { class: 'mv-tr', role: 'row', tabIndex: 0, data: { group: g.id }, style, on: { click: open, keydown: (ev) => ev.key === 'Enter' && open() } }, cols.map((c) => groupCell(c, g)));
          menuTarget(el, () => ({ target: 'markets.group', data: { group: g }, title: sectorName(g.id) }));
          return el;
        }),
      ),
    );
  };

  const draw = (): void => {
    setText(size, `${mt('mkt.floor')}: ${floorText(floor.get())}`);
    if (!last) return;
    const { up, down, same, high, low } = last.breadth;
    breadth.replaceChildren(
      h('span', { class: 'up' }, t('mkt.breadth.up', { n: up })),
      bar(up, down),
      h('span', { class: 'down' }, t('mkt.breadth.down', { n: down })),
      h('span', { class: 'mv-quiet' }, [same > 0 && t('mkt.breadth.same', { n: same }), market.id !== 'coins' && t('mkt.breadth.ends', { high, low })].filter(Boolean).join(' · ')),
    );
    breadth.hidden = up + down + same === 0;
    // What had the focus has it again in the new list.
    const had = document.activeElement instanceof HTMLElement && cards.contains(document.activeElement) ? [document.activeElement.closest<HTMLElement>('[data-list]')?.dataset.list, document.activeElement.dataset.symbol] : null;
    const tops = last.tops.filter((x) => x.rows.length > 0);
    cards.replaceChildren(...tops.map(card));
    if (had?.[1]) cards.querySelector<HTMLElement>(`[data-list="${had[0]}"] [data-symbol="${CSS.escape(had[1])}"]`)?.focus({ preventScroll: true });
    none.hidden = tops.length > 0 || last.count === 0;
    drawGroups();
  };

  const load = (): void => {
    asking?.abort();
    const own = new AbortController();
    asking = own;
    const least = floor.get();
    askLists(`n=${isPhone() ? 6 : 10}${least > 0 ? `&f=cap:${least}:` : ''}`, own.signal).then(
      (r) => {
        if (own.signal.aborted) return;
        last = r;
        poll.answered(r.state);
        status.answered({ ...r, rows: [] }, least > 0 ? null : mt('mkt.all', { n: r.total.toLocaleString('en-US') }));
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
    floor.on(() => {
      draw();
      load();
    }),
    workspace.events.on('active', (c) => {
      active = c?.symbol ?? '';
      cards.querySelectorAll<HTMLElement>('.mv-row').forEach((el) => el.classList.toggle('current', el.dataset.symbol === active));
    }),
  ];
  draw();
  load();
  return {
    el: h('div', { class: 'mk-view' }, h('div', { class: 'mk-bar', role: 'toolbar' }, pill, breadth), scroll),
    refresh: load,
    destroy: () => {
      off.forEach((f) => f());
      follow.cancel();
      poll.destroy();
      asking?.abort();
    },
  };
}

/** Risers against fallers */
function bar(up: number, down: number): HTMLElement {
  const all = up + down;
  return h(
    'span',
    { class: 'mv-bar', role: 'img', 'aria-label': `${up} : ${down}`, tip: t('mkt.breadth.tip', { up, down }) },
    all > 0 && h('span', { class: 'mv-bar-up', style: { flexGrow: String(up) } }),
    all > 0 && h('span', { class: 'mv-bar-down', style: { flexGrow: String(down) } }),
  );
}

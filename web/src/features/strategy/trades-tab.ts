import { t } from '../../core/i18n';
import { debounce } from '../../core/scheduler';
import { h } from '../../ui/dom';
import { TRADE_COLUMNS } from './columns';
import { createGrid } from './grid';
import { segments, type TabContext, type TabView } from './parts';
import { tester } from './service';
import { pickTrades, TRADE_FILTERS, tradeAt, tradeCount, type Trade, type TradeFilter } from './trades';
import type { StrategyDetail } from './types';
import { view } from './view';

type Sort = { column: string; dir: 'asc' | 'desc' };

/** Outlive the list, which goes when another tab is opened or a replay begins and the report with it. */
let filter: TradeFilter = 'all';
let sort: Sort = { column: 'no', dir: 'desc' };

/** The list of trades: the newest first until the user sorts it otherwise. */
export function createTradesTab(): TabView & { sort(s: Sort): void } {
  let ctx: TabContext | null = null;
  let shown: StrategyDetail | null = null;
  let all: Trade[] = [];

  const grid = createGrid<Trade>({
    label: t('strategy.tab.trades'),
    rowHeight: 42,
    key: (x) => String(x.i),
    empty: t('strategy.trades.none'),
    onSort: (column) => setSort({ column, dir: sort.column === column && sort.dir === 'desc' ? 'asc' : 'desc' }),
    onRow: (x) => ctx && void tester.locate(ctx.s, x),
    rowMenu: { target: 'strategy.trade', title: (x) => t('strategy.trade.title', { n: x.no }) },
    headMenu: { target: 'strategy.header', title: t('strategy.tab.trades') },
  });
  const search = h('input', { type: 'search', class: 'field', placeholder: t('strategy.trades.search'), 'aria-label': t('strategy.trades.search') });
  const filters = h('span');
  const total = h('span', { class: 'muted', data: { count: 'trades' } });
  const el = h('div', { class: 'st-trades' }, h('div', { class: 'st-bar' }, filters, search, total), grid.el);

  const rows = (): void => {
    const column = TRADE_COLUMNS.find((c) => c.id === sort.column) ?? TRADE_COLUMNS[0];
    const list = pickTrades(all, filter, search.value, column.value, sort.dir);
    grid.setRows(list, sort);
    total.textContent = list.length === all.length ? t('strategy.trades.count', { n: all.length }) : t('strategy.trades.some', { n: list.length, of: all.length });
  };
  const columns = (): void => {
    const hidden = view.get().hiddenColumns;
    const cur = shown?.config.currency ?? '';
    const time = (sec: number): string => ctx?.s.c.formatTime(sec) ?? '';
    grid.setColumns(
      TRADE_COLUMNS.filter((c) => !hidden.includes(c.id)).map((c) => ({
        ...c,
        title: t(`strategy.col.${c.id}`),
        tip: ['pnl', 'cum', 'up', 'down', 'fee'].includes(c.id) ? t(`strategy.col.${c.id}.tip`, { currency: cur }) : undefined,
        cell: (x: Trade) => c.cell(x, time),
      })),
    );
  };
  const drawFilters = (): void => {
    const list = TRADE_FILTERS.filter((f) => f !== 'margin' || all.some((x) => x.margin));
    if (!list.includes(filter)) filter = 'all';
    filters.replaceChildren(
      segments({
        label: t('strategy.trades.filter'),
        items: list.map((id) => ({ id, title: t(`strategy.filter.${id}`) })),
        value: filter,
        onPick: (id) => {
          filter = id;
          drawFilters();
          rows();
        },
      }),
    );
  };
  const setSort = (s: Sort): void => {
    sort = s;
    rows();
  };
  const find = debounce(rows, 120);
  search.addEventListener('input', () => find());

  /** A trade picked elsewhere, on the chart or in the curve, is marked here too. */
  const reveal = (): void => {
    const f = tester.focus;
    if (!f || !ctx || f.key !== ctx.s.key || f.chart !== ctx.s.c.id) return grid.select(null);
    const x = all.find((o) => o.no === f.trade.no && o.entryT === f.trade.entryT);
    if (x && filter !== 'all') {
      filter = 'all';
      drawFilters();
      rows();
    }
    grid.select(x ? String(x.i) : null);
  };
  const off = [
    view.events.on('changed', (k) => {
      if (k === 'hiddenColumns') columns();
    }),
    tester.events.on('focus', reveal),
  ];

  return {
    el,
    sort: setSort,
    update(next) {
      const other = next.detail !== shown;
      ctx = next;
      if (!other || !next.detail) return;
      shown = next.detail;
      const { trades } = next.detail;
      all = Array.from({ length: tradeCount(trades) }, (_, i) => tradeAt(trades, i));
      columns();
      drawFilters();
      rows();
      if (tester.focus) reveal();
    },
    destroy() {
      find.cancel();
      for (const f of off) f();
      grid.destroy();
    },
  };
}

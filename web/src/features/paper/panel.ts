import { charts } from '../../chart/host';
import { commands } from '../../core/commands';
import { Disposer } from '../../core/events';
import { t } from '../../core/i18n';
import { debounce } from '../../core/scheduler';
import type { PanelInstance } from '../../panels/registry';
import { workspace } from '../../layout/workspace';
import { contextMenus } from '../../core/contextmenu';
import { menuTarget } from '../../ui/contextmenu';
import { h, type Child } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { createTable, type TableHandle } from '../../ui/table';
import { createTabs } from '../../ui/tabs';
import { accountName, money, orderText, positionText, signedMoney, tone } from './format';
import { setColumns } from './menus';
import { options } from './options';
import './panel.css';
import { paper } from './service';
import { equityCurve, statsTable } from './stats';
import { csvTime, saveText, toCsv } from './csv';
import { fillColumns, journalColumns, ledgerColumns, orderColumns, payoutColumns, positionColumns, tradeColumns, type PaperColumn, type TableId } from './tables';
import type { History, OrderStatus, PaperAccount, PaperOrder, Payout, Position } from './types';

type TabId = 'positions' | 'orders' | 'history' | 'account' | 'journal';
const TABS: readonly TabId[] = ['positions', 'orders', 'history', 'account', 'journal'];
const VIEWS = ['trades', 'fills', 'ledger', 'payouts'] as const;
type Filter = 'all' | OrderStatus;
const FILTERS: readonly Filter[] = ['all', 'working', 'filled', 'cancelled', 'rejected', 'expired'];

/** A table whose columns can be hidden, with what a CSV file needs. */
interface Sheet {
  id: TableId;
  el: HTMLElement;
  rows(list: readonly unknown[]): void;
  csv(): string;
}

/** What the column menu and the export act on. */
export interface PaperView {
  table: TableId;
  columns: Array<{ id: string; title: string; on: boolean }>;
  save(): void;
}
let current: (() => PaperView | null) | null = null;
export const paperView = (): PaperView | null => current?.() ?? null;

const defaults = (cols: ReadonlyArray<PaperColumn<never>>): string[] => cols.filter((c) => c.extra).map((c) => c.id);

export const columnsOf = (table: TableId): Array<{ id: string; title: string; on: boolean }> => {
  const cols = makeColumns(table);
  const off = hiddenOf(table, cols);
  return cols.filter((c) => c.title).map((c) => ({ id: c.id, title: c.title, on: !off.includes(c.id) }));
};
const hiddenOf = (table: TableId, cols: ReadonlyArray<PaperColumn<never>>): string[] => {
  const stored = options.hidden(table);
  return stored.length > 0 ? stored : defaults(cols);
};
export function toggleColumn(table: TableId, id: string): void {
  const now = hiddenOf(table, makeColumns(table));
  const next = now.includes(id) ? now.filter((x) => x !== id) : [...now, id];
  // An empty list would mean the defaults.
  options.setHidden(table, next.length > 0 ? next : ['-']);
}

const acc = (): PaperAccount => paper.shown() as PaperAccount;
/** Dividends that are earned and will be booked on their day of payment. */
const coming = (a: PaperAccount): Child =>
  a.due?.length ? h('div', { class: 'paper-coming' }, h('h3', null, t('paper.coming')), createTable<Payout>({ columns: payoutColumns(() => a, true), rows: a.due, key: rowKey }).el) : null;

const act = (command: string, tip: string, name: string, arg: unknown): HTMLElement =>
  h(
    'button',
    {
      type: 'button',
      class: 'icon-btn sm',
      tip: t(tip).replace('…', ''),
      data: { command },
      on: {
        click: (ev) => {
          ev.stopPropagation();
          commands.run(command, arg);
        },
      },
    },
    icon(name),
  );

const positionActions = (p: Position): Child => {
  const arg = { data: { account: acc().id, symbol: p.symbol } };
  return h('span', { class: 'paper-row-actions' }, act('paper.protect', 'paper.protect', 'protect', arg), act('paper.reverse', 'paper.reverse', 'reverse', arg), act('paper.close', 'paper.close', 'x', arg));
};
const orderActions = (o: PaperOrder): Child => {
  if (o.status !== 'working') return null;
  const arg = { data: { account: acc().id, symbol: o.symbol, order: o.id } };
  return h('span', { class: 'paper-row-actions' }, act('paper.modify', 'paper.order.modify', 'pencil', arg), act('paper.cancel', 'paper.cancel', 'x', arg));
};

function makeColumns(table: TableId): Array<PaperColumn<never>> {
  const list = {
    positions: () => positionColumns(acc, positionActions),
    orders: () => orderColumns(acc, orderActions),
    trades: () => tradeColumns(acc),
    fills: () => fillColumns(acc),
    ledger: () => ledgerColumns(acc),
    payouts: () => payoutColumns(acc),
    journal: () => journalColumns(acc),
  }[table]();
  return list as Array<PaperColumn<never>>;
}

/** The bottom panel: figures of the account over its positions, orders, history, statistics and journal. */
export function createPaperPanel(host: HTMLElement): PanelInstance {
  setColumns(columnsOf);
  const off = new Disposer();
  let tab: TabId = 'positions';
  let filter: Filter = 'working';
  let view: (typeof VIEWS)[number] = 'trades';
  let sheet: Sheet | null = null;
  let table: TableHandle<unknown> | null = null;
  let shownRows: readonly unknown[] = [];
  let epoch = 0;

  const name = h('button', { type: 'button', class: 'bar-btn paper-account', 'aria-haspopup': 'true', data: { open: 'account' }, on: { click: () => openAccountMenu() } });
  const figures = h('div', { class: 'paper-figures' });
  const goal = h('div', { class: 'paper-goal', hidden: true });
  const body = h('div', { class: 'paper-body' });
  const tools = h('div', { class: 'paper-tools' });
  const tabs = createTabs({
    items: TABS.map((id) => ({ id, title: `paper.tab.${id}` })),
    active: tab,
    className: 'paper-tabs',
    onSelect: (id) => {
      tab = id as TabId;
      show();
    },
  });
  const el = h('div', { class: 'paper-panel' }, h('div', { class: 'paper-head' }, h('span', { class: 'paper-tag' }, t('paper.title')), name, figures, h('span', { class: 'spacer' }), btn('paper.order', 'plus', 'paper.order.new'), h('button', { type: 'button', class: 'icon-btn sm', tip: t('panel.tall'), data: { command: 'panel.tall' }, on: { click: () => commands.run('panel.tall') } }, icon('maximize'))), goal, h('div', { class: 'paper-bar' }, tabs.el, tools), body);
  host.append(el);

  function btn(command: string, iconName: string, label: string, arg?: unknown): HTMLElement {
    return h('button', { type: 'button', class: 'btn sm', data: { command }, on: { click: () => commands.run(command, arg) } }, icon(iconName), t(label).replace('…', ''));
  }
  function openAccountMenu(): void {
    const r = name.getBoundingClientRect();
    contextMenus.open({ target: 'paper.account', data: { id: paper.shown()?.id }, title: t('paper.accounts'), x: r.left, y: r.bottom + 2, origin: 'mouse' });
  }

  const makeSheet = (id: TableId, empty: string): Sheet => {
    const all = makeColumns(id);
    const hidden = hiddenOf(id, all);
    const cols = all.filter((c) => !hidden.includes(c.id));
    let rows: readonly unknown[] = [];
    const time = ['time', 'exitTime', 'placed'].find((x) => cols.some((c) => c.id === x));
    const handle = createTable<unknown>({
      columns: cols as unknown as Array<PaperColumn<unknown>>,
      rows,
      key: rowKey,
      sort: time ? { column: time, dir: 'desc' } : undefined,
      empty: t(empty),
    });
    table = handle;
    const head = handle.el.querySelector('thead');
    if (head) off.add(menuTarget(head, () => ({ target: 'paper.header', data: { table: id }, title: t('paper.columns') })));
    return {
      id,
      el: handle.el,
      rows: (list) => {
        rows = list;
        // Newest first, also of what happened within one second.
        handle.setRows(time ? [...list].reverse() : list);
      },
      csv: () => {
        const c = cols.filter((x) => x.csv) as unknown as Array<PaperColumn<unknown>>;
        return toCsv(c.map((x) => t(x.title)), rows.map((r) => c.map((x) => x.csv?.(r) ?? null)));
      },
    };
  };

  // Rows answer a right click with the menus of what they stand for.
  off.add(
    menuTarget(body, (p) => {
      const tr = p.el.closest?.('tbody tr') as HTMLTableRowElement | null;
      const a = paper.shown();
      if (!a) return null;
      const around = { target: 'paper.table', data: { id: a.id, account: a.id }, title: accountName(a), chart: charts.active() ?? undefined } as const;
      const row = tr && sheet && shownRows.find((r) => rowKey(r) === tr.dataset.key);
      // The line that says that there are none is no row.
      if (!row || !sheet) return around;
      if (sheet.id === 'positions' && row) {
        const { symbol } = row as Position;
        return { target: 'positionLine', data: { account: a.id, symbol, kind: 'position' }, title: positionText(a, symbol), chart: charts.active() ?? undefined };
      }
      if (sheet.id === 'orders' && row) {
        const o = row as PaperOrder;
        return { target: o.status === 'working' ? 'orderLine' : 'paper.row', data: { account: a.id, symbol: o.symbol, order: o.id, time: o.doneAt ?? o.createdAt }, title: orderText(a, o), chart: charts.active() ?? undefined };
      }
      const x = row as { symbol?: string; exitTime?: number; t?: number } | undefined;
      return x?.symbol ? { target: 'paper.row', data: { account: a.id, symbol: x.symbol, time: x.exitTime ?? x.t }, title: x.symbol } : around;
    }),
    menuTarget(name, () => ((a) => a && ({ target: 'paper.account', data: { id: a.id }, title: accountName(a) } as const))(paper.shown())),
  );
  const setRows = (list: readonly unknown[]): void => {
    shownRows = list;
    sheet?.rows(list);
  };

  const orders = (a: PaperAccount, x: History | null): PaperOrder[] => {
    const done = x?.history ?? [];
    const list = filter === 'working' ? a.orders : filter === 'all' ? [...a.orders, ...done] : done.filter((o) => o.status === filter);
    return [...new Map(list.map((o) => [o.id, o])).values()];
  };

  const fill = async (): Promise<void> => {
    const a = paper.shown();
    if (!a) return;
    const mine = ++epoch;
    if (tab === 'positions') return setRows(Object.values(a.positions));
    if (tab === 'orders' && filter === 'working') return setRows(a.orders);
    const x = await paper.history(a).catch(() => null);
    if (mine !== epoch || !x) return;
    if (tab === 'orders') setRows(orders(a, x));
    else if (tab === 'history') setRows(x[view]);
    else if (tab === 'journal') setRows(x.journal);
    else body.replaceChildren(h('div', { class: 'paper-account-view' }, equityCurve(a, x.equity, paper.figures(a).equity, x.payouts), coming(a), statsTable(a, x, paper.figures(a).unrealized), h('p', { class: 'muted' }, t('paper.rules'))));
  };

  const show = (): void => {
    const a = paper.shown();
    table = null;
    sheet = null;
    shownRows = [];
    if (!a) {
      tools.replaceChildren();
      body.replaceChildren(h('div', { class: 'empty' }, t(paper.loaded ? 'paper.none.history' : 'common.loading')));
      return;
    }
    const id: TableId | null = tab === 'history' ? view : tab === 'account' ? null : tab;
    if (id) {
      sheet = makeSheet(id, tab === 'positions' ? 'paper.none.positions' : tab === 'orders' ? 'paper.none.orders' : 'paper.none.history');
      body.replaceChildren(sheet.el);
    } else body.replaceChildren(h('div', { class: 'empty' }, t('common.loading')));
    drawTools();
    void fill();
  };

  const pick = <T extends string>(list: readonly T[], value: T, label: (v: T) => string, on: (v: T) => void): HTMLElement => {
    const s = h('select', { class: 'field', 'aria-label': t(`paper.tab.${tab}`) }, list.map((v) => h('option', { value: v }, label(v))));
    s.value = value;
    s.addEventListener('change', () => {
      on(s.value as T);
      show();
    });
    return s;
  };
  const drawTools = (): void => {
    const a = acc();
    const items: Child[] = [];
    if (tab === 'positions' && Object.keys(a.positions).length > 1) items.push(btn('paper.closeAll', 'x', 'paper.closeAll'));
    if (tab === 'orders') {
      items.push(pick(FILTERS, filter, (f) => t(`paper.filter.${f}`), (f) => (filter = f)));
      if (a.orders.length > 0) items.push(btn('paper.cancelAll', 'x', 'paper.cancelAll'));
    }
    if (tab === 'history') items.push(pick(VIEWS, view, (v) => t(`paper.view.${v}`), (v) => (view = v)));
    if (sheet) {
      const cols = h('button', { type: 'button', class: 'icon-btn', tip: t('paper.columns'), data: { open: 'columns' }, on: { click: () => openColumns(cols) } }, icon('columns'));
      items.push(cols, h('button', { type: 'button', class: 'icon-btn', tip: t('paper.export'), data: { command: 'paper.export' }, on: { click: () => commands.run('paper.export') } }, icon('export')));
    }
    tools.replaceChildren(...items.filter((x): x is HTMLElement => x instanceof HTMLElement));
  };
  const openColumns = (from: HTMLElement): void => {
    const r = from.getBoundingClientRect();
    if (sheet) contextMenus.open({ target: 'paper.header', data: { table: sheet.id }, title: t('paper.columns'), x: r.left, y: r.bottom + 2, origin: 'mouse' });
  };

  const drawFigures = (): void => {
    const a = paper.shown();
    // A replay that begins has no account for a moment: not the numbers of the one before.
    name.hidden = figures.hidden = !a;
    if (!a) return void (goal.hidden = true);
    name.replaceChildren(h('span', null, accountName(a)), icon('chevron-down'));
    const f = paper.figures(a);
    // The currency apart: beside a side panel the first one speaks for all.
    const item = (key: string, value: string, cls = ''): HTMLElement => h('span', { class: 'paper-figure', data: { figure: key } }, h('span', { class: 'muted' }, t(`paper.${key}`)), h('b', { class: cls }, value.slice(0, -a.currency.length - 1), h('span', null, ` ${a.currency}`)));
    figures.replaceChildren(
      item('balance', money(a.balance, a.currency)),
      item('equity', money(f.equity, a.currency)),
      item('unrealized', signedMoney(f.unrealized, a.currency), tone(f.unrealized)),
      item('realized', signedMoney(a.realized, a.currency), tone(a.realized)),
      item('used', money(f.used, a.currency)),
      item('available', money(f.available, a.currency)),
    );
    const g = a.settings.goal;
    goal.hidden = !g;
    if (!g) return;
    const pct = ((f.equity - a.start) / a.start) * 100;
    const bar = (kind: 'profit' | 'loss', at: number, limit: number): HTMLElement => {
      const done = at >= limit;
      return h('span', { class: `paper-goal-item ${kind}${done ? ' done' : ''}`, data: { goal: kind } }, h('span', null, done ? t(kind === 'profit' ? 'paper.goal.reached' : 'paper.goal.broken') : t(`paper.goal.${kind}`)), h('progress', { max: limit, value: Math.max(0, Math.min(limit, at)) }), h('span', null, `${Math.max(0, at).toFixed(2)} / ${limit}%`));
    };
    goal.replaceChildren(bar('profit', pct, g.profit), bar('loss', Math.max(-pct, a.maxDDPct), g.loss));
  };

  const soon = debounce(() => void fill(), 80);
  let shownId = '';
  const changed = (): void => {
    const a = paper.shown();
    drawFigures();
    for (const id of ['positions', 'orders'] as const) {
      const n = a ? (id === 'positions' ? Object.keys(a.positions).length : a.orders.length) : 0;
      tabs.setTitle(id, `${t(`paper.tab.${id}`)}${n ? ` ${n}` : ''}`);
    }
    if ((a?.id ?? '') !== shownId) {
      shownId = a?.id ?? '';
      return show();
    }
    if (a) drawTools();
    if (tab === 'positions' || (tab === 'orders' && filter === 'working')) void fill();
    else soon();
  };
  const prices = (): void => {
    const a = paper.shown();
    if (!a) return;
    drawFigures();
    if (tab !== 'positions' || !table) return;
    for (const p of Object.values(a.positions)) table.updateRow(p);
  };

  const saveCsv = (): void => {
    const a = paper.shown();
    if (a && sheet) saveText(`${accountName(a)}-${sheet.id}-${csvTime(Date.now() / 1000).slice(0, 10)}.csv`, sheet.csv());
  };
  current = () => (sheet ? { table: sheet.id, columns: columnsOf(sheet.id), save: saveCsv } : null);
  off.add(
    paper.events.on('changed', changed),
    paper.events.on('prices', prices),
    workspace.events.on('active', changed),
    options.onUnit(prices),
    ...(['positions', 'orders', 'trades', 'fills', 'ledger', 'payouts', 'journal'] as const).map((id) => options.onHidden(id, show)),
    () => soon.cancel(),
    () => (current = null),
    () => el.remove(),
  );
  changed();
  show();
  return { destroy: () => off.dispose() };
}

function rowKey(r: unknown): string {
  const x = r as { ex?: number; id?: string | number; symbol?: string; t?: number; kind?: string; after?: number; args?: Record<string, unknown> };
  if (x.id !== undefined) return String(x.id);
  if (x.kind !== undefined) return `${x.t}:${x.kind}:${x.after ?? ''}:${x.args?.id ?? ''}`;
  return x.ex ? `${x.symbol}:${x.ex}` : (x.symbol ?? '');
}

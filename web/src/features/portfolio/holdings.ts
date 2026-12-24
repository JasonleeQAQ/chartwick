import { commands } from '../../core/commands';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { facts } from '../../panels/watchlist/facts';
import { menuTarget } from '../../ui/contextmenu';
import { h, isPhone } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { toast } from '../../ui/toast';
import { toTabs } from '../paper/csv';
import { createGrid, type GridColumn } from '../strategy/grid';
import { isOpen, positionColumns, type Column } from './columns';
import { COLS, getLook, GROUPS } from './desk';
import { nameOf } from './groups';
import type { Row } from './live';
import { sumOf, type Sum } from './sums';
import type { Scene, TabView } from './view';

/** A holding, or what those of a group, or all, come to */
export type Line = { x: Row } | { name: string; rows: Row[]; sum: Sum; closed?: boolean };
type Order = { column: string; dir: 'asc' | 'desc' };
const ALL = '';
const AGAIN_MS = 20_000;

const keyOf = (l: Line): string => ('x' in l ? `${l.x.h.symbol}${l.x.h.short ? ' short' : ''}` : `group:${l.name}`);

/** In the order of a column; what has no figure and what is not held any more come last. */
function ordered(rows: readonly Row[], col: Column, dir: Order['dir']): Row[] {
  const sign = dir === 'asc' ? 1 : -1;
  return rows.slice().sort((a, b) => {
    const [x, y] = [col.value(a), col.value(b)];
    if (x === null || y === null) return Number(x === null) - Number(y === null);
    return Number(isOpen(b)) - Number(isOpen(a)) || sign * (typeof x === 'string' ? x.localeCompare(String(y)) : x - Number(y));
  });
}

/** The rows as they stand below each other; with groups each has a line that says what it comes to, the largest first, or by name. */
export function linesOf(rows: readonly Row[], col: Column, dir: Order['dir'], groupOf: ((x: Row) => string) | null, folded: ReadonlySet<string>): Line[] {
  const list = ordered(rows, col, dir);
  if (!groupOf) return list.map((x) => ({ x }));
  const by = new Map<string, Row[]>();
  for (const x of list) by.set(groupOf(x), [...(by.get(groupOf(x)) ?? []), x]);
  const groups = Array.from(by, ([name, all]) => ({ name, rows: all, sum: sumOf(all), closed: folded.has(name) }));
  const size = (s: Sum): number => Math.abs(s.value ?? 0);
  groups.sort((a, b) => (col.id === 'symbol' ? (dir === 'asc' ? 1 : -1) * a.name.localeCompare(b.name) : size(b.sum) - size(a.sum)));
  return groups.flatMap((g): Line[] => [g, ...(g.closed ? [] : g.rows.map((x) => ({ x })))]);
}

export function createHoldings(): TabView {
  let scene: Scene | null = null;
  let cols: Column[] = [];
  let sig = '';
  let sort: Order = { column: 'value', dir: 'desc' };
  const folded = new Set<string>();
  let figures: typeof import('./figures') | null = null;
  let offFigures = (): void => undefined;
  let asked = '';
  let gone = false;

  const redraw = (): void => void (scene && draw(scene));
  const fold = (name: string): void => {
    if (!folded.delete(name)) folded.add(name);
    redraw();
  };
  const grouped = (): boolean => getLook().by !== 'holding';
  const titleOf = (l: Exclude<Line, { x: Row }>): string => (l.name === ALL ? t('pf.sum.all') : l.name);
  const sumText = (l: Exclude<Line, { x: Row }>): string => {
    const { sum: s } = l;
    return toTabs([titleOf(l), s.n, s.value, s.share, s.day, s.open, s.realised, s.income, s.total]);
  };
  const grid = createGrid<Line>({
    label: t('pf.tab.holdings'),
    rowHeight: 44,
    key: keyOf,
    empty: t('pf.holdings.none'),
    onSort: (column) => {
      sort = { column, dir: sort.column === column ? (sort.dir === 'asc' ? 'desc' : 'asc') : column === 'symbol' || column === 'currency' ? 'asc' : 'desc' };
      redraw();
    },
    onRow: (l) => ('x' in l ? void commands.run('symbol.info', { symbol: l.x.h.symbol }) : fold(l.name)),
    rowClass: (l) => ('x' in l ? '' : 'pf-group'),
    rowMenu: {
      target: (l) => ('x' in l ? 'portfolio.holding' : 'portfolio.holdings'),
      title: (l) => ('x' in l ? shortSymbol(l.x.h.symbol) : titleOf(l)),
      data: (l) => ('x' in l ? { portfolio: scene?.id, symbol: l.x.h.symbol, short: l.x.h.short, text: toTabs(line(l.x)) } : { portfolio: scene?.id, symbols: [...new Set(l.rows.filter(isOpen).map((x) => x.h.symbol))], text: sumText(l) }),
    },
    headMenu: { target: 'portfolio.holdings', title: t('pf.tab.holdings') },
  });
  grid.el.classList.add('pf-grid');

  const pick = <T extends string>(id: 'cols' | 'by', all: readonly T[]): { el: HTMLElement; set(v: T): void } => {
    const el = h('select', { class: 'field', data: { pick: id }, on: { change: () => commands.run(`portfolio.${id}`, el.value) } }, all.map((v) => h('option', { value: v }, t(`pf.${id}.${v}`))));
    return { el: h('label', { class: 'pf-pick-field' }, h('span', null, t(`pf.${id}`)), el), set: (v) => void (el.value !== v && (el.value = v)) };
  };
  const [colsPick, byPick] = [pick('cols', COLS), pick('by', GROUPS)];
  const closed = h('input', { type: 'checkbox', class: 'check', on: { change: () => commands.run('portfolio.closed') } });
  const closedText = h('span');
  const foot = h('label', { class: 'pf-check pf-foot', hidden: true }, closed, closedText);
  const bar = h('div', { class: 'mk-bar pf-bar' }, colsPick.el, byPick.el);
  menuTarget(bar, () => ({ target: 'portfolio.holdings', title: t('pf.tab.holdings'), data: { portfolio: scene?.id } }));

  const POSITION = ['symbol', 'name', 'side', 'quantity', 'currency', 'average', 'last', 'value', 'share', 'day', 'open', 'realised', 'income', 'total', 'yearly'];
  const line = (x: Row): Array<string | number | null> => [x.h.symbol, x.h.name, t(x.h.short ? 'pf.side.short' : 'pf.side.long'), Number(x.h.qty), x.h.currency, x.h.average, x.price, x.value, x.share, x.day, x.open, x.realised, x.income, x.total, x.h.yearly];
  const seen = (): Row[] => (scene?.rows ?? []).filter((x) => isOpen(x) || getLook().closed);
  const column = (): Column => cols.find((c) => c.id === sort.column) ?? (cols.find((c) => c.id === 'value') as Column);
  const lines = (shut: ReadonlySet<string> = folded): Line[] => {
    const { by } = getLook();
    return linesOf(seen(), column(), sort.dir, by === 'holding' ? null : nameOf(by), shut);
  };

  const groupCell = (l: Exclude<Line, { x: Row }>): HTMLElement => {
    const lost = l.sum.without > 0 ? t('pf.head.without', { n: l.sum.without }) : undefined;
    const name = h('span', { class: 'pf-name-text', tip: lost }, h('b', null, titleOf(l)), h('small', { class: 'muted' }, t('pf.sum.n', { n: l.sum.n }) + (lost ? ' *' : '')));
    return h('span', { class: 'pf-name' }, l.name === ALL ? null : icon(l.closed ? 'chevron-right' : 'chevron-down'), name);
  };
  const gridColumns = (): Array<GridColumn<Line>> =>
    cols.map((c) => ({ id: c.id, title: c.title, tip: c.tip, width: c.width, align: c.align, sortable: true, cell: (l) => ('x' in l ? c.cell(l.x) : c.id === 'symbol' ? groupCell(l) : c.sum?.(l.sum, l.rows)) }));

  /** The figures of companies are fetched when they are wanted for the first time. */
  const load = (): void => {
    import('./figures').then(
      (m) => {
        if (gone) return;
        figures = m;
        let timer = 0;
        const off = m.onFigures(() => (timer ||= window.setTimeout(() => ((timer = 0), redraw()), 200)));
        // What the server is still reading is asked for again, also where no price moves.
        const again = window.setInterval(redraw, AGAIN_MS);
        offFigures = () => {
          window.clearInterval(again);
          off();
          window.clearTimeout(timer);
          m.wantFigures(null, []);
        };
        redraw();
      },
      (err: unknown) => toast({ title: t('pf.failed'), body: (err as Error).message, kind: 'error' }),
    );
  };
  const draw = (s: Scene): void => {
    scene = s;
    const look = getLook();
    colsPick.set(look.cols);
    byPick.set(look.by);
    if (look.cols !== 'position' && !figures) load();
    const set = figures && look.cols !== 'position' ? look.cols : null;
    const now = `${isPhone()} ${s.data.currency} ${set}`;
    if (now !== sig) {
      sig = now;
      cols = figures && set ? figures.figureColumns(set, s.data.currency) : positionColumns(s.data.currency);
      grid.setColumns(gridColumns());
    }
    const list = lines();
    if (figures) {
      const symbols = [...new Set(lines(new Set()).flatMap((l) => ('x' in l ? [l.x.h.symbol] : [])))];
      const want = set ? `${set} ${Math.floor(Date.now() / AGAIN_MS)} ${symbols.map((x) => `${x}${facts.get(x) ? '' : '?'}`).sort().join()}` : '';
      if (want !== asked) figures.wantFigures(set, symbols);
      asked = want;
    }
    grid.setRows(list, { column: column().id, dir: sort.dir });
    const rows = seen();
    grid.setFoot(rows.length > 1 ? { name: ALL, rows, sum: sumOf(rows) } : null);
    grid.el.classList.toggle('old', s.report === null);
    const n = s.rows.filter((x) => !isOpen(x)).length;
    foot.hidden = n === 0;
    closed.checked = look.closed;
    closedText.textContent = t('pf.closed.n', { n });
  };
  const off = facts.events.on('changed', redraw);
  return {
    el: h('div', { class: 'pf-pane' }, bar, grid.el, foot),
    draw,
    shown: {
      title: t('pf.tab.holdings'),
      // The holdings alone: with the sums among them a sheet would count everything twice.
      table: () => {
        const own = sig.endsWith(' null');
        const more = cols.filter((c) => c.id !== 'symbol' && c.id !== 'value');
        const { by } = getLook();
        const rows = lines(new Set()).flatMap((l) => ('x' in l ? [l.x] : []));
        const group = (v: string): string[] => (grouped() ? [v] : []);
        return {
          head: [...(own ? POSITION : ['symbol', 'name', 'value', 'share']).map((c) => t(`pf.col.${c}`)), ...(own ? [] : more.map((c) => c.title)), ...group(t(`pf.group.${by}`))],
          rows: rows.map((x) => [...(own ? line(x) : [x.h.symbol, x.h.name, x.value, x.share, ...more.map((c) => c.value(x))]), ...group(nameOf(by)(x))]),
        };
      },
    },
    destroy: () => {
      gone = true;
      off();
      offFigures();
      grid.destroy();
    },
  };
}

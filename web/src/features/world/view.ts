import { charts } from '../../chart/host';
import { commands } from '../../core/commands';
import { Disposer } from '../../core/events';
import { t } from '../../core/i18n';
import { debounce, perFrame } from '../../core/scheduler';
import { workspace } from '../../layout/workspace';
import { quotes } from '../../net/market';
import { facts } from '../../panels/watchlist/facts';
import { menuTarget } from '../../ui/contextmenu';
import { h, isPhone, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { askLine, drawLine } from '../markets/line';
import type { View } from '../markets/page';
import type { Status } from '../markets/status';
import { feed } from '../watchtable/feed';
import { refusedText } from '../watchtable/text';
import { registerWorldMenus } from './menus';
import { COLS, isSilent, ordered, type ColId, type SortId } from './model';
import { GROUP_IDS, regionsOf, symbolsOf } from './places';
import { view } from './state';
import { pageSwitch } from './switch';
import { cellText, codeOf, lateText, nameOf, rowText, toneOf, valuesNow } from './text';
import './world.css';

const LINE = { w: 96, h: 26 };

interface Row {
  el: HTMLElement;
  code: HTMLElement;
  cells: Map<ColId, HTMLElement>;
  line: HTMLElement;
  /** The line is there, or on its way */
  drawn: boolean;
}

/** The rows as they are shown, for the clipboard and for a file */
export interface Table {
  head: string[];
  rows: Array<Array<string | number | null>>;
}

/** Indices, futures or currencies by region: the price of now and how it stands against earlier ones. */
export function createWorld(status: Status): View {
  const off = new Disposer();
  const rows = new Map<string, Row>();
  let current = charts.active()?.symbol ?? '';
  let shown: string[] = [];
  let stop: (() => void) | null = null;

  const chips = new Map(
    GROUP_IDS.map((id) => [id, h('button', { type: 'button', class: 'mk-market', role: 'tab', data: { group: id }, on: { click: () => commands.run('world.group', { group: id }) } }, t(`world.group.${id}`))] as const),
  );
  const save = h('button', { type: 'button', class: 'icon-btn sm', tip: t('mkt.export'), data: { act: 'export' }, on: { click: () => commands.run('world.export') } }, icon('download'));
  const table = h('div', { class: 'wd-table', role: 'grid', 'aria-label': t('mkt.world') });
  const none = h('p', { class: 'wd-note', hidden: true });
  const silent = h('p', { class: 'wd-note', hidden: true });
  const scroll = h('div', { class: 'wd-scroll', tabIndex: -1 }, table, none, silent);
  const el = h('div', { class: 'mk-view wd' }, h('div', { class: 'mk-bar' }, pageSwitch('world'), h('div', { class: 'mk-markets wd-groups', role: 'tablist', 'aria-label': t('world.group') }, [...chips.values()]), h('span', { class: 'spacer' }), save), scroll);

  const follow = debounce((symbol: string) => commands.run('markets.show', { symbol }), 250);
  const open = (symbol: string): void => {
    follow.cancel();
    commands.run('markets.chart', { symbol });
  };

  const makeRow = (symbol: string): Row => {
    const cells = new Map(COLS.map((c) => [c, h('div', { class: 'wd-cell num', role: 'gridcell', data: { col: c } })] as const));
    const line = h('div', { class: 'wd-cell wd-line', role: 'gridcell', data: { col: 'line' } });
    const code = h('span', { class: 'wd-code' });
    const row = h(
      'div',
      {
        class: 'wd-tr',
        role: 'row',
        tabIndex: 0,
        data: { symbol },
        on: {
          // A phone has no room for both: there a tap opens the chart.
          click: () => (isPhone() ? open(symbol) : follow(symbol)),
          dblclick: () => open(symbol),
          keydown: (ev) => {
            if (ev.key === 'Enter') return open(symbol);
            const to = ev.key === 'ArrowDown' ? 1 : ev.key === 'ArrowUp' ? -1 : 0;
            if (to === 0 || ev.ctrlKey || ev.altKey || ev.metaKey) return;
            ev.preventDefault();
            rows.get(shown[shown.indexOf(symbol) + to])?.el.focus();
          },
        },
      },
      h('div', { class: 'wd-cell wd-first', role: 'gridcell' }, h('span', { class: 'wd-name' }, nameOf(symbol)), code),
      [...cells.values()],
      line,
    );
    menuTarget(row, () => ({ target: 'world.row', ids: [symbol], data: { symbol, text: rowText(symbol), price: valuesNow(symbol).last }, title: nameOf(symbol) }));
    return { el: row, code, cells, line, drawn: false };
  };
  /** Only after the figures: the server has the bars of the line then, and no source is asked twice. */
  const drawLineOf = async (symbol: string, row: Row): Promise<void> => {
    if (row.drawn || !feed.get('stats', symbol)) return;
    row.drawn = true;
    const closes = await askLine(symbol);
    if (closes) row.line.replaceChildren(drawLine(closes, LINE.w, LINE.h));
    else row.drawn = false;
  };

  const paint = (symbol: string): void => {
    const row = rows.get(symbol);
    if (!row) return;
    const now = valuesNow(symbol);
    const waiting = now.last === undefined;
    setText(row.code, [codeOf(symbol), lateText(symbol)].filter(Boolean).join(' · '));
    row.el.classList.toggle('current', symbol === current);
    for (const [c, cell] of row.cells) {
      setText(cell, waiting ? '' : cellText(symbol, c, now[c]));
      cell.className = `wd-cell num ${toneOf(c, now[c])}`;
    }
  };

  const headCell = (id: SortId): HTMLElement => {
    const { sort } = view.get();
    const on = sort?.by === id;
    const cell = h(
      'div',
      { class: `wd-cell${id === 'name' ? ' wd-first' : ' num'}`, role: 'columnheader', 'aria-sort': on ? (sort.up ? 'ascending' : 'descending') : undefined, data: { col: id } },
      h('button', { type: 'button', class: `mk-sort${on ? ' on' : ''}`, on: { click: () => commands.run('world.sort', { col: id }) } }, t(`world.col.${id}`), on ? icon(sort.up ? 'arrow-up' : 'arrow-down') : null),
    );
    menuTarget(cell, () => ({ target: 'world.header', data: { col: id }, title: t(`world.col.${id}`) }));
    return cell;
  };

  const draw = perFrame(() => {
    const { group, sort } = view.get();
    for (const [id, b] of chips) {
      b.classList.toggle('active', id === group);
      b.setAttribute('aria-selected', String(id === group));
    }
    const all = symbolsOf(group);
    feed.want(all.map((symbol) => ({ kind: 'stats', symbol, arg: '' })));
    const quiet = all.filter((s) => isSilent(quotes.get(s), feed.get('stats', s)));
    const regions = regionsOf(group).map((r) => ({ id: r.id, symbols: ordered(r.symbols.filter((s) => !quiet.includes(s)), sort, (s, by) => (by === 'name' ? nameOf(s) : valuesNow(s)[by])) }));
    shown = regions.flatMap((r) => r.symbols);
    const had = document.activeElement instanceof HTMLElement && table.contains(document.activeElement) ? document.activeElement : null;
    const at = had?.closest<HTMLElement>('[role="columnheader"]')?.dataset.col;
    table.replaceChildren(
      h('div', { class: 'wd-tr wd-th', role: 'row' }, (['name', ...COLS] as const).map(headCell), h('div', { class: 'wd-cell wd-line', role: 'columnheader' }, t('world.col.line'))),
      ...regions
        .filter((r) => r.symbols.length > 0)
        .flatMap((r) => [
          h('div', { class: 'wd-region', role: 'row', data: { region: r.id } }, h('span', { role: 'gridcell' }, t(`world.${r.id}`))),
          ...r.symbols.map((s) => {
            const row = rows.get(s) ?? makeRow(s);
            rows.set(s, row);
            paint(s);
            void drawLineOf(s, row);
            return row.el;
          }),
        ]),
    );
    // Rows are the same elements in another place, which takes the focus from them.
    if (at) table.querySelector<HTMLElement>(`[data-col="${at}"] button`)?.focus({ preventScroll: true });
    else if (had?.isConnected) had.focus({ preventScroll: true });
    table.hidden = shown.length === 0;
    none.hidden = shown.length > 0;
    setText(none, t('world.none'));
    silent.hidden = quiet.length === 0 || shown.length === 0;
    setText(silent, t('world.silent', { names: quiet.map(nameOf).join(', ') }));
    const left = all.filter((s) => feed.get('stats', s) === undefined).length;
    status.plain([t('world.count', { n: shown.length }), left > 0 ? t('world.reading', { n: left }) : refusedText()].filter(Boolean).join(' · '));
  });

  const listen = (): void => {
    stop?.();
    stop = quotes.subscribe(symbolsOf(view.get().group), (items) => {
      for (const q of items) {
        if (rows.has(q.symbol) && shown.includes(q.symbol)) paint(q.symbol);
        else draw();
      }
    });
  };
  const values = (): Table => ({
    head: [t('watch.col.symbol'), t('world.col.name'), ...COLS.map((c) => t(`world.col.${c}`))],
    rows: shown.map((s) => {
      const v = valuesNow(s);
      return [s, nameOf(s), ...COLS.map((c) => (v[c] === undefined ? null : Number(v[c].toPrecision(10))))];
    }),
  });

  // Several answers come close together: they are drawn at once.
  const later = debounce(() => draw(), 150);
  // A silent source is asked again, and a column in order is put right.
  const clock = window.setInterval(() => !document.hidden && draw(), 60_000);
  menuTarget(scroll, () => ({ target: 'world.header', title: t(`world.group.${view.get().group}`) }));
  off.add(
    registerWorldMenus(values),
    feed.events.on('changed', () => later()),
    facts.events.on('changed', () => later()),
    view.on(() => {
      if (!symbolsOf(view.get().group).some((s) => rows.has(s))) scroll.scrollTop = 0;
      listen();
      draw();
    }),
    workspace.events.on('active', (c) => {
      current = c?.symbol ?? '';
      for (const [s, r] of rows) r.el.classList.toggle('current', s === current);
    }),
    () => stop?.(),
    () => window.clearInterval(clock),
    () => later.cancel(),
    () => follow.cancel(),
    () => draw.cancel(),
    () => feed.want([]),
  );
  listen();
  draw();
  return {
    el,
    place: () => view.get().group,
    refresh: () => {
      feed.forget();
      draw();
    },
    destroy: () => off.dispose(),
  };
}

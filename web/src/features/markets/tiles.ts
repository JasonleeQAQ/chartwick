import { commands, type Command } from '../../core/commands';
import type { ContextEntry, MenuProvider } from '../../core/contextmenu';
import { t } from '../../core/i18n';
import { debounce } from '../../core/scheduler';
import { menuTarget } from '../../ui/contextmenu';
import { h, isPhone } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { commandItem, compactItems, openMenu } from '../../ui/menu';
import './charts-messages';
import { hasChart } from './coins';
import { display, displayEntries, headName, rowNotes } from './display';
import { cellText, isSigned, numberText, rowCode } from './format';
import type { Shown } from './grid';
import { rowLogo } from './logo';
import { colName, market } from './market';
import { isNumber, type ColumnId, type SortId } from './model';
import { isParam, paramName } from './params';
import { changeOf, drawBars, SmallCharts, type Bars } from './small-charts';
import { CHART_SHAPES, CHART_SPANS, CHART_WITH, look, MOST_TILES, screen, type ChartWith, type Look } from './state';
import type { StockRow } from './types';

/** Least width and the height of a tile, its margin included */
export const tileSize = (room: { wide: number; high: number }): { least: number; high: number; across?: number } => {
  const auto = isPhone() ? { least: 170, high: 158 } : { least: 236, high: 176 };
  const { across, down } = look.get();
  // Two are as many as a phone can show.
  return { ...auto, ...(across > 0 ? { across: Math.min(across, isPhone() ? 2 : MOST_TILES) } : {}), ...(down > 0 ? { high: Math.max(auto.high, Math.floor((room.high - HEAD) / down)) } : {}) };
};
/** The line above the tiles */
const HEAD = 32;

const sorts = (): SortId[] => {
  const { cols, sort } = screen.get();
  return [...new Set<SortId>(['symbol', ...cols, sort])];
};
const sortArg = (id: SortId): object => ({ column: id, up: !isNumber(id) });

function openSorts(anchor: HTMLElement): void {
  const { sort } = screen.get();
  openMenu(anchor, compactItems(sorts().map((id) => commandItem('markets.sort', { arg: sortArg(id), label: colName(id), icon: undefined, checked: id === sort }))), { sheet: true, title: t('mkt.charts.order') });
}

const choice = (command: string, arg: object, on: boolean, text: string, tip: string): HTMLElement =>
  h('button', { type: 'button', class: `mk-pick${on ? ' on' : ''}`, 'aria-pressed': String(on), tip, on: { click: () => commands.run(command, arg) } }, text);

const withName = (id: ChartWith): string => (isParam(id) ? paramName(id) : t('mkt.charts.with.volume'));
const COUNTS = [0, ...Array.from({ length: MOST_TILES }, (_, i) => i + 1)];
const countName = (n: number): string => (n === 0 ? t('mkt.charts.auto') : String(n));

const openWith = (anchor: HTMLElement): void =>
  void openMenu(anchor, compactItems(CHART_WITH.map((id) => commandItem('markets.chartsWith', { arg: { id }, label: withName(id), icon: undefined, keepOpen: true, now: () => look.get().with.includes(id) }))), { sheet: true, title: t('mkt.charts.with'), align: 'end' });
const openTiles = (anchor: HTMLElement): void =>
  void openMenu(
    anchor,
    compactItems((['across', 'down'] as const).flatMap((way) => [{ header: `mkt.charts.${way}` }, ...COUNTS.map((n) => commandItem('markets.chartsTiles', { arg: { [way]: n }, label: countName(n), icon: undefined, keepOpen: true, now: () => look.get()[way] === n }))])),
    { sheet: true, title: t('mkt.charts.tiles'), align: 'end' },
  );
const opens = (part: string, text: string, open: (el: HTMLElement) => void): HTMLElement => {
  const el: HTMLButtonElement = h('button', { type: 'button', class: 'mk-pick', 'aria-haspopup': 'true', data: { part }, on: { click: () => open(el) } }, text, icon('chevron-down'));
  return el;
};

/** Above the tiles, in the place of the names of the columns: the order, the span, the shape */
export function tilesHead(): HTMLElement {
  const { sort, up } = screen.get();
  const now = look.get();
  const by: HTMLButtonElement = h('button', { type: 'button', class: 'mk-sort on', 'aria-haspopup': 'true', data: { part: 'sort' }, on: { click: () => openSorts(by) } }, t('mkt.charts.sort', { name: headName(sort) }), icon('chevron-down'));
  const order = h('button', { type: 'button', class: 'mk-sort on', tip: t(`mkt.charts.order.${up ? 'up' : 'down'}`), 'aria-label': t(`mkt.charts.order.${up ? 'up' : 'down'}`), data: { part: 'order' }, on: { click: () => commands.run('markets.sort', { column: sort, up: !up }) } }, icon(up ? 'arrow-up' : 'arrow-down'));
  const el = h(
    'div',
    { class: 'mk-head mk-tilebar', role: 'toolbar' },
    by,
    order,
    h('span', { class: 'spacer' }),
    h('div', { class: 'mk-picks', role: 'group', 'aria-label': t('mkt.charts.span') }, CHART_SPANS.map((span) => choice('markets.chartsSpan', { span }, now.span === span, span, t(`mkt.charts.span.${span}`)))),
    h('div', { class: 'mk-picks', role: 'group' }, CHART_SHAPES.map((shape) => choice('markets.chartsShape', { shape }, now.shape === shape, t(`mkt.charts.shape.${shape}`), t(`mkt.charts.shape.${shape}`)))),
    opens('with', t('mkt.charts.with'), openWith),
    opens('tiles', t('mkt.charts.tiles'), openTiles),
  );
  menuTarget(el, () => ({ target: 'markets.charts', title: t('mkt.charts.sort', { name: headName(sort) }) }));
  return el;
}

/** What it is sorted by is told too, if it is not there anyway. */
const extra = (r: StockRow): string => {
  const { sort } = screen.get();
  return sort === 'symbol' || sort === 'name' || sort === 'price' || sort === 'pct' ? '' : `${headName(sort)} ${cellText(sort as ColumnId, r)}`;
};

/** A row of the table as a tile; its chart comes later. */
export function tile(r: StockRow): HTMLElement {
  const tone = isSigned('pct', r.pct) && r.pct ? (r.pct > 0 ? ' up' : ' down') : '';
  const more = extra(r);
  const what = display.get();
  return h(
    'div',
    { class: 'mk-row mk-tile', role: 'row', data: { symbol: r.symbol } },
    h(
      'div',
      { class: 'mk-card', role: 'gridcell' },
      h('div', { class: 'mk-card-top' }, what.logo && rowLogo(r), h('span', { class: 'mk-code' }, rowCode(r)), h('span', { class: 'spacer' }), h('span', { class: 'mk-card-price' }, cellText('price', r)), h('span', { class: `mk-card-pct${tone}` }, numberText('pct', r.pct))),
      h('div', { class: 'mk-card-name' }, h('span', { class: 'mk-name' }, [what.name && r.name, rowNotes(r)].filter(Boolean).join(' · ')), more ? h('span', { class: 'mk-card-more' }, more) : null),
      h('div', { class: 'mk-card-chart' }),
    ),
  );
}

/** Puts the charts into the tiles that are in the page. */
export class TileCharts {
  private live: ReadonlyMap<string, Shown> = new Map();
  /** What each place for a chart has */
  private readonly has = new WeakMap<Element, Bars | null>();
  private readonly charts = new SmallCharts(look.get, (symbol) => this.put(symbol));

  /** Those that are asked for one by one take a while. Only once the page rests: on the way through a thousand it would cost time. */
  private readonly waiting = debounce(() => {
    for (const { el } of this.live.values()) {
      const at = el.querySelector('.mk-card-chart');
      if (at && !at.firstChild) at.append(h('span', { class: 'mk-card-wait' }, '…'));
    }
  }, 800);

  drawn(live: ReadonlyMap<string, Shown>): void {
    this.live = live;
    for (const symbol of live.keys()) this.put(symbol);
    this.charts.show([...live.keys()].filter(hasChart));
    this.waiting();
  }

  /** Another span, shape or market */
  reset(): void {
    this.live = new Map();
    this.waiting.cancel();
    this.charts.reset();
  }

  private put(symbol: string): void {
    const at = this.live.get(symbol)?.el.querySelector('.mk-card-chart');
    const bars = hasChart(symbol) ? this.charts.get(symbol) : null;
    if (!at || bars === undefined || this.has.get(at) === bars) return;
    this.has.set(at, bars);
    if (!bars) return at.replaceChildren(h('span', { class: 'mk-card-none' }, t('mkt.charts.none')));
    const now = look.get();
    const v = changeOf(bars);
    const keys = CHART_WITH.flatMap((id) => (isParam(id) && (bars.lines?.[id]?.length ?? 0) > 1 ? [h('span', { class: 'mk-key', data: { line: id } }, paramName(id))] : []));
    at.replaceChildren(drawBars(bars, now.shape), h('span', { class: 'mk-card-keys' }, keys), h('span', { class: `mk-card-change ${v >= 0 ? 'up' : 'down'}` }, `${now.span} ${v > 0 ? '+' : ''}${v.toFixed(1)}%`));
  }
}

const spans = (): ContextEntry => ({ label: 'mkt.charts.span', icon: 'clock', submenu: CHART_SPANS.map((span) => ({ command: 'markets.chartsSpan', arg: { span }, label: t(`mkt.charts.span.${span}`) })) });
const SHAPE_ICONS: Record<Look['shape'], string> = { line: 'graphs', area: 'area', bars: 'bars', candles: 'candles' };
const shapes = (): ContextEntry[] => CHART_SHAPES.map((shape) => ({ command: 'markets.chartsShape', arg: { shape }, label: t(`mkt.charts.shape.${shape}`), icon: SHAPE_ICONS[shape] }));
const extras = (): ContextEntry[] => [
  { label: 'mkt.charts.with', icon: 'indicators', submenu: CHART_WITH.map((id) => ({ command: 'markets.chartsWith', arg: { id }, label: withName(id), icon: '', keepOpen: true })) },
  ...(['across', 'down'] as const).map((way) => ({ label: `mkt.charts.${way}`, icon: 'tiles', submenu: COUNTS.map((n) => ({ command: 'markets.chartsTiles', arg: { [way]: n }, label: countName(n), icon: '' })) })),
];

/** For the menu of a row and of a column: small charts, and what they show when they are there */
export const chartEntries = (): ContextEntry[] =>
  !commands.enabled('markets.charts') ? [] : look.get().on ? [spans(), ...shapes(), ...extras(), { command: 'markets.charts', label: 'mkt.charts.table', icon: 'table', checked: false }] : market.id === 'pools' ? [] : [{ command: 'markets.charts' }];

export const tilesMenu: MenuProvider = () => {
  const { sort } = screen.get();
  return [
    {
      id: 'sort',
      order: 10,
      items: [
        { label: 'mkt.charts.order', icon: 'sort', submenu: sorts().map((id) => ({ command: 'markets.sort', arg: sortArg(id), label: colName(id), icon: '', checked: id === sort })) },
        { command: 'markets.sort', arg: { column: sort, up: true }, label: 'mkt.sort.up', icon: 'arrow-up' },
        { command: 'markets.sort', arg: { column: sort, up: false }, label: 'mkt.sort.down', icon: 'arrow-down' },
      ],
    },
    { id: 'look', order: 60, items: [...chartEntries(), ...displayEntries(), { command: 'markets.bar', toggle: true }] },
    { id: 'file', order: 80, items: [{ command: 'markets.export' }] },
  ];
};

export const chartCommands = (onScreener: () => boolean): Command[] => {
  const hidden = { category: 'view', hidden: true } as const;
  const part = (raw: unknown): Partial<Look> => (raw ?? {}) as Partial<Look>;
  return [
    { ...hidden, id: 'markets.charts', title: 'mkt.charts', icon: 'tiles', keys: ['Shift+G'], keysFirst: true, checked: () => look.get().on, when: () => onScreener() && market.id !== 'pools', run: () => look.set({ on: !look.get().on }) },
    { ...hidden, id: 'markets.chartsSpan', title: 'mkt.charts.span', checked: (raw) => look.get().span === part(raw).span, run: (raw) => look.set({ span: part(raw).span }) },
    { ...hidden, id: 'markets.chartsShape', title: 'mkt.charts.shape.line', checked: (raw) => look.get().shape === part(raw).shape, run: (raw) => look.set({ shape: part(raw).shape }) },
    {
      ...hidden,
      id: 'markets.chartsWith',
      title: 'mkt.charts.with',
      checked: (raw) => look.get().with.includes((raw as { id: ChartWith }).id),
      run: (raw) => {
        const { id } = raw as { id: ChartWith };
        const now = look.get().with;
        look.set({ with: CHART_WITH.filter((x) => (x === id ? !now.includes(x) : now.includes(x))) });
      },
    },
    { ...hidden, id: 'markets.chartsTiles', title: 'mkt.charts.tiles', checked: (raw) => Object.entries(part(raw)).every(([k, v]) => look.get()[k as 'across' | 'down'] === v), run: (raw) => look.set(part(raw)) },
  ];
};

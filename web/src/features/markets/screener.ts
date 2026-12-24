import { charts } from '../../chart/host';
import { commands } from '../../core/commands';
import { deepEqual } from '../../core/equal';
import { t } from '../../core/i18n';
import { debounce } from '../../core/scheduler';
import { workspace } from '../../layout/workspace';
import { menuTarget } from '../../ui/contextmenu';
import { h, isPhone } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { saveByItself } from './autosave';
import { createBar } from './bar';
import { askPage, Poll } from './data';
import { hasChart } from './coins';
import { peHint } from '../../panels/details/ratio';
import { cellText, doubtOf, isSigned, rowCode } from './format';
import { rowLogo } from './logo';
import { market, mt } from './market';
import { display, headName, rowNotes } from './display';
import { isParam } from './params';
import { lengthAbout } from './params-menu';
import { Grid } from './grid';
import { askedCols, isNumber, type ColumnId, type Screen, type SortId } from './model';
import { pins } from './pins';
import { screens } from './screens';
import { barHidden, look, screen, type Look } from './state';
import { dragColumns } from './column-drag';
import type { View } from './page';
import { waiting, type Status } from './status';
import { familyOf, FUNDAMENTAL_IDS, isFundamental } from './fundamental';
import { fundamentalAbout, fundamentalTip } from './fundamental-view';
import { TECHNICAL_IDS } from './technical';
import { tile, TileCharts, tileSize, tilesHead } from './tiles';
import { extendedTip } from './extended';
import { cellTip, fillsSoon } from './technical-view';
import type { StockReply, StockRow } from './types';
import { bothLanguages } from './find-words';

/** Of what stands in the rows, where that is wider than most numbers */
const WIDE: Partial<Record<ColumnId, number>> = { sector: 150, industry: 230, country: 130, candles: 170, rating: 96, ratingAvg: 96, ratingOsc: 96, cap: 100, turnover: 92, avgVolume: 92 };
const ABOUT = new Set<ColumnId>(['country', 'extPrice', 'extChg', 'extPct', 'extVolume', 'pct60m', 'pct240m', 'gap', 'range', 'relVolume', 'turnover', 'cap', 'pe', 'fromHigh', 'fromLow', 'diluted', 'fromTop', 'supply', 'age', 'liquidity', 'trades', 'buyers', 'sellers', ...TECHNICAL_IDS, ...FUNDAMENTAL_IDS]);
/** Names are read from the left. */
const atRight = (c: ColumnId): boolean => isNumber(c) && c !== 'candles';
const HEAD_SPACE = 34;
const FIRST = 244;
const FIRST_PHONE = 140;
const FIRST_SIDE = 124;
/** The whole name has room, with the arrow of the order and the space beside them. */
const nameWidths = new Map<string, number>();
let ruler: CanvasRenderingContext2D | null = null;
function nameWidth(c: ColumnId): number {
  const name = headName(c);
  let w = nameWidths.get(name);
  if (w === undefined) {
    ruler ??= document.createElement('canvas').getContext('2d');
    if (ruler) ruler.font = `12px ${getComputedStyle(document.body).fontFamily}`;
    // Without a ruler by the letter, rather too much
    w = Math.ceil((ruler ? ruler.measureText(name).width : [...name].reduce((sum, x) => sum + (x > '\u2e80' ? 12 : 7), 0)) + HEAD_SPACE);
    nameWidths.set(name, w);
  }
  return w;
}
/** Least widths; the room that is left goes to all alike. */
const widthsOf = (cols: readonly ColumnId[], first: number): number[] => [first, ...cols.map((c) => Math.max(WIDE[c] ?? (familyOf(c) ? 104 : 80), nameWidth(c)))];

/** `side`: beside the chart, where there is room for a code but not for a name. */
export function createScreener(status: Pick<Status, 'answered' | 'failed'>, side = false): View {
  void bothLanguages();
  let s = screen.get();
  /** Before the filings are read no stock has a P/E: no column of dashes then. */
  let filed = true;
  const cols = (): ColumnId[] => s.cols.filter((c) => c !== 'pe' || filed);
  const widths = (): number[] => widthsOf(cols(), side ? FIRST_SIDE : isPhone() ? FIRST_PHONE : FIRST);
  const leastWidth = (): number => widths().reduce((a, b) => a + b, 0);
  const template = (): string => widths().map((w, i) => `minmax(${w}px, ${i === 0 ? 2 : 1}fr)`).join(' ');

  const headCell = (id: SortId, cls: string): HTMLElement => {
    const next = s.then.findIndex((x) => x.col === id);
    const on = s.sort === id || next >= 0;
    const up = next >= 0 ? s.then[next].up : s.up;
    const about = isParam(id) ? lengthAbout(id) : !ABOUT.has(id as ColumnId) ? undefined : isFundamental(id) ? fundamentalAbout(id) : mt(`mkt.about.${id}`);
    const el = h(
      'div',
      { class: `mk-cell ${cls}`, role: 'columnheader', 'aria-sort': on ? (up ? 'ascending' : 'descending') : undefined, data: { col: id } },
      h('button', { type: 'button', class: `mk-sort${on ? ' on' : ''}`, tip: about, on: { click: (ev) => commands.run('markets.sort', { column: id, also: ev.shiftKey || undefined }) } }, headName(id), on ? icon(up ? 'arrow-up' : 'arrow-down') : null, on && s.then.length > 0 ? h('span', { class: 'mk-order' }, String(next + 2)) : null),
    );
    menuTarget(el, () => ({ target: 'markets.header', data: { column: id }, title: headName(id) }));
    return el;
  };
  const head = (): HTMLElement => h('div', { class: 'mk-head', role: 'row', style: { gridTemplateColumns: template() } }, headCell('symbol', 'mk-first'), cols().map((c) => headCell(c, atRight(c) ? 'num' : '')));
  const row = (r: StockRow): HTMLElement => {
    const what = display.get();
    const notes = rowNotes(r);
    return h(
      'div',
      { class: 'mk-row', role: 'row', data: { symbol: r.symbol }, style: { gridTemplateColumns: template() } },
      h('div', { class: 'mk-cell mk-first', role: 'rowheader', tip: hasChart(r.symbol) ? (side ? r.name : undefined) : mt('mkt.noChart') }, what.logo && rowLogo(r), h('span', { class: 'mk-code' }, rowCode(r)), what.name && !side && h('span', { class: 'mk-name' }, r.name), notes && !side ? h('span', { class: 'mk-kind' }, notes) : null),
      cols().map((c) => {
        const v = isNumber(c) ? r[c] : undefined;
        const tone = isSigned(c, v) && v ? (v > 0 ? ' up' : ' down') : doubtOf(c, r) ? ' quoted' : '';
        return h('div', { class: `mk-cell${atRight(c) ? ' num' : ''}${tone}`, role: 'gridcell', data: { col: c }, tip: doubtOf(c, r) ?? (c === 'pe' && r.eps ? peHint(r) : (cellTip(c, r) ?? extendedTip(c, r) ?? fundamentalTip(c, r))) }, cellText(c, r));
      }),
    );
  };

  // Most columns are in every answer, and their order is no question.
  const asked = (x: Screen): unknown => ({ ...x, cols: askedCols(x).sort() });
  const follow = debounce((symbol: string) => commands.run('markets.show', { symbol }), 200);
  const small = new TileCharts();
  const looks = (): Look => (side ? { ...look.get(), on: false } : look.get());
  let shown = looks();
  const grid = new Grid({
    load: (offset, signal) => askPage(s, offset, signal),
    head: () => (shown.on ? tilesHead() : head()),
    row: (r) => (shown.on ? tile(r) : row(r)),
    width: () => (shown.on ? 0 : leastWidth()),
    place: () => JSON.stringify([market.id, side, shown.on, asked(s)]),
    tiles: (room) => (shown.on ? tileSize(room) : null),
    // By what this view shows: when another market is chosen, the setting is about that one already.
    drawn: (live) => (shown.on ? small.drawn(live) : undefined),
    answered: (r: StockReply) => {
      status.answered(r);
      bar.unknown(r.unknown ?? 0);
      poll.answered(fillsSoon(r) ? 'reading' : r.state);
      wait.hidden = true;
      none.hidden = r.total > 0 || r.count === 0;
      if (filed !== Boolean(r.earningsAt)) {
        filed = Boolean(r.earningsAt);
        grid.redraw();
      }
    },
    failed: (err) => {
      status.failed(err);
      poll.failed();
      wait.hidden = true;
    },
    // A phone has no room for both: there a tap opens the chart.
    chosen: (r) => (isPhone() ? commands.run('markets.chart', { symbol: r.symbol }) : follow(r.symbol)),
    opened: (r) => {
      follow.cancel();
      commands.run('markets.chart', { symbol: r.symbol });
    },
  });
  menuTarget(grid.el, (p) => {
    const at = p.origin === 'keyboard' ? grid.focused() : p.el;
    const r = at && grid.rowOf(at);
    const several = r && grid.several(r.symbol);
    if (several) return { target: 'markets.stocks', ids: several, title: t('mkt.picked', { n: several.length }) };
    return r ? { target: 'markets.stock', ids: [r.symbol], data: { row: r, from: 'screener', column: at.closest<HTMLElement>('.mk-cell')?.dataset.col }, title: `${rowCode(r)} · ${r.name}` } : null;
  });
  const none = h('div', { class: 'mk-none', hidden: true }, h('p', null, mt('mkt.none')), h('button', { type: 'button', class: 'btn', on: { click: () => commands.run('markets.reset') } }, t('mkt.reset')));
  const wait = waiting();
  const bar = createBar();
  bar.el.hidden = !side && barHidden.get();
  const drag = dragColumns(grid.el, () => s.cols, (next) => screen.set({ cols: next }));
  const poll = new Poll(() => {
    display.refresh();
    grid.refresh();
  });
  display.refresh();

  const off = [
    screen.on(() => {
      const before = s;
      s = screen.get();
      bar.draw();
      if (!deepEqual(before.cols, s.cols) || before.sort !== s.sort || before.up !== s.up || !deepEqual(before.then, s.then)) grid.redraw();
      if (!deepEqual(asked(before), asked(s))) grid.reset();
    }),
    screen.onId(() => bar.draw()),
    screens.events.on('changed', () => bar.draw()),
    pins.on(() => bar.draw()),
    saveByItself(),
    look.on(() => {
      const next = looks();
      if (deepEqual(next, shown)) return;
      shown = next;
      small.reset();
      bar.draw();
      grid.redraw();
    }),
    display.on(() => {
      display.refresh();
      bar.draw();
      grid.redraw();
    }),
    barHidden.on(() => void (bar.el.hidden = !side && barHidden.get())),
    drag,
    workspace.events.on('active', (c) => grid.mark(c?.symbol ?? '')),
  ];
  grid.mark(charts.active()?.symbol ?? '');
  grid.refresh();
  return {
    el: h('div', { class: 'mk-view' }, bar.el, h('div', { class: 'mk-table' }, grid.el, none, wait)),
    refresh: () => grid.refresh(),
    destroy: () => {
      off.forEach((f) => f());
      follow.cancel();
      poll.destroy();
      bar.destroy();
      small.reset();
      grid.destroy();
    },
  };
}

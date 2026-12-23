import { clockOf } from '../../chart/sessions';
import { Disposer, Emitter, type Unsub } from '../../core/events';
import { formatPct, formatPrice, formatSigned, formatVolume, guessDecimals } from '../../core/format';
import { getLang, t } from '../../core/i18n';
import { store } from '../../core/store';
import { quotes } from '../../net/market';
import { extOf } from '../../net/quotes';
import type { SymbolInfo, WatchSymbol } from '../../net/types';
import { h, isTouch, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { notes } from '../notes/service';
import { arrange, type Group } from './arrange';
import './display-messages';
import { colourOfSymbol } from './edits';
import { facts } from './facts';
import './icons';
import { figureColumn, figures, followFigures, titleOf } from './figures';
import { startHotLists } from './hot';
import type { RowItem } from './model';
import { quotesOf } from './quotes';
import { COLOUR, FLAGS, labelOf, watchlists } from './service';
import { isFigure, viewSettings, WIDTH, widthOf, type ColumnId, type PriceColumn, type ViewSettings } from './settings';
import { CHG, LAST, signClass, type Column, type WatchView } from './view';

const ABS: Column = {
  id: 'abs',
  cls: 'wl-abs',
  title: 'watch.col.abs',
  write(el, q) {
    const v = q && q.last - q.open;
    setText(el, q && v !== undefined ? formatSigned(v, guessDecimals(q.last)) : '—');
    el.className = `wl-abs ${signClass(v)}`;
  },
};
const VOL: Column = {
  id: 'vol',
  cls: 'wl-vol',
  title: 'watch.col.vol',
  write(el, q) {
    setText(el, q?.vol === undefined ? '—' : formatVolume(q.vol));
    el.classList.toggle('muted', q?.vol === undefined);
    if (q && q.vol === undefined) el.dataset.tip = t('watch.vol.none');
    else delete el.dataset.tip;
  },
};
const EXT: Column = {
  id: 'ext',
  cls: 'wl-ext',
  title: 'watch.col.ext',
  write(el, q) {
    const x = extOf(q);
    setText(el, x ? `${formatPrice(x.price)} ${formatPct(x.chg)}` : '—');
    el.className = `wl-ext ${signClass(x?.chg)}`;
    if (x) el.dataset.tip = t(`market.${x.session}`);
    else delete el.dataset.tip;
  },
};
const PRICE: Record<PriceColumn, Column> = { last: LAST, abs: ABS, chg: CHG, vol: VOL, ext: EXT };
const columnOf = (id: ColumnId): Column => (isFigure(id) ? figureColumn(id) : PRICE[id]);
/** What the head of a column says when the pointer rests on it */
const TIP: Partial<Record<ColumnId, string>> = { vol: 'watch.col.vol.tip', ext: 'watch.col.ext.tip' };

/** What rows are put in order by while the list keeps its own */
export type OrderKey = ColumnId | 'symbol';
interface Order {
  /** The list it is for */
  list: string | undefined;
  key: OrderKey;
  desc: boolean;
}
let order: Order | null = null;
const closed = new Set<string>();
const events = new Emitter<{ changed: void }>();

export const ordering = {
  get: (): Order | null => (order && order.list === watchlists.active()?.id ? order : null),
  /** One way, the other way, and back to the order of the list. Numbers begin with the highest. */
  next(key: OrderKey): void {
    const now = ordering.get();
    const first = key !== 'symbol';
    if (now?.key !== key) order = { list: watchlists.active()?.id, key, desc: first };
    else order = now.desc === first ? { ...now, desc: !first } : null;
    events.emit('changed', undefined);
  },
  reset(): void {
    order = null;
    events.emit('changed', undefined);
  },
};

/** The rows are not where the list has them, so that none can be dropped between two others. */
export const isArranged = (): boolean => ordering.get() !== null || !['section', 'none'].includes(viewSettings.get().group);

/** The groups by type, industry …, which the list itself knows nothing of. */
export const groups = {
  /** Their symbols by the key of the heading; empty while the list shows its own sections, or none. */
  all(): Map<string, string[]> {
    const { group } = viewSettings.get();
    const out = new Map<string, string[]>();
    if (group === 'section' || group === 'none') return out;
    const of = groupOf(group);
    for (const s of watchlists.symbols()) out.set(`@${of(s)}`, [...(out.get(`@${of(s)}`) ?? []), s]);
    return out;
  },
  isShut: (key: string): boolean => closed.has(key),
  close(shut: boolean, keys: Iterable<string> = groups.all().keys()): void {
    for (const k of keys) {
      if (shut) closed.add(k);
      else closed.delete(k);
    }
    events.emit('changed', undefined);
  },
};

const valueOf = (key: OrderKey) => (x: WatchSymbol): number | string | undefined => {
  if (key === 'symbol') return labelOf(x).toUpperCase();
  if (isFigure(key)) return figures.value(x.symbol, key);
  const q = quotes.get(x.symbol);
  return q && { last: q.last, abs: q.last - q.open, chg: q.chg, vol: q.vol, ext: extOf(q)?.chg }[key];
};

const kindName = (kind: string): string => (kind ? t(`kind.${kind}`) : '');
/** The names of industries come once somebody groups by them. */
let industryName: ((name: string | undefined) => string) | null = null;
const industryOf = (f: SymbolInfo): string | undefined => (industryName ? industryName(f.industry) : f.industry);
const groupOf = (group: Group) => (symbol: string): string => {
  const f = facts.get(symbol);
  if (!f) return '';
  return (group === 'industry' ? industryOf(f) : group === 'currency' ? f.currency : group === 'exchange' ? f.exchange : kindName(f.kind ?? '')) || '';
};

export function marketState(f: SymbolInfo | null | undefined): { phase: string; delay: number } | null {
  if (!f) return null;
  const clock = clockOf(f);
  return { phase: clock.known ? clock.phase(Date.now() / 1000) : '', delay: typeof f.delay === 'number' ? f.delay : 0 };
}

interface Extras {
  flag: HTMLElement;
  name: HTMLElement;
  note: HTMLElement;
  dot: HTMLElement;
  late: HTMLElement;
}
const extras = new WeakMap<HTMLElement, Extras>();

function finish(row: HTMLElement, sym: HTMLElement, it: RowItem): void {
  let x = extras.get(row);
  if (!x) {
    x = {
      flag: h('button', { type: 'button', class: 'wl-flag', tabIndex: -1, 'aria-label': t('watch.flag'), data: { act: 'flag' } }, icon('flag-full')),
      name: h('span', { class: 'wl-desc' }),
      note: h('button', { type: 'button', class: 'wl-note', tabIndex: -1, 'aria-label': t('watch.note'), data: { act: 'note' } }, icon('note')),
      dot: h('span', { class: 'market-dot', role: 'img' }),
      late: h('span', { class: 'wl-late' }),
    };
    extras.set(row, x);
    row.prepend(x.flag);
    sym.append(x.name, h('span', { class: 'wl-marks' }, x.note, x.dot, x.late));
  }
  const parts = viewSettings.parts();
  const f = facts.get(it.symbol);
  const name = parts.includes('name') ? (f?.name ?? '') : '';
  const colour = colourOfSymbol(it.symbol);
  if (colour) row.dataset.flag = colour;
  else delete row.dataset.flag;
  if (colour) row.style.setProperty('--flag', COLOUR[colour]);
  else row.style.removeProperty('--flag');
  const note = notes.get(it.symbol);
  x.note.hidden = !note;
  sym.classList.toggle('no-code', !parts.includes('code') && name !== '');
  x.name.hidden = !name;
  setText(x.name, name);
  const m = parts.includes('status') ? marketState(f) : null;
  x.dot.hidden = !m?.phase;
  if (m?.phase) {
    x.dot.dataset.phase = m.phase;
    x.dot.setAttribute('aria-label', t(`market.${m.phase}`));
  }
  x.late.hidden = !m?.delay;
  setText(x.late, m?.delay ? t('watch.late') : '');
}

/** Heads that put the rows in order, and edges between them that make columns wider. */
function heads(s: ViewSettings, resize: (id: ColumnId, w: number, done: boolean) => void) {
  return (el: HTMLElement): void => {
    const now = ordering.get();
    const sig = JSON.stringify([s.cols, now, getLang()]);
    if (el.dataset.sig === sig) return;
    el.dataset.sig = sig;
    const head = (key: OrderKey, title: string, tip = ''): HTMLElement => {
      const on = now?.key === key;
      const grip = key !== 'symbol' && !isTouch() && h('span', { class: 'wl-grip', 'aria-hidden': 'true', data: { grip: key } });
      if (grip) dragEdge(grip, key as ColumnId, resize);
      return h(
        'span',
        { class: `wl-head${on ? ' on' : ''}`, 'aria-sort': on ? (now.desc ? 'descending' : 'ascending') : 'none' },
        grip,
        h('button', { type: 'button', class: 'wl-order', data: { order: key, ...(tip ? { tip } : {}) }, on: { click: () => ordering.next(key) } }, h('span', null, title), on && icon(now.desc ? 'arrow-down' : 'arrow-up')),
      );
    };
    el.replaceChildren(head('symbol', t('watch.col.symbol')), ...s.cols.map((id) => head(id, t(titleOf(id)), TIP[id] ? t(TIP[id]) : isFigure(id) ? t('watch.fig.tip') : '')));
  };
}

function dragEdge(grip: HTMLElement, id: ColumnId, resize: (id: ColumnId, w: number, done: boolean) => void): void {
  grip.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    const start = viewSettings.get().widths[id] ?? widthOf(id);
    const at = (e: PointerEvent): number => Math.round(Math.max(WIDTH.min, Math.min(WIDTH.max, start + ev.clientX - e.clientX)));
    grip.setPointerCapture(ev.pointerId);
    const off = new Disposer();
    off.listen(grip, 'pointermove', (e) => resize(id, at(e), false));
    off.listen(grip, 'pointerup', (e) => {
      off.dispose();
      resize(id, at(e), true);
    });
    off.listen(grip, 'pointercancel', () => {
      off.dispose();
      resize(id, start, true);
    });
  });
  grip.addEventListener('dblclick', () => resize(id, widthOf(id), true));
}

/** On a touch screen: narrower than this nothing can be read. */
const least = (id: ColumnId): number => (id === 'last' ? 66 : id === 'ext' ? 96 : WIDTH.min);
/**
 * The first columns that have room beside the name: sideways is a swipe there. The price outside the hours, which
 * somebody has asked for, goes before the volume and the change in points.
 */
export function fitting(cols: ColumnId[], width: number): ColumnId[] {
  const room = width - WIDTH.symbol - 30;
  let kept = cols;
  for (const id of ['vol', 'abs']) if (kept.slice(0, kept.indexOf('ext') + 1).reduce((n, x) => n + least(x) + 8, 0) > room) kept = kept.filter((x) => x !== id);
  let left = room;
  return kept.filter((id) => (left -= least(id) + 8) >= 0);
}

const PHASE_MS = 30_000;
const ORDER_MS = 5_000;
/** For every hundred symbols of the list: each part asked for makes the server subscribe anew at the source. */
const FETCH_MS = 60_000;

/** Shows the list as the user has set it. */
export function display(v: WatchView): Unsub {
  const off = new Disposer();
  const grid = (s: ViewSettings, widths = s.widths) => {
    const symbol = WIDTH.symbol + (s.line.includes('logo') ? WIDTH.logo : 0);
    // Sideways is a swipe there and no edge can be dragged, so the columns share the width of the screen.
    if (isTouch()) return { grid: [`minmax(${symbol}px, 1fr)`, ...s.cols.map((id) => `minmax(${least(id)}px, ${widthOf(id)}px)`)].join(' '), min: 0 };
    const w = s.cols.map((id) => widths[id] ?? widthOf(id));
    return { grid: [`minmax(${symbol}px, 1fr)`, ...w.map((n) => `${n}px`)].join(' '), min: symbol + w.reduce((a, b) => a + b + 8, 0) + 30 };
  };
  const draw = (): void => {
    const all = viewSettings.get();
    const s = isTouch() ? { ...all, cols: fitting(all.cols, window.innerWidth - (all.line.includes('logo') ? WIDTH.logo : 0)) } : all;
    if (s.group === 'industry' && !industryName)
      void import('../../features/markets/industries').then((m) => {
        industryName = m.industryName;
        v.redraw();
      });
    v.use({
      columns: s.cols.map(columnOf),
      ...grid(s),
      cards: !s.table,
      logo: viewSettings.parts(s).includes('logo'),
      nameOf: (symbol) => facts.get(symbol)?.name,
      lines: (w, heights) => {
        const o = ordering.get();
        return arrange(w, heights, { group: s.group, groupOf: groupOf(s.group), closed, value: o && valueOf(o.key), desc: o?.desc ?? false, label: labelOf }).map((it) =>
          it.kind === 'head' && it.section < 0 && !it.name ? { ...it, name: t(s.group === 'industry' ? 'watch.group.noIndustry' : 'watch.group.unknown') } : it,
        );
      },
      heads: heads(s, (id, width, done) => {
        // The heads stay when only a width changes, so what is set now is read again.
        const now = viewSettings.get();
        const widths = { ...now.widths, [id]: width };
        if (done) viewSettings.set({ widths });
        // A press that moved nothing, or back to where it was: as it is stored.
        v.resize(grid(now, widths));
      }),
      finish,
    });
  };

  /** Rows off the screen have no live price; for the order they are asked for now and then. */
  let fetched = 0;
  let busy = false;
  const fetch = async (): Promise<void> => {
    const o = ordering.get();
    if (!o || o.key === 'symbol' || isFigure(o.key) || busy || document.hidden || !v.rows.el.clientHeight || Date.now() - fetched < FETCH_MS * Math.ceil(watchlists.symbols().length / 100)) return;
    busy = true;
    const first = fetched === 0;
    fetched = Date.now();
    await quotesOf(watchlists.symbols(), !first);
    busy = false;
    if (first) v.redraw();
  };
  const changed = (): void => {
    fetched = 0;
    draw();
    void fetch();
  };
  draw();
  const phases = window.setInterval(() => !document.hidden && v.redraw(), PHASE_MS);
  const orders = window.setInterval(() => {
    if (!ordering.get() || document.hidden) return;
    void fetch();
    // Rows do not move away under the pointer.
    if (isTouch() || !v.rows.el.matches(':hover')) v.redraw();
  }, ORDER_MS);
  off.add(
    store.subscribe((s) => s.prefs['watch.view'], draw),
    store.subscribe((s) => s.prefs[FLAGS], () => v.redraw()),
    store.subscribe((s) => watchlists.active(s)?.id, changed),
    events.on('changed', changed),
    facts.events.on('changed', () => v.redraw()),
    followFigures(),
    startHotLists(),
    figures.events.on('changed', () => v.redraw()),
    notes.events.on('changed', () => v.redraw()),
    () => window.clearInterval(phases),
    () => window.clearInterval(orders),
  );
  return () => off.dispose();
}


import { charts } from '../../chart/host';
import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { debounce, perFrame } from '../../core/scheduler';
import { quotes } from '../../net/market';
import type { QuoteItem, WatchSymbol } from '../../net/types';
import { menuTarget } from '../../ui/contextmenu';
import { h, isPhone, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { symbolLogo, type SymbolLogo } from '../../ui/symbol-logo';
import { arrange } from '../../panels/watchlist/arrange';
import { groupOf, marketState, namesOf, unknownOf } from '../../panels/watchlist/display';
import { facts } from '../../panels/watchlist/facts';
import { LiveQuotes } from '../../panels/watchlist/live';
import type { Item, RowItem } from '../../panels/watchlist/model';
import { Rows } from '../../panels/watchlist/rows';
import { labelOf, watchlists } from '../../panels/watchlist/service';
import { viewSettings } from '../../panels/watchlist/settings';
import { toTabs } from '../paper/csv';
import { feed } from './feed';
import { dress, lookUp } from './known';
import { applies, inDollars, summary, TABLES, toDollars, type Cell, type Col, type Sum } from './model';
import { tableSettings } from './settings';
import { cellText, codeOf } from './text';
import type { Part } from './view';

/** Rows read ahead of the visible ones; of a longer list the rest is read when one scrolls to it. */
export const AHEAD = 150;
const SORT_MS = 4000;
const FIRST = { wide: 210, phone: 104 };
/** On a phone three figures stand beside the symbol, as many as can be read. */
const NARROW: Partial<Record<string, number>> = { last: 92, chg: 82, revenue: 86, income: 86, next: 100, reported: 90, exDate: 90, payDate: 90 };
const WIDE: Partial<Record<string, number>> = { last: 116, next: 116, revenue: 104, income: 104, eps: 96, cap: 88, rating: 96, averages: 96, oscillators: 96, momentum: 110, ao: 110, chg: 104 };
const SUMS = ['min', 'max', 'mean', 'median'] as const;

interface RowEls {
  logo: SymbolLogo;
  code: HTMLElement;
  name: HTMLElement;
  dot: HTMLElement;
  late: HTMLElement;
  cells: HTMLElement[];
}

/** One table of the list: the rows of the list, or put in order by a column, and below them what they come to. */
export class Grid implements Part {
  readonly el: HTMLElement;
  private readonly cols: readonly Col[];
  private readonly head = h('div', { class: 'wt-line wt-head', role: 'row' });
  private readonly scroll = h('div', { class: 'wt-scroll', tabIndex: 0, role: 'grid' });
  private readonly foot = h('div', { class: 'wt-foot' });
  private readonly source = h('div', { class: 'wt-source' });
  /** At the right edge as long as there are columns behind it: says so, and goes there */
  private readonly more = h('button', { type: 'button', class: 'wt-more', hidden: true, tabIndex: -1, tip: t('wt.further'), 'aria-label': t('wt.further'), on: { click: () => this.further() } }, icon('chevron-right'));
  private readonly rows: Rows<Item>;
  private readonly parts = new WeakMap<HTMLElement, RowEls>();
  private readonly itemOf = new WeakMap<Element, Item>();
  private readonly live: LiveQuotes;
  private visible: string[] = [];
  private current = charts.active()?.symbol ?? '';
  private order: string[] = [];
  private orderedAt = 0;
  private orderedBy = '';
  private rates = (): void => undefined;
  private pairs = '';
  private readonly sums = perFrame(() => this.drawFoot());
  private readonly ask = debounce(() => this.want(), 80);
  private readonly follow = debounce((symbol: string) => commands.run('markets.show', { symbol }), 200);
  private readonly size: ResizeObserver;

  constructor(readonly tab: keyof typeof TABLES) {
    this.cols = TABLES[tab];
    this.el = h('div', { class: 'wt-table', data: { table: tab } }, this.head, this.scroll, this.foot, this.source, this.more);
    const widths = this.cols.map((c) => (isPhone() ? (NARROW[c.id] ?? (WIDE[c.id] ? 84 : 76)) : (WIDE[c.id] ?? 84)));
    const first = isPhone() ? FIRST.phone : FIRST.wide;
    this.el.style.setProperty('--wt-grid', `minmax(${first}px, 2fr) ${widths.map((w) => `minmax(${w}px, 1fr)`).join(' ')}`);
    this.el.style.setProperty('--wt-width', `${first + widths.reduce((a, b) => a + b, 0)}px`);
    this.live = new LiveQuotes(
      (items) => this.quoted(items),
      () => undefined,
    );
    this.rows = new Rows<Item>(this.scroll, {
      isHead: (it) => it.kind === 'head',
      draw: (it, old) => (it.kind === 'row' ? this.drawRow(it, old) : this.drawSection(it, old)),
      seen: (items) => {
        this.visible = items.flatMap((it) => (it.kind === 'row' ? [it.symbol] : []));
        this.live.see(this.visible, watchlists.symbols());
        this.ask();
      },
      empty: () => (watchlists.symbols().length > 0 ? null : h('div', { class: 'empty' }, t('watch.empty'))),
    });
    this.scroll.addEventListener('scroll', () => {
      this.head.scrollLeft = this.foot.scrollLeft = this.scroll.scrollLeft;
      this.edge();
    });
    this.scroll.addEventListener('click', (ev) => {
      const it = this.rowAt(ev.target as Element);
      if (it) this.choose(it.symbol);
    });
    this.scroll.addEventListener('dblclick', (ev) => {
      const it = this.rowAt(ev.target as Element);
      if (it) this.openChart(it.symbol);
    });
    this.scroll.addEventListener('keydown', (ev) => this.key(ev));
    menuTarget(this.scroll, (p) => {
      const at = p.origin === 'keyboard' ? this.rows.element(this.current) : p.el;
      const it = at && this.rowAt(at);
      if (!it) return null;
      const col = p.origin === 'keyboard' ? undefined : this.cols.find((c) => c.id === at.closest<HTMLElement>('.wt-cell')?.dataset.col);
      const text = col && cellText(this.cell(it.symbol, col), col.unit, { id: col.id, decimals: facts.get(it.symbol)?.decimals, signed: col.signed });
      return { target: 'watchTable.row', ids: [it.symbol], data: { symbol: it.symbol, tab, column: col?.id, value: text === '—' || text === '…' ? undefined : text, row: toTabs(this.texts(it.symbol)) }, title: `${it.display}${text && col ? ` · ${t(`wt.col.${col.id}`)} ${text}` : ''}` };
    });
    this.size = new ResizeObserver(() => {
      this.rows.set(this.rows.items);
      this.edge();
    });
    this.size.observe(this.scroll);
  }

  private edge(): void {
    const { scrollLeft, clientWidth, scrollWidth } = this.scroll;
    const more = scrollLeft + clientWidth < scrollWidth - 8;
    this.more.hidden = !more;
    this.el.classList.toggle('has-more', more);
  }

  /** The first column that is cut off comes to stand beside the symbols. */
  private further(): void {
    const { left, right } = this.scroll.getBoundingClientRect();
    const [first, ...cells] = Array.from(this.head.children, (el) => el.getBoundingClientRect());
    const next = cells.find((r) => r.right > right + 1);
    if (next && first) this.scroll.scrollBy({ left: next.left - left - first.width, behavior: 'smooth' });
  }

  private rowAt(el: Element): RowItem | undefined {
    const row = el.closest('.wt-row');
    const it = row && this.itemOf.get(row);
    return it?.kind === 'row' ? it : undefined;
  }

  private cell(symbol: string, col: Col, x = lookUp(symbol)): Cell {
    const c = col.of(x);
    return tableSettings.get().dollars ? inDollars(c, (pair) => quotes.get(pair)?.last) : c;
  }

  private texts(symbol: string): string[] {
    const x = lookUp(symbol);
    return [codeOf(symbol), x.info?.name ?? '', ...this.cols.map((c) => cellText(this.cell(symbol, c, x), c.unit, { id: c.id, decimals: x.info?.decimals, signed: c.signed }))];
  }

  table(): ReturnType<NonNullable<Part['table']>> {
    return {
      head: [t('watch.col.symbol'), t('mkt.col.name'), ...this.cols.flatMap((c) => (c.unit === 'price' || c.unit === 'money' ? [t(`wt.col.${c.id}`), t('wt.currency')] : [t(`wt.col.${c.id}`)]))],
      rows: this.order.map((s) => {
        const x = lookUp(s);
        const value = (c: Col): Array<string | number | null> => {
          const { v = null, currency } = this.cell(s, c, x);
          const out = c.unit === 'grade' && typeof v === 'number' ? cellText({ v }, 'grade') : typeof v === 'number' ? Number(v.toPrecision(10)) : v;
          return c.unit === 'price' || c.unit === 'money' ? [out, v === null ? null : (currency ?? null)] : [out];
        };
        return [codeOf(s), x.info?.name ?? '', ...this.cols.flatMap(value)];
      }),
    };
  }

  draw(): void {
    this.current = charts.active()?.symbol ?? this.current;
    this.drawHead();
    this.arrange();
    this.watchRates();
    this.want();
    this.sums();
  }

  /** The order by a column is made anew now and then: rows that jump with every price cannot be read. */
  private arrange(): void {
    const list = watchlists.active();
    const w = list && { ...list, sections: list.sections.map((s) => ({ ...s, collapsed: false })) };
    const { group, dollars } = tableSettings.get();
    const heights = isPhone() ? { row: 44, head: 30 } : { row: 34, head: 28 };
    const sort = tableSettings.get().sort[this.tab];
    namesOf(group, () => this.draw());
    const all = w?.sections.flatMap((x) => x.symbols) ?? [];
    // What a row stands under may only be known after it was drawn.
    const of = groupOf(group);
    const by = JSON.stringify([sort, dollars, group, group === 'section' || group === 'none' ? all.map((x) => x.symbol) : all.map((x) => [x.symbol, of(x.symbol)])]);
    if (sort && by === this.orderedBy && Date.now() - this.orderedAt <= SORT_MS) {
      // What came in meanwhile is written into the rows as they stand.
      this.rows.set(this.rows.items);
      return this.edge();
    }
    const col = this.cols.find((c) => c.id === sort?.col);
    const value = sort ? (x: WatchSymbol) => (col ? (this.cell(x.symbol, col).v ?? undefined) : labelOf(x).toUpperCase()) : null;
    const items = arrange(w, heights, { group: sort && group === 'section' ? 'none' : group, groupOf: of, closed: new Set(), value, desc: !sort?.up, label: labelOf }).map((it) =>
      it.kind === 'head' && it.section < 0 && !it.name ? { ...it, name: unknownOf(group) } : it,
    );
    this.order = items.flatMap((it) => (it.kind === 'row' ? [it.symbol] : []));
    this.orderedBy = sort ? by : '';
    this.orderedAt = Date.now();
    this.rows.set(items);
    this.edge();
  }

  private want(): void {
    const kinds = Array.from(new Set(this.cols.flatMap((c) => c.needs)));
    const symbols = [...this.visible, ...this.order.slice(0, AHEAD)];
    feed.want(symbols.flatMap((symbol) => kinds.filter((k) => applies(k, symbol, facts.get(symbol))).map((kind) => ({ kind, symbol, arg: kind === 'rating' ? '1D' : '' }))));
  }

  private watchRates(): void {
    const pairs = tableSettings.get().dollars ? Array.from(new Set(this.order.flatMap((s) => this.cols.flatMap((c) => toDollars(c.of(lookUp(s)).currency ?? '')?.map((r) => r.symbol) ?? [])))).sort() : [];
    if (pairs.join() === this.pairs) return;
    this.pairs = pairs.join();
    const old = this.rates;
    this.rates = pairs.length > 0 ? quotes.subscribe(pairs, () => this.rows.set(this.rows.items)) : () => undefined;
    old();
  }

  private quoted(items: QuoteItem[]): void {
    for (const q of items) {
      const el = this.rows.element(q.symbol);
      if (el) this.write(el, q.symbol);
    }
    this.sums();
  }

  private drawHead(): void {
    const sort = tableSettings.get().sort[this.tab];
    const one = (id: string, title: string, cls: string): HTMLElement => {
      const on = sort?.col === id;
      const tip = t(`wt.tip.${id}`);
      const el = h(
        'div',
        { class: `wt-cell ${cls}`, role: 'columnheader', 'aria-sort': on ? (sort.up ? 'ascending' : 'descending') : undefined, data: { col: id } },
        h('button', { type: 'button', class: `mk-sort${on ? ' on' : ''}`, tip: tip.startsWith('wt.tip') ? undefined : tip, on: { click: () => commands.run('watchTable.sort', { col: id }) } }, title, on && icon(sort.up ? 'arrow-up' : 'arrow-down')),
      );
      menuTarget(el, () => ({ target: 'watchTable.header', data: { col: id }, title }));
      return el;
    };
    const sig = JSON.stringify(sort ?? null);
    if (this.head.dataset.sig === sig) return;
    this.head.dataset.sig = sig;
    this.head.replaceChildren(one('symbol', t('watch.col.symbol'), 'wt-first'), ...this.cols.map((c) => one(c.id, t(`wt.col.${c.id}`), 'num')));
  }

  private drawSection(it: Extract<Item, { kind: 'head' }>, el: HTMLElement = h('div', { class: 'wt-section' }, h('span'))): HTMLElement {
    this.itemOf.set(el, it);
    setText(el.firstElementChild as HTMLElement, `${it.name || t('watch.section.none')} · ${it.count}`);
    return el;
  }

  private drawRow(it: RowItem, el?: HTMLElement): HTMLElement {
    if (!el) {
      const p: RowEls = { logo: symbolLogo(), code: h('b', { class: 'mk-code' }), name: h('span', { class: 'mk-name' }), dot: h('span', { class: 'market-dot', role: 'img' }), late: h('span', { class: 'wl-late' }), cells: this.cols.map((c) => h('div', { class: 'wt-cell num', role: 'gridcell', data: { col: c.id } })) };
      el = h('div', { class: 'wt-line wt-row', role: 'row' }, h('div', { class: 'wt-cell wt-first', role: 'rowheader' }, p.logo.el, p.code, p.name, h('span', { class: 'wt-marks' }, p.dot, p.late)), p.cells);
      this.parts.set(el, p);
    }
    this.itemOf.set(el, it);
    el.dataset.symbol = it.symbol;
    const p = this.parts.get(el) as RowEls;
    setText(p.code, it.display);
    p.logo.el.hidden = !viewSettings.get().line.includes('logo');
    this.mark(el, it.symbol);
    this.write(el, it.symbol);
    return el;
  }

  private write(el: HTMLElement, symbol: string): void {
    const p = this.parts.get(el);
    if (!p) return;
    const x = lookUp(symbol);
    setText(p.name, x.info?.name ?? '');
    p.logo.set(symbol, p.code.textContent ?? '', x.info?.name);
    const m = marketState(x.info);
    p.dot.hidden = !m?.phase;
    if (m?.phase) {
      p.dot.dataset.phase = m.phase;
      p.dot.setAttribute('aria-label', t(`market.${m.phase}`));
    }
    setText(p.late, m?.delay ? t('watch.late') : '');
    this.cols.forEach((col, i) => {
      const { text, tone, tip } = dress(this.cell(symbol, col, x), col, x);
      const td = p.cells[i];
      setText(td, text);
      td.className = `wt-cell num ${tone}`;
      if (tip) td.dataset.tip = tip;
      else delete td.dataset.tip;
    });
  }

  private drawFoot(): void {
    const { dollars } = tableSettings.get();
    const known = this.order.map(lookUp);
    const noRate = new Set<string>();
    const sums = this.cols.map((c) => {
      if (c.unit === 'date') return null;
      const cells = known.map((x) => this.cell(x.symbol, c, x));
      if (!dollars || (c.unit !== 'price' && c.unit !== 'money')) return summary(cells);
      // What no rate turns into dollars stays out of a sum of dollars, and is named below.
      for (const x of cells) if (typeof x.v === 'number' && x.currency && x.currency !== 'USD') noRate.add(x.currency);
      return summary(cells.filter((x) => x.currency === 'USD'));
    });
    const text = (s: Sum | 'mixed' | null, c: Col, id: (typeof SUMS)[number]): HTMLElement => {
      const v = s === null || s === 'mixed' ? null : s[id];
      const tip = s === 'mixed' ? t('wt.mixed') : s ? t('wt.of', { n: s.n, all: known.length }) : undefined;
      return h('div', { class: `wt-cell num${v === null ? ' muted' : ''}`, tip, data: { col: c.id } }, c.unit === 'date' ? '' : cellText({ v, currency: s && s !== 'mixed' ? s.currency : undefined }, c.unit, { signed: c.signed }));
    };
    this.foot.hidden = known.length < 2;
    this.foot.replaceChildren(...SUMS.map((id) => h('div', { class: 'wt-line', data: { sum: id } }, h('div', { class: 'wt-cell wt-first' }, t(`wt.${id}`)), this.cols.map((c, i) => text(sums[i], c, id)))));
    this.foot.scrollLeft = this.scroll.scrollLeft;
    const needs = new Set(this.cols.flatMap((c) => c.needs));
    const from = new Set<string>();
    let day = '';
    for (const x of known) {
      if (needs.has('stats') && x.stats) {
        from.add(x.stats.source);
        day = x.stats.day && x.stats.day.date > day ? x.stats.day.date : day;
      }
      if (needs.has('rating') && x.rating) from.add(x.rating.source);
      if (needs.has('market') && x.market?.cap) from.add('Sina');
      if (needs.has('coin') && x.coin?.data) from.add(x.coin.data.source);
      if (needs.has('financials') && x.financials?.data) from.add(x.financials.data.source);
      if (needs.has('events')) for (const s of x.events?.sources ?? []) from.add(s);
    }
    from.delete('');
    const rest = this.order.length > AHEAD ? t('wt.ahead', { n: AHEAD }) : '';
    setText(this.source, [[...from].join(', '), day, rest, noRate.size > 0 && t('wt.noRate', { list: [...noRate].join(', ') })].filter(Boolean).join(' · '));
  }

  private mark(el: HTMLElement, symbol: string): void {
    el.classList.toggle('current', symbol === this.current);
    el.setAttribute('aria-selected', String(symbol === this.current));
  }

  /** The panels at the right follow; a phone has no room for them and goes to the chart. */
  private choose(symbol: string): void {
    const before = this.rows.element(this.current);
    this.current = symbol;
    if (before) this.mark(before, before.dataset.symbol ?? '');
    const el = this.rows.element(symbol);
    if (el) this.mark(el, symbol);
    if (isPhone()) this.openChart(symbol);
    else this.follow(symbol);
  }

  private openChart(symbol: string): void {
    this.follow.cancel();
    commands.run('markets.chart', { symbol });
  }

  private key(ev: KeyboardEvent): void {
    if (ev.target !== this.scroll || ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey || this.order.length === 0) return;
    const i = this.order.indexOf(this.current);
    const screen = Math.max(1, this.visible.length - 2);
    const to = { ArrowDown: i + 1, ArrowUp: i < 0 ? 0 : i - 1, PageDown: i + screen, PageUp: i - screen, Home: 0, End: this.order.length - 1 }[ev.key];
    if (ev.key === 'Enter' && i >= 0) this.openChart(this.current);
    else if (to === undefined) return;
    else {
      const symbol = this.order[Math.max(0, Math.min(this.order.length - 1, to))];
      this.rows.reveal(this.rows.items.findIndex((it) => it.key === symbol));
      this.choose(symbol);
    }
    ev.preventDefault();
    ev.stopPropagation();
  }

  destroy(): void {
    this.live.stop();
    this.rates();
    this.rows.destroy();
    this.size.disconnect();
    this.sums.cancel();
    this.ask.cancel();
    this.follow.cancel();
  }
}


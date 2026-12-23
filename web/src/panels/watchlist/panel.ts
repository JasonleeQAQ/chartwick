import { commands } from '../../core/commands';
import { contextMenus } from '../../core/contextmenu';
import { Disposer } from '../../core/events';
import { t } from '../../core/i18n';
import { prefs, store } from '../../core/store';
import { quotes } from '../../net/market';
import type { QuoteItem } from '../../net/types';
import { menuTarget } from '../../ui/contextmenu';
import { h, isTouch, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { symbolLogo, type SymbolLogo } from '../../ui/symbol-logo';
import type { PanelInstance } from '../registry';
import { LiveQuotes } from './live';
import './messages';
import { flatten, type Item, type RowItem } from './model';
import { picked } from './picked';
import { Rows } from './rows';
import { isHotList, labelOf, watchlists } from './service';
import { CHG, LAST, watchView, type Look, type WatchView } from './view';
import './watchlist.css';

interface Cells {
  sym: HTMLElement;
  logo: SymbolLogo;
  code: HTMLElement;
  /** One for each column */
  values: HTMLElement[];
}

const plain: Look = {
  columns: [LAST, CHG],
  grid: 'minmax(0, 1fr) 74px 62px',
  cards: false,
  logo: true,
  lines: (w, heights) => flatten(w, heights, labelOf),
};

export function createWatchlistPanel(host: HTMLElement, active: { symbol(): string; onChange(fn: () => void): () => void }): PanelInstance {
  const off = new Disposer();
  const about = () => ({ target: 'watchlist.header' as const, title: watchlists.active()?.name });
  const name = h('span', { class: 'wl-name-text' });
  const switcher: HTMLElement = h(
    'button',
    { type: 'button', class: 'wl-name', tip: t('watch.switch'), 'aria-haspopup': 'menu', on: { click: () => commands.run('watchlist.lists', { anchor: switcher }) } },
    name,
    icon('chevron-down'),
  );
  const more: HTMLElement = h(
    'button',
    {
      type: 'button',
      class: 'icon-btn',
      tip: t('watch.menu'),
      'aria-haspopup': 'menu',
      data: { command: 'watchlist.menu' },
      on: {
        click: () => {
          const r = more.getBoundingClientRect();
          contextMenus.open({ ...about(), x: r.left, y: r.bottom, origin: 'mouse' });
        },
      },
    },
    icon('ellipsis'),
  );
  const head = h(
    'div',
    { class: 'panel-head wl-header' },
    switcher,
    h('span', { class: 'spacer' }),
    h('button', { type: 'button', class: 'icon-btn', tip: t('watch.add'), data: { command: 'watchlist.addSymbol' }, on: { click: () => commands.run('watchlist.addSymbol') } }, icon('plus')),
    more,
  );
  // As display.ts will have it: a name that moves when that is loaded cannot be read or clicked.
  const line = prefs.get<{ line?: string[] } | null>('watch.view', null)?.line;
  let look: Look = { ...plain, logo: !Array.isArray(line) || line.includes('logo') };
  const cols = h('div', { class: 'wl-cols' }, h('span', null, t('watch.col.symbol')), look.columns.map((c) => h('span', null, t(c.title))));
  const bar = h('div', { class: 'wl-bar' });
  const scroll = h('div', { class: 'wl-scroll', tabIndex: -1 });
  host.append(head, cols, bar, scroll);
  for (const el of [head, cols, scroll]) menuTarget(el, (p) => ({ ...about(), data: { column: p.el.closest('.wl-head')?.querySelector<HTMLElement>('[data-order]')?.dataset.order } }));

  const heights = isTouch() ? { row: 40, head: 34 } : { row: 28, head: 26 };
  const cells = new WeakMap<HTMLElement, Cells>();
  /** Lines are changed in place, so what an element stands for is looked up. */
  const itemOf = new WeakMap<Element, Item>();

  const write = (c: Cells, symbol: string, q: QuoteItem | undefined): void => {
    look.columns.forEach((col, i) => col.write(c.values[i], q, symbol));
    const first = c.values[0];
    if (!first) return;
    if (first.dataset.tip === t('watch.naTip')) delete first.dataset.tip;
    if (q) return;
    if (!live.isLate(symbol)) return;
    setText(first, t('watch.na'));
    first.dataset.tip = t('watch.naTip');
  };
  const price = (c: Cells): HTMLElement | undefined => c.values[Math.max(0, look.columns.indexOf(LAST))];
  const shown = new Map<string, number>();
  const live = new LiveQuotes(
    (items) => {
      for (const q of items) {
        const before = shown.get(q.symbol);
        shown.set(q.symbol, q.last);
        const c = cells.get(rows.element(q.symbol) ?? scroll);
        if (!c) continue;
        write(c, q.symbol, q);
        if (before === undefined || before === q.last) continue;
        // An animation, not a class change with a forced reflow: hundreds of ticks a second stay cheap. Of the colour
        // alone, which the browser draws beside the script; `background` costs five times as much, a third of a processor.
        price(c)?.animate([{ backgroundColor: `var(--${q.last > before ? 'up' : 'down'}-soft)` }, { backgroundColor: 'transparent' }], 600);
      }
    },
    () => redraw(),
  );

  const makeRow = (): HTMLElement => {
    const code = h('span', { class: 'wl-code' });
    const logo = symbolLogo('wl-logo');
    const c = { code, logo, sym: h('span', { class: 'wl-sym' }, logo.el, code), values: look.columns.map((col) => h('span', { class: col.cls })) };
    const el = h(
      'div',
      { class: 'wl-row', role: 'button', tabIndex: 0 },
      c.sym,
      c.values,
      h('span', { class: 'wl-acts' }, h('button', { type: 'button', class: 'icon-btn sm', tip: t('watch.remove'), tabIndex: -1, data: { act: 'remove' } }, icon('x'))),
    );
    cells.set(el, c);
    menuTarget(el, (p) => {
      const it = itemOf.get(el) as RowItem;
      const several = picked.has(it.symbol) && picked.size > 1;
      return several
        ? { target: 'watchlist.rows', ids: picked.list(), title: t('watch.picked', { n: picked.size }) }
        : { target: 'watchlist.row', ids: [it.symbol], data: { symbol: it.symbol, section: it.section, column: look.columns[c.values.findIndex((v) => v.contains(p.el))]?.id }, title: it.display };
    });
    return el;
  };
  const drawRow = (it: RowItem, el = makeRow()): HTMLElement => {
    const c = cells.get(el) as Cells;
    itemOf.set(el, it);
    setText(c.code, it.display);
    c.logo.el.hidden = !look.logo;
    if (look.logo) c.logo.set(it.symbol, it.display, look.nameOf?.(it.symbol));
    Object.assign(el.dataset, { symbol: it.symbol, section: String(it.section) });
    el.classList.toggle('active', it.symbol === active.symbol());
    el.classList.toggle('picked', picked.has(it.symbol));
    look.finish?.(el, c.sym, it);
    write(c, it.symbol, quotes.get(it.symbol));
    return el;
  };

  const makeHead = (): HTMLElement => {
    const act = (command: string, nameOf: string, tip: string): HTMLElement => h('button', { type: 'button', class: 'icon-btn sm', tip: t(tip), data: { command } }, icon(nameOf));
    const el = h(
      'div',
      { class: 'wl-sec-header' },
      h('button', { type: 'button', class: 'wl-sec-toggle' }, h('span', { class: 'wl-sec-arrow' }), h('span', { class: 'wl-sec-name' }), h('span', { class: 'wl-sec-count' })),
      h('span', { class: 'wl-acts' }, act('watchlist.section.rename', 'pencil', 'watch.section.rename'), act('watchlist.section.delete', 'x', 'watch.section.delete')),
    );
    menuTarget(el, () => {
      const it = itemOf.get(el) as Extract<Item, { kind: 'head' }>;
      if (it.section < 0) return { target: 'watchlist.group', data: { group: it.key }, title: it.name };
      return { target: 'watchlist.section', ids: [String(it.section)], data: { section: it.section }, title: it.name };
    });
    return el;
  };
  const drawHead = (it: Extract<Item, { kind: 'head' }>, el = makeHead()): HTMLElement => {
    itemOf.set(el, it);
    el.dataset.section = String(it.section);
    const toggle = el.firstElementChild as HTMLElement;
    const [arrow, title, n] = Array.from(toggle.children);
    if (toggle.getAttribute('aria-expanded') !== String(!it.shut)) {
      toggle.setAttribute('aria-expanded', String(!it.shut));
      arrow.replaceChildren(icon(it.shut ? 'chevron-right' : 'chevron-down'));
    }
    setText(title, it.name);
    setText(n, String(it.count));
    el.classList.toggle('by-kind', it.section < 0);
    return el;
  };

  let onScreen = true;
  const rows = new Rows<Item>(scroll, {
    isHead: (it) => it.kind === 'head',
    draw: (it, old) => (it.kind === 'row' ? drawRow(it, old) : drawHead(it, old)),
    seen: (items) => onScreen && live.see(items.flatMap((it) => (it.kind === 'row' ? [it.symbol] : [])), watchlists.symbols()),
    empty: () => (watchlists.symbols().length > 0 ? null : h('div', { class: 'empty' }, t('watch.empty'))),
  });
  const redraw = (): void => rows.set(look.lines(watchlists.active(), look.cards ? { ...heights, row: 52 } : heights));

  scroll.addEventListener('click', (ev) => {
    const target = ev.target as Element;
    const line = target.closest('.wl-row, .wl-sec-header');
    const it = line && itemOf.get(line);
    if (!it) return;
    const { section } = it;
    if (it.kind === 'head') {
      const command = target.closest<HTMLElement>('[data-command]')?.dataset.command;
      if (command) commands.run(command, { section });
      else if (target.closest('.wl-sec-toggle')) commands.run('watchlist.section.toggle', { section, group: it.key });
    } else if (target.closest('[data-act="remove"]')) commands.run('watchlist.remove', { symbol: it.symbol });
    else if (target.closest('[data-act="note"]')) commands.run('note.edit', { symbol: it.symbol });
    else if (target.closest('[data-act="flag"]')) commands.run('watchlist.flag', { symbol: it.symbol });
    else if (!view.onClick?.(it, ev)) commands.run('watchlist.open', { symbol: it.symbol });
  });

  // The two clicks before it have closed and opened the section again.
  scroll.addEventListener('dblclick', (ev) => {
    const toggle = (ev.target as Element).closest('.wl-sec-toggle');
    const it = toggle && itemOf.get(toggle.parentElement as Element);
    if (it && it.section >= 0) commands.run('watchlist.section.rename', { section: it.section });
  });

  const view: WatchView = {
    rows,
    bar,
    onClick: null,
    redraw,
    resize(to) {
      host.style.setProperty('--wl-grid', to.grid);
      host.style.setProperty('--wl-min', `${to.min ?? 0}px`);
    },
    use(next) {
      const same = next.cards === look.cards && next.columns.map((c) => c.id).join() === look.columns.map((c) => c.id).join();
      look = next;
      if (!same) rows.forget();
      host.classList.toggle('wl-cards', look.cards);
      view.resize(look);
      host.style.setProperty('--wl-n', String(Math.max(1, look.columns.length - 1)));
      look.heads?.(cols);
      redraw();
    },
    focus(symbol) {
      rows.reveal(rows.items.findIndex((it) => it.key === symbol));
      rows.element(symbol)?.focus({ preventScroll: true });
    },
  };

  let open = '';
  const draw = (): void => {
    const w = watchlists.active();
    setText(name, w?.name || t('watch.unnamed'));
    host.classList.toggle('wl-fixed', isHotList(w?.id));
    if (w && w.id !== open) {
      open = w.id;
      picked.clear();
      live.stop();
      scroll.scrollTop = 0;
    } else {
      // Rows another device has removed
      const there = new Set(watchlists.symbols());
      picked.replace(picked.list().filter((s) => there.has(s)));
    }
    redraw();
  };
  draw();
  watchView.set(view);
  off.add(
    store.subscribe((s) => watchlists.active(s), draw),
    picked.events.on('changed', redraw),
    active.onChange(redraw),
    () => watchView.set(null),
    () => live.stop(),
    () => rows.destroy(),
  );
  off.listen(window, 'resize', redraw);
  // Wide columns scroll sideways, their heads and the names of the sections with them.
  off.listen(scroll, 'scroll', () => {
    if (cols.scrollLeft !== scroll.scrollLeft) cols.scrollLeft = scroll.scrollLeft;
    scroll.style.setProperty('--wl-x', `${scroll.scrollLeft}px`);
  });
  // The keys take the focus to a head that is out of sight.
  off.listen(cols, 'scroll', () => {
    if (cols.scrollLeft !== scroll.scrollLeft) scroll.scrollLeft = cols.scrollLeft;
  });
  return {
    shown(on) {
      onScreen = on;
      if (on) redraw();
      else live.stop();
    },
    destroy: () => off.dispose(),
  };
}

import { t } from '../../core/i18n';
import { h, setText } from '../../ui/dom';
import './later-messages';
import { count } from './model';
import { isFlagList, isHotList, labelOf, watchlists } from './service';

/** Beside the list there has to be this much room. */
const WIDTH = 190;

/** The other lists beside the open one, while rows are dragged: let go there, the rows are added, with Shift they go there. */
export interface Shelf {
  /** The list under a point, which is lit up; null for none */
  over(x: number, y: number, shift: boolean): string | null;
  remove(): void;
}

export function openShelf(panel: Element, symbols: readonly string[]): Shelf | null {
  const open = watchlists.active()?.id;
  const others = watchlists.all().filter((w) => w.id !== open);
  const r = panel.getBoundingClientRect();
  if (others.length === 0 || r.left < WIDTH + 20) return null;
  // Out of a colour or a list of the market nothing can go.
  const own = !isFlagList(open) && !isHotList(open);
  const foot = h('div', { class: 'wl-shelf-foot' });
  const rows = others.map((w) => {
    const has = new Set(w.sections.flatMap((s) => s.symbols.map((x) => x.symbol)));
    const there = symbols.every((s) => has.has(s));
    return h('div', { class: `wl-shelf-list${there ? ' has' : ''}`, data: { list: w.id } }, h('span', { class: 'wl-shelf-name' }, w.name || t('watch.unnamed')), h('span', { class: 'muted' }, there ? '✓' : String(count(w))));
  });
  const el = h('div', { class: 'wl-shelf', 'aria-hidden': 'true' }, h('div', { class: 'wl-shelf-head' }, symbols.length === 1 ? nameOf(symbols[0]) : t('watch.picked', { n: symbols.length })), h('div', { class: 'wl-shelf-lists' }, rows), foot);
  document.body.append(el);
  Object.assign(el.style, { width: `${WIDTH}px`, left: `${r.left - WIDTH - 8}px`, top: `${r.top + 8}px`, maxHeight: `${Math.max(120, r.height - 16)}px` });
  const say = (id: string | null, shift: boolean): void => setText(foot, !own ? t('watch.shelf.add') : t(shift ? 'watch.shelf.move' : id ? 'watch.shelf.add' : 'watch.shelf.shift'));
  say(null, false);
  return {
    over(x, y, shift) {
      const hit = document.elementsFromPoint(x, y).map((e) => e.closest<HTMLElement>('.wl-shelf-list')).find((e) => e !== null) ?? null;
      for (const row of rows) row.classList.toggle('on', row === hit);
      const id = hit?.dataset.list ?? null;
      say(id, own && shift);
      return id;
    },
    remove: () => el.remove(),
  };
}

const nameOf = (symbol: string): string => {
  const x = watchlists.active()?.sections.flatMap((s) => s.symbols).find((y) => y.symbol === symbol);
  return x ? labelOf(x) : symbol;
};

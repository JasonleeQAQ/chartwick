import { h, isPhone, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { pushOverlay } from '../../ui/overlay-open';
import { openPopover } from '../../ui/popover';
import './finder.css';
import { find, type FindItem } from './find-item';

export interface FinderOptions {
  title: string;
  placeholder: string;
  items: readonly FindItem[];
  /** Ids of those used last, the newest first */
  recent: readonly string[];
  recentTitle: string;
  /** What the text means as a whole; stands before what is found */
  typed(text: string): FindItem[];
  /** Said when there is nothing */
  none(text: string): string;
  hint: string;
  align?: 'start' | 'end';
}

let made = 0;

/** A list with a search box: typing narrows it down, the arrow keys go through it, Enter takes a line. On a phone it is a sheet. */
export function openFinder(anchor: HTMLElement, o: FinderOptions): void {
  const name = `find-${++made}`;
  const before = document.activeElement as HTMLElement | null;
  const list = h('div', { class: 'menu find-list', id: name, role: 'listbox', 'aria-label': o.title });
  const input = h('input', { class: 'field find-input', type: 'search', placeholder: o.placeholder, 'aria-label': o.placeholder, autocomplete: 'off', spellcheck: false, role: 'combobox', 'aria-expanded': 'true', 'aria-controls': name, 'aria-autocomplete': 'list', enterKeyHint: 'done' });
  input.setAttribute('autocapitalize', 'off');
  let rows: Array<{ el: HTMLElement; item: FindItem }> = [];
  let at = -1;

  const point = (to: number): void => {
    rows[at]?.el.classList.remove('active');
    rows[at]?.el.setAttribute('aria-selected', 'false');
    at = rows.length === 0 ? -1 : to;
    const el = rows[at]?.el;
    el?.classList.add('active');
    el?.setAttribute('aria-selected', 'true');
    el?.scrollIntoView({ block: 'nearest' });
    if (el) input.setAttribute('aria-activedescendant', el.id);
    else input.removeAttribute('aria-activedescendant');
  };
  const mark = (): void => rows.forEach(({ el, item }) => el.classList.toggle('checked', item.checked?.() ?? false));
  const take = (item: FindItem): void => {
    if (!item.stays) close();
    item.run();
    if (item.stays) mark();
  };
  const row = (item: FindItem, mixed: boolean): HTMLElement => {
    const el = h(
      'button',
      { type: 'button', class: 'menu-item find-row', id: `${name}-${rows.length}`, role: 'option', tabIndex: -1, 'aria-selected': 'false', data: { find: item.id }, on: { click: () => take(item) } },
      h('span', { class: 'menu-gutter' }, icon(item.icon ?? 'check', item.icon ? undefined : 'menu-check')),
      h('span', { class: 'menu-label' }, item.label),
      mixed && h('span', { class: 'menu-hint' }, item.group),
    );
    rows.push({ el, item });
    return el;
  };
  const draw = (): void => {
    const text = input.value.trim();
    rows = [];
    at = -1;
    list.scrollTop = 0;
    if (text) {
      const typed = o.typed(text);
      const found = find(o.items, text, o.recent);
      const all = [...typed, ...found.filter((x) => !typed.some((y) => y.id === x.id))];
      list.replaceChildren(...all.map((x) => row(x, true)), ...(all.length === 0 ? [h('p', { class: 'find-none' }, o.none(text))] : []));
      mark();
      return point(0);
    }
    const last = o.recent.flatMap((id) => o.items.find((x) => x.id === id) ?? []);
    const parts: Array<Node> = last.length > 0 ? [h('div', { class: 'menu-header' }, o.recentTitle), ...last.map((x) => row(x, true))] : [];
    let group = '';
    for (const x of o.items) {
      if (x.asked) continue;
      if (x.group !== group) parts.push(h('div', { class: 'menu-header' }, x.group));
      group = x.group;
      parts.push(row(x, false));
    }
    list.replaceChildren(...parts);
    mark();
    point(-1);
  };

  input.addEventListener('input', draw);
  input.addEventListener('keydown', (ev) => {
    // Enter and the arrows belong to the list of characters while Chinese is typed.
    if (ev.isComposing || ev.keyCode === 229) return;
    const n = rows.length;
    const to = ({ ArrowDown: at + 1 >= n ? 0 : at + 1, ArrowUp: at <= 0 ? n - 1 : at - 1, PageDown: Math.min(n - 1, at + 8), PageUp: Math.max(0, at - 8) } as Record<string, number>)[ev.key];
    if (to !== undefined) point(to);
    else if (ev.key === 'Enter') {
      if (rows[at]) take(rows[at].item);
    } else if (ev.key !== 'Tab') return;
    ev.preventDefault();
    ev.stopPropagation();
  });
  // A press on a line leaves the keyboard where it is.
  list.addEventListener('mousedown', (ev) => ev.preventDefault());

  const body = [h('div', { class: 'find-top' }, input), list, h('div', { class: 'find-hint' }, o.hint)];
  const closed = (): void => {
    if (before?.isConnected) before.focus({ preventScroll: true });
  };
  let close = (): void => undefined;
  if (isPhone()) close = openSheet(o.title, body, closed);
  else {
    const pop = openPopover(anchor, body, { label: o.title, className: 'menu-pop find-pop', align: o.align, onClose: closed });
    if (!pop) return;
    close = pop.close;
    draw();
    pop.reposition();
    input.focus({ preventScroll: true });
    return;
  }
  // No keyboard over the list before somebody wants to type.
  draw();
}

/** At the top of the screen: the keyboard comes from below, and the page does not get smaller by it. */
function openSheet(title: string, body: Node[], closed: () => void): () => void {
  const head = h('div', { class: 'menu-sheet-title' });
  setText(head, title);
  const panel = h('div', { class: 'menu-sheet find-sheet' }, head, body);
  const el = h('div', { class: 'backdrop sheet find-back' }, panel);
  const view = window.visualViewport;
  const fit = (): void => void (panel.style.maxHeight = `${Math.round((view?.height ?? window.innerHeight) * 0.92)}px`);
  let open = true;
  const close = (): void => {
    if (!open) return;
    open = false;
    pop();
    view?.removeEventListener('resize', fit);
    el.remove();
    closed();
  };
  document.body.append(el);
  const pop = pushOverlay({ el, dismiss: close, modal: true });
  view?.addEventListener('resize', fit);
  fit();
  el.addEventListener('click', (ev) => {
    if (ev.target === el) close();
  });
  return close;
}

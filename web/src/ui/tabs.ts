import { t } from '../core/i18n';
import { h } from './dom';
import { icon } from './icons';

/** As in ui.css */
const FADE = 32;

export interface TabItem {
  id: string;
  /** Text or i18n key */
  title: string;
  icon?: string;
}

export interface Tabs {
  el: HTMLElement;
  active(): string;
  /** Marks a tab as active without calling onSelect. */
  select(id: string): void;
  setItems(items: TabItem[]): void;
  setTitle(id: string, title: string): void;
}

export function createTabs(opts: {
  items: TabItem[];
  active: string;
  onSelect(id: string): void;
  className?: string;
  vertical?: boolean;
  /** Told whether there are more of them than there is room for, when that changes. */
  onCut?(cut: boolean): void;
}): Tabs {
  const el = h('div', {
    class: `tabs ${opts.vertical ? 'vertical' : ''} ${opts.className ?? ''}`,
    role: 'tablist',
    'aria-orientation': opts.vertical ? 'vertical' : 'horizontal',
  });
  let active = opts.active;
  const btns = new Map<string, HTMLButtonElement>();

  /** On a phone there may be more of them than the screen is wide. */
  const inView = (): void => {
    const b = btns.get(active);
    if (!b || el.scrollWidth <= el.clientWidth) return;
    const [all, one] = [el.getBoundingClientRect(), b.getBoundingClientRect()];
    // Clear of the end that fades out; the first and the last one stop at theirs.
    if (one.left < all.left + FADE) el.scrollLeft -= all.left + FADE - one.left;
    else if (one.right > all.right - FADE) el.scrollLeft += one.right - all.right + FADE;
  };
  /** An end behind which there are more fades out (ui.css). */
  const ends = (): void => {
    const before = el.scrollLeft > 1;
    const after = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    const cut = before && after ? 'both' : before ? 'start' : after ? 'end' : '';
    const was = el.dataset.cut ?? '';
    if (cut === was) return;
    if (cut) el.dataset.cut = cut;
    else delete el.dataset.cut;
    if (!cut !== !was) opts.onCut?.(cut !== '');
  };
  const sync = (): void => {
    for (const [id, b] of btns) {
      b.classList.toggle('active', id === active);
      b.setAttribute('aria-selected', String(id === active));
      b.tabIndex = id === active ? 0 : -1;
    }
    if (!opts.vertical) {
      requestAnimationFrame(() => {
        inView();
        ends();
      });
    }
  };
  const pick = (id: string): void => {
    active = id;
    sync();
    opts.onSelect(id);
  };
  const setItems = (items: TabItem[]): void => {
    btns.clear();
    el.replaceChildren(
      ...items.map((it) => {
        const b = h(
          'button',
          { type: 'button', class: 'tab', role: 'tab', data: { tab: it.id }, on: { click: () => pick(it.id) } },
          it.icon ? icon(it.icon) : null,
          h('span', { class: 'tab-title' }, t(it.title)),
        );
        btns.set(it.id, b);
        return b;
      }),
    );
    sync();
  };
  el.addEventListener('keydown', (ev) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[ev.key];
    if (!step) return;
    ev.preventDefault();
    const ids = Array.from(btns.keys());
    const next = ids[(ids.indexOf(active) + step + ids.length) % ids.length];
    pick(next);
    btns.get(next)?.focus();
  });
  setItems(opts.items);
  if (!opts.vertical) {
    el.addEventListener('scroll', ends, { passive: true });
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => {
      // What stands beside them grew: the one that is open must not go out of sight.
      inView();
      ends();
    }).observe(el);
  }
  return {
    el,
    active: () => active,
    select: (id) => {
      active = id;
      sync();
    },
    setItems,
    setTitle: (id, title) => {
      const span = btns.get(id)?.querySelector('.tab-title');
      if (span) span.textContent = t(title);
      if (!opts.vertical) requestAnimationFrame(ends);
    },
  };
}

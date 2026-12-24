import { commands } from '../../core/commands';
import { Disposer, type Unsub } from '../../core/events';
import { t } from '../../core/i18n';
import { h } from '../../ui/dom';
import { closeAllOverlays, isOverlayOpen } from '../../ui/overlay';
import { toast } from '../../ui/toast';
import { isArranged, ordering } from './display';
import type { Item } from './model';
import { placeAt, sectionAt } from './moves';
import { picked } from './picked';
import { isHotList, watchlists } from './service';
import { viewSettings } from './settings';
import { openShelf, type Shelf } from './shelf';
import type { WatchView } from './view';

/** A press that moves less is a click. */
const SLOP = 5;
/** A finger that rests this long may drag; one that moves earlier scrolls. */
const LIFT_MS = 300;
const EDGE = 40;

interface Press {
  id: number;
  touch: boolean;
  el: HTMLElement;
  item: Item;
  x: number;
  y: number;
  /** A finger has rested long enough */
  lifted: boolean;
  timer: number;
}

interface Carried {
  symbols: string[] | null;
  /** Heading of a carried section */
  head: Extract<Item, { kind: 'head' }> | null;
  ghost: HTMLElement;
  line: HTMLElement;
  /** The other lists, while rows are carried */
  shelf: Shelf | null;
}

/** Moves rows and whole sections with the mouse, or with a finger after a long press. */
export function dragging(v: WatchView): Unsub {
  const off = new Disposer();
  const { el } = v.rows;
  let press: Press | null = null;
  let carried: Carried | null = null;
  let at = { x: 0, y: 0, shift: false };
  let frame = 0;
  let marked: Element | null = null;

  /** The browser scrolls with a finger unless its first move is refused. On the window: an open menu keeps the event from the list. */
  const refuse = (ev: TouchEvent): void => {
    if (ev.cancelable) ev.preventDefault();
  };
  const end = (): void => {
    if (press) {
      window.clearTimeout(press.timer);
      window.removeEventListener('touchmove', refuse, true);
      press.el.classList.remove('lifted');
    }
    press = null;
    if (carried) {
      cancelAnimationFrame(frame);
      carried.ghost.remove();
      carried.line.remove();
      carried.shelf?.remove();
      marked?.classList.remove('drop-into');
      marked = null;
      document.documentElement.classList.remove('wl-dragging');
      // The click that ends the drag comes right after and must not open a row.
      window.setTimeout(() => window.removeEventListener('click', swallow, true), 50);
      carried = null;
    }
    v.rows.hold(null);
  };
  const swallow = (ev: Event): void => {
    ev.preventDefault();
    ev.stopImmediatePropagation();
  };

  const begin = (): void => {
    if (!press) return;
    const { item } = press;
    // The menu a long press has opened gives way to the finger that goes on.
    if (press.touch && isOverlayOpen()) closeAllOverlays();
    if (isArranged()) {
      end();
      toast({
        title: t('watch.arranged'),
        action: {
          label: t('watch.arranged.do'),
          run: () => {
            ordering.reset();
            viewSettings.set({ group: 'section' });
          },
        },
      });
      return;
    }
    let symbols: string[] | null = null;
    let name = '';
    if (item.kind === 'row') {
      if (!picked.has(item.symbol)) picked.clear();
      symbols = picked.size > 0 ? picked.list() : [item.symbol];
      name = symbols.length > 1 ? t('watch.picked', { n: symbols.length }) : item.display;
    } else name = item.name;
    const ghost = h('div', { class: 'wl-ghost' }, name);
    const line = h('div', { class: 'wl-drop', data: { stay: '' } });
    carried = { symbols, head: item.kind === 'head' ? item : null, ghost, line, shelf: symbols && openShelf(el.parentElement ?? el, symbols) };
    document.body.append(ghost);
    el.append(line);
    document.documentElement.classList.add('wl-dragging');
    window.addEventListener('click', swallow, true);
    v.rows.hold(press.el);
    try {
      el.setPointerCapture(press.id);
    } catch {
      // The finger was lifted at this very moment; `pointerup` follows.
    }
    scroll();
  };

  const target = (): { line?: number; into?: number; drop(): void } | null => {
    if (!carried) return null;
    const { shift } = at;
    const list = carried.shelf?.over(at.x, at.y, shift);
    if (list && carried.symbols) {
      const arg = { id: list, symbols: carried.symbols };
      return { drop: () => commands.run(shift && commands.enabled('watchlist.moveTo', arg) ? 'watchlist.moveTo' : 'watchlist.addTo', arg) };
    }
    const r = el.getBoundingClientRect();
    // Beside the list is no place: letting go there changes nothing.
    if (at.x < r.left - 30 || at.x > r.right + 30 || at.y < r.top - 60 || at.y > r.bottom + 60) return null;
    const y = v.rows.local(Math.max(r.top, Math.min(at.y, r.bottom - 1)));
    const { items, tops } = v.rows;
    const { symbols, head } = carried;
    if (symbols) {
      const p = placeAt(items, tops, y);
      return p && { line: p.line, into: p.into, drop: () => commands.run('watchlist.place', { symbols, place: p.place }) };
    }
    // Another device may have changed the list meanwhile: the section is the one of this name nearest to where it was.
    const [now] = items
      .filter((it) => it.kind === 'head' && it.name === head?.name)
      .sort((a, b) => Math.abs(a.section - (head?.section ?? 0)) - Math.abs(b.section - (head?.section ?? 0)));
    const p = now && sectionAt(items, tops, y);
    return p ? { line: p.line, drop: () => commands.run('watchlist.section.place', { section: now.section, to: p.to }) } : null;
  };

  const show = (): void => {
    if (!carried) return;
    carried.ghost.style.transform = `translate(${at.x + 12}px, ${at.y + (press?.touch ? -44 : 8)}px)`;
    const p = target();
    carried.ghost.classList.toggle('nowhere', !p);
    carried.line.hidden = p?.line === undefined || p.into !== undefined;
    if (p?.line !== undefined) carried.line.style.top = `${v.rows.tops[p.line]}px`;
    const into = p?.into === undefined ? null : (v.rows.element(`#${p.into}`) ?? null);
    if (into === marked) return;
    marked?.classList.remove('drop-into');
    into?.classList.add('drop-into');
    marked = into;
  };

  /** Near its edges the list scrolls, faster the nearer. */
  const scroll = (): void => {
    const r = el.getBoundingClientRect();
    const beside = at.x < r.left - 30;
    const over = beside ? 0 : at.y < r.top + EDGE ? at.y - r.top - EDGE : at.y > r.bottom - EDGE ? at.y - r.bottom + EDGE : 0;
    if (over !== 0) el.scrollTop += Math.max(-18, Math.min(18, over / 3));
    show();
    frame = requestAnimationFrame(scroll);
  };

  off.listen(el, 'pointerdown', (ev) => {
    if (press || ev.button !== 0) return end();
    const from = ev.target as HTMLElement;
    const line = from.closest<HTMLElement>('.wl-row, .wl-sec-header');
    if (!line || from.closest('.wl-acts, .wl-swipe, .wl-flag')) return;
    const item = v.rows.items.find((it) => it.key === (line.dataset.symbol ?? `#${line.dataset.section}`));
    if (!item || isHotList(watchlists.active()?.id)) return;
    const touch = ev.pointerType !== 'mouse';
    const p: Press = { id: ev.pointerId, touch, el: line, item, x: ev.clientX, y: ev.clientY, lifted: !touch, timer: 0 };
    if (touch) {
      p.timer = window.setTimeout(() => {
        p.lifted = true;
        window.addEventListener('touchmove', refuse, { capture: true, passive: false });
        line.classList.add('lifted');
      }, LIFT_MS);
    }
    press = p;
    at = { x: ev.clientX, y: ev.clientY, shift: ev.shiftKey };
  });
  off.listen(window, 'pointermove', (ev) => {
    if (!press || ev.pointerId !== press.id) return;
    at = { x: ev.clientX, y: ev.clientY, shift: ev.shiftKey };
    if (carried) return ev.preventDefault();
    if (Math.hypot(at.x - press.x, at.y - press.y) <= SLOP) return;
    if (press.lifted) begin();
    else end();
  });
  off.listen(window, 'pointerup', (ev) => {
    if (!press || ev.pointerId !== press.id) return;
    at = { x: ev.clientX, y: ev.clientY, shift: ev.shiftKey };
    const drop = target()?.drop;
    end();
    drop?.();
  });
  off.listen(window, 'pointercancel', (ev) => press?.id === ev.pointerId && end());
  // Says at the start of a touch that its moves may be refused; only then the browser waits for `refuse`.
  off.listen(el, 'touchmove', () => undefined, { passive: false });
  for (const type of ['keydown', 'keyup'] as const) off.listen(window, type, (ev) => ev.key === 'Shift' && (at = { ...at, shift: type === 'keydown' }), { capture: true });
  off.listen(window, 'keydown', (ev) => {
    if (ev.key !== 'Escape' || !carried) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    end();
  }, { capture: true });
  off.add(end);

  return () => off.dispose();
}

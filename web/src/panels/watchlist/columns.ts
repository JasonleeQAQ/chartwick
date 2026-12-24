import { Disposer } from '../../core/events';
import { h } from '../../ui/dom';
import { moveColumn, viewSettings, WIDTH, widthOf, type ColumnId } from './settings';

export type Resize = (id: ColumnId, w: number, done: boolean) => void;

/** The edge between two heads makes a column wider; a double click sets it back. */
export function dragEdge(grip: HTMLElement, id: ColumnId, resize: Resize): void {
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

/** A press that moves less is a click, which puts the rows in order. */
const SLOP = 5;

/** Where a column goes that is let go at `x`: how many of the others have their middle before it. */
export const slotAt = (middles: readonly number[], x: number): number => middles.filter((m) => m < x).length;

/** A head is dragged to another place among the columns. */
export function dragHead(head: HTMLElement, id: ColumnId): void {
  let moved = false;
  head.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0 || (ev.target as Element).closest('.wl-grip')) return;
    const bar = head.parentElement;
    if (!bar) return;
    moved = false;
    const line = h('span', { class: 'wl-col-line', 'aria-hidden': 'true' });
    const others = Array.from(bar.querySelectorAll<HTMLElement>('.wl-head')).filter((el) => el !== head && el.dataset.head !== 'symbol');
    const middles = others.map((el) => el.getBoundingClientRect()).map((r) => r.left + r.width / 2);
    let to = -1;
    const off = new Disposer();
    const end = (): void => {
      off.dispose();
      line.remove();
      head.classList.remove('moving');
      head.style.transform = '';
    };
    off.listen(window, 'pointermove', (e) => {
      if (e.pointerId !== ev.pointerId) return;
      const dx = e.clientX - ev.clientX;
      if (!moved && Math.abs(dx) <= SLOP) return;
      if (!moved) {
        moved = true;
        head.classList.add('moving');
        bar.append(line);
      }
      to = slotAt(middles, e.clientX);
      head.style.transform = `translateX(${dx}px)`;
      const next = others[to];
      const at = next ? next.offsetLeft - 4 : (others[to - 1]?.offsetLeft ?? 0) + (others[to - 1]?.offsetWidth ?? 0) + 4;
      line.style.left = `${at}px`;
    });
    off.listen(window, 'pointerup', (e) => {
      if (e.pointerId !== ev.pointerId) return;
      end();
      const { cols } = viewSettings.get();
      if (moved && to >= 0 && cols.indexOf(id) !== to) viewSettings.set({ cols: moveColumn(cols, id, to) });
    });
    off.listen(window, 'pointercancel', end);
    off.listen(window, 'keydown', (e) => {
      if (e.key !== 'Escape' || !moved) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      end();
    }, { capture: true });
  });
  // The click that ends a drag does not put the rows in order.
  head.addEventListener('click', (ev) => {
    if (!moved || ev.detail === 0) return;
    moved = false;
    ev.preventDefault();
    ev.stopImmediatePropagation();
  }, { capture: true });
}

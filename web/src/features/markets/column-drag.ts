import { h } from '../../ui/dom';
import type { ColumnId } from './model';

const SLOP = 6;

/** Moves a column by dragging its head with the mouse. A finger scrolls the table there and has the menu instead. */
export function dragColumns(grid: HTMLElement, now: () => readonly ColumnId[], set: (cols: ColumnId[]) => void): () => void {
  const mark = h('div', { class: 'mk-drop', hidden: true });
  let start: { x: number; id: ColumnId; on: boolean } | null = null;
  /** Before which column it would come; the number of columns for the end */
  let to = -1;

  const heads = (): HTMLElement[] => [...grid.querySelectorAll<HTMLElement>('.mk-head [data-col]:not(.mk-first)')];
  const stop = (): void => {
    start = null;
    to = -1;
    mark.hidden = true;
    grid.classList.remove('dragging');
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('keydown', key, true);
  };
  const move = (ev: PointerEvent): void => {
    if (!start) return;
    if (!start.on && Math.abs(ev.clientX - start.x) < SLOP) return;
    if (!start.on) {
      start.on = true;
      grid.classList.add('dragging');
      grid.append(mark);
    }
    const all = heads().map((el) => ({ id: el.dataset.col as ColumnId, r: el.getBoundingClientRect() }));
    const next = all.find(({ r }) => ev.clientX < r.left + r.width / 2);
    const last = all[all.length - 1];
    if (!last) return;
    to = next ? now().indexOf(next.id) : now().indexOf(last.id) + 1;
    const box = grid.getBoundingClientRect();
    mark.hidden = false;
    mark.style.left = `${(next ? next.r.left : last.r.right) - box.left + grid.scrollLeft - 1}px`;
    mark.style.top = `${grid.scrollTop}px`;
  };
  const up = (): void => {
    const { on, id } = start ?? { on: false, id: undefined };
    const at = to;
    stop();
    if (!on || !id || at < 0) return;
    // The click that ends the drag must not sort.
    window.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallow, true), 0);
    const cols = [...now()];
    const was = cols.indexOf(id);
    cols.splice(was, 1);
    cols.splice(at > was ? at - 1 : at, 0, id);
    if (cols.some((c, i) => c !== now()[i])) set(cols);
  };
  const swallow = (ev: Event): void => {
    ev.stopPropagation();
    ev.preventDefault();
  };
  const key = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Escape' || !start?.on) return;
    ev.preventDefault();
    ev.stopPropagation();
    stop();
  };
  const down = (ev: PointerEvent): void => {
    const id = (ev.target as Element).closest<HTMLElement>('.mk-head [data-col]:not(.mk-first)')?.dataset.col;
    if (!id || ev.button !== 0 || ev.pointerType !== 'mouse') return;
    start = { x: ev.clientX, id: id as ColumnId, on: false };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('keydown', key, true);
  };
  grid.addEventListener('pointerdown', down);
  return () => {
    stop();
    grid.removeEventListener('pointerdown', down);
  };
}

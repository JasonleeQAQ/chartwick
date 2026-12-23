import { h } from './dom';
import './ui.css';

/**
 * A draggable divider. `axis: 'x'` moves left and right. onDrag gets the distance
 * from the start of the drag in pixels, and whether Shift is held; a double click asks for the default size.
 */
export function createSplitter(opts: {
  axis: 'x' | 'y';
  className?: string;
  onStart?(): void;
  onDrag(delta: number, shift: boolean): void;
  onEnd?(): void;
  onReset?(shift: boolean): void;
}): HTMLElement {
  const { axis } = opts;
  const el = h('div', {
    class: `splitter splitter-${axis} ${opts.className ?? ''}`,
    role: 'separator',
    'aria-orientation': axis === 'x' ? 'vertical' : 'horizontal',
    tabIndex: 0,
  });
  let start: number | null = null;
  const pos = (ev: PointerEvent): number => (axis === 'x' ? ev.clientX : ev.clientY);
  el.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    start = pos(ev);
    el.setPointerCapture(ev.pointerId);
    el.classList.add('dragging');
    opts.onStart?.();
  });
  el.addEventListener('pointermove', (ev) => {
    if (start !== null) opts.onDrag(pos(ev) - start, ev.shiftKey);
  });
  const end = (): void => {
    if (start === null) return;
    start = null;
    el.classList.remove('dragging');
    opts.onEnd?.();
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  el.addEventListener('dblclick', (ev) => opts.onReset?.(ev.shiftKey));
  el.addEventListener('keydown', (ev) => {
    const step = { ArrowLeft: -16, ArrowUp: -16, ArrowRight: 16, ArrowDown: 16 }[ev.key];
    if (!step) return;
    ev.preventDefault();
    opts.onStart?.();
    opts.onDrag(step, ev.shiftKey);
    opts.onEnd?.();
  });
  return el;
}

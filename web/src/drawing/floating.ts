import { prefs } from '../core/store';
import { t } from '../core/i18n';
import { h, type Child } from '../ui/dom';
import { icon } from '../ui/icons';
import './drawing.css';

interface Place {
  /** Middle of the bar and its top edge, as fractions of the container */
  x: number;
  y: number;
}

/** A small bar over the charts that can be dragged by its grip; where it was left is remembered. */
export function floatingBar(o: { key: string; className: string; label: string; start: Place | (() => Place); container(): DOMRect | null }): { el: HTMLElement; fill(...items: Child[]): void; place(): void } {
  const grip = h('span', { class: 'float-grip', 'aria-hidden': 'true' }, icon('grip'));
  const body = h('div', { class: 'float-items' });
  const el = h('div', { class: `float-bar ${o.className}`, role: 'toolbar', 'aria-label': t(o.label), data: { overChart: '' } }, grip, body);

  const put = (at: Place): void => {
    const box = o.container();
    if (!box) return;
    const x = Math.max(4, Math.min(box.width - el.offsetWidth - 4, at.x * box.width - el.offsetWidth / 2));
    const y = Math.max(4, Math.min(box.height - el.offsetHeight - 4, at.y * box.height));
    el.style.left = `${Math.round(box.left + x)}px`;
    el.style.top = `${Math.round(box.top + y)}px`;
  };
  const place = (): void => put(prefs.get<Place>(o.key, typeof o.start === 'function' ? o.start() : o.start));

  grip.addEventListener('pointerdown', (ev) => {
    const box = o.container();
    if (!box || ev.button !== 0) return;
    ev.preventDefault();
    grip.setPointerCapture(ev.pointerId);
    const from = el.getBoundingClientRect();
    let at: Place | null = null;
    const move = (e: PointerEvent): void => {
      at = { x: (from.left + from.width / 2 + e.clientX - ev.clientX - box.left) / box.width, y: (from.top + e.clientY - ev.clientY - box.top) / box.height };
      put(at);
    };
    const up = (): void => {
      grip.removeEventListener('pointermove', move);
      if (at) prefs.set(o.key, at);
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('lostpointercapture', up, { once: true });
  });
  return { el, fill: (...items) => body.replaceChildren(...items.flat().filter((i): i is Node => i instanceof Node)), place };
}

export const barButton = (name: string, tip: string, click: (el: HTMLElement) => void, more: { keys?: string; on?: boolean; id?: string } = {}): HTMLElement => {
  const el = h('button', { type: 'button', class: `icon-btn${more.on ? ' active' : ''}`, tip: t(tip), tipKeys: more.keys, data: { bar: more.id ?? name } }, icon(name));
  el.addEventListener('click', () => click(el));
  return el;
};

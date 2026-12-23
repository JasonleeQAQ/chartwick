import { t } from '../core/i18n';
import { h } from './dom';
import { icon } from './icons';
import { keepClear } from './toast-place';
import './ui.css';

export interface ToastOptions {
  title: string;
  body?: string;
  note?: string;
  kind?: 'info' | 'error' | 'alert';
  /** Milliseconds; 0 keeps it until dismissed. */
  timeout?: number;
  onClick?(): void;
  /** Whether it is also listed under the bell, where it can be read later; errors are, unless this is false. */
  keep?: boolean;
  /** A button, like Undo */
  action?: { label: string; run(): void };
}

/** Filled by the list of notifications. `forget`: the user signs out. */
export const toastLog: { add: ((o: ToastOptions) => void) | null; forget: (() => void) | null } = { add: null, forget: null };

let stack: HTMLElement | null = null;
let place = (): void => undefined;

export function toast(o: ToastOptions): () => void {
  if (o.keep ?? o.kind === 'error') toastLog.add?.(o);
  if (!stack) {
    stack = h('div', { class: 'toast-stack', role: 'status', 'aria-live': 'polite' });
    place = keepClear(stack);
  }
  if (!stack.isConnected) document.body.appendChild(stack);
  const close = (): void => {
    window.clearTimeout(timer);
    el.remove();
    place();
  };
  const el = h(
    'div',
    { class: `toast ${o.kind ?? 'info'}${o.onClick ? ' clickable' : ''}` },
    h(
      'div',
      { class: 'toast-head' },
      h('strong', null, o.title),
      o.action
        ? h(
            'button',
            {
              type: 'button',
              class: 'btn sm toast-action',
              on: {
                click: () => {
                  close();
                  o.action?.run();
                },
              },
            },
            o.action.label,
          )
        : null,
      h(
        'button',
        {
          type: 'button',
          class: 'icon-btn sm',
          'aria-label': t('common.close'),
          on: {
            click: (ev) => {
              ev.stopPropagation();
              close();
            },
          },
        },
        icon('x'),
      ),
    ),
    o.body ? h('div', { class: 'toast-body' }, o.body) : null,
    o.note ? h('div', { class: 'toast-note' }, o.note) : null,
  );
  if (o.onClick) {
    el.addEventListener('click', () => {
      o.onClick?.();
      close();
    });
  }
  const ms = o.timeout ?? (o.kind === 'alert' ? 10_000 : 5000);
  const timer = ms > 0 ? window.setTimeout(close, ms) : 0;
  stack.appendChild(el);
  while (stack.children.length > 6) stack.firstElementChild?.remove();
  place();
  return close;
}

export function clearToasts(): void {
  stack?.replaceChildren();
  place();
  stack?.remove();
}

import { t } from '../core/i18n';
import { menuTarget, type MenuTargetFn } from './contextmenu';
import { h } from './dom';
import { icon } from './icons';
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
  action?: ToastAction;
  /** Several of them, under the text */
  actions?: ToastAction[];
  /** After it was closed by hand */
  onClose?(): void;
  /** What a right click or a long press on it is about */
  menu?: MenuTargetFn;
}

export interface ToastAction {
  label: string;
  run(): void;
}

/** Filled by the list of notifications. `forget`: the user signs out. */
export const toastLog: { add: ((o: ToastOptions) => void) | null; forget: (() => void) | null } = { add: null, forget: null };

/** What keeps messages off dialogs and panels; comes with app/later.ts. Until then they stand in their first corner. */
export const toastPlace: { keepClear: ((stack: HTMLElement) => () => void) | null } = { keepClear: null };

let stack: HTMLElement | null = null;
let placed: (() => void) | null = null;
const place = (): void => {
  if (stack) (placed ??= toastPlace.keepClear?.(stack) ?? null)?.();
};

export function toast(o: ToastOptions): () => void {
  if (o.keep ?? o.kind === 'error') toastLog.add?.(o);
  stack ??= h('div', { class: 'toast-stack', role: 'status', 'aria-live': 'polite' });
  if (!stack.isConnected) document.body.appendChild(stack);
  const close = (): void => {
    window.clearTimeout(timer);
    el.remove();
    place();
  };
  const act = (a: ToastAction): HTMLElement =>
    h(
      'button',
      {
        type: 'button',
        class: 'btn sm toast-action',
        on: {
          click: (ev) => {
            ev.stopPropagation();
            close();
            a.run();
          },
        },
      },
      a.label,
    );
  const el = h(
    'div',
    { class: `toast ${o.kind ?? 'info'}${o.onClick ? ' clickable' : ''}` },
    h(
      'div',
      { class: 'toast-head' },
      h('strong', null, o.title),
      o.action ? act(o.action) : null,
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
              o.onClose?.();
            },
          },
        },
        icon('x'),
      ),
    ),
    o.body ? h('div', { class: 'toast-body' }, o.body) : null,
    o.note ? h('div', { class: 'toast-note' }, o.note) : null,
    o.actions ? h('div', { class: 'toast-actions' }, o.actions.map(act)) : null,
  );
  if (o.onClick) {
    el.addEventListener('click', () => {
      o.onClick?.();
      close();
    });
  }
  if (o.menu) menuTarget(el, o.menu);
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

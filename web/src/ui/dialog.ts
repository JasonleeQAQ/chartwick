import '../core/messages';
import '../core/word-messages';
import { t } from '../core/i18n';
import { h, isPhone, type Child } from './dom';
import { focusables } from './focusables';
import { icon } from './icons';
import { pushOverlay } from './overlay-open';
import type { SettingsDialogOptions } from './settings-dialog';
import './ui.css';

export type { SettingsTab } from './settings-dialog';

export interface DialogOptions {
  title: string;
  body: Child;
  footer?: Child;
  className?: string;
  /** Small buttons in the title bar, before the close button. */
  headActions?: Child;
  /** Leave the chart visible behind it (settings with live preview). */
  clear?: boolean;
  /** Called once, however it closes. */
  onClose?(): void;
}

export interface DialogHandle {
  el: HTMLElement;
  close(): void;
}

/** A modal dialog: focus stays inside, Escape and a press outside close it, the title bar drags it. */
export function openDialog(o: DialogOptions): DialogHandle {
  const previous = document.activeElement as HTMLElement | null;
  const head = h(
    'div',
    { class: 'dialog-head' },
    h('span', { class: 'dialog-title' }, o.title),
    h(
      'div',
      { class: 'dialog-actions' },
      o.headActions,
      h(
        'button',
        { type: 'button', class: 'icon-btn', tip: t('common.close'), tipKeys: 'Escape', on: { click: () => close() } },
        icon('x'),
      ),
    ),
  );
  const el = h(
    'div',
    { class: `dialog ${o.className ?? ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': o.title, tabIndex: -1 },
    head,
    o.body,
    o.footer ? h('div', { class: 'dialog-foot' }, o.footer) : null,
  );
  const backdrop = h('div', { class: `backdrop${o.clear ? ' clear' : ''}` }, el);
  document.body.appendChild(backdrop);

  let open = true;
  const close = (): void => {
    if (!open) return;
    open = false;
    pop();
    backdrop.remove();
    previous?.focus?.({ preventScroll: true });
    o.onClose?.();
  };
  const pop = pushOverlay({ el: backdrop, dismiss: close, modal: true });
  let pressedOutside = false;
  backdrop.addEventListener('pointerdown', (ev) => (pressedOutside = ev.target === backdrop));
  backdrop.addEventListener('click', (ev) => {
    if (ev.target === backdrop && pressedOutside) close();
  });
  backdrop.addEventListener('keydown', (ev) => {
    // With no field chosen Enter is the main button, as everywhere.
    if (ev.key === 'Enter' && ev.target === el && !ev.repeat) el.querySelector<HTMLElement>('.dialog-foot .primary')?.click();
    if (ev.key !== 'Tab') return;
    const list = focusables(el);
    if (list.length === 0) return;
    const first = list[0];
    const last = list[list.length - 1];
    const at = document.activeElement;
    if (ev.shiftKey && (at === first || at === el)) {
      ev.preventDefault();
      last.focus();
    } else if (!ev.shiftKey && at === last) {
      ev.preventDefault();
      first.focus();
    }
  });
  makeDraggable(el, head);
  const auto = el.querySelector<HTMLElement>('[data-autofocus]');
  (auto ?? el).focus({ preventScroll: true });
  if (auto instanceof HTMLInputElement) auto.select();
  return { el, close };
}

function makeDraggable(el: HTMLElement, handle: HTMLElement): void {
  let from: { x: number; y: number; left: number; top: number } | null = null;
  handle.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0 || isPhone() || (ev.target as Element).closest('button, input')) return;
    const r = el.getBoundingClientRect();
    from = { x: ev.clientX, y: ev.clientY, left: r.left, top: r.top };
    handle.setPointerCapture(ev.pointerId);
  });
  handle.addEventListener('pointermove', (ev) => {
    if (!from) return;
    const left = Math.max(80 - el.offsetWidth, Math.min(window.innerWidth - 80, from.left + ev.clientX - from.x));
    const top = Math.max(0, Math.min(window.innerHeight - 40, from.top + ev.clientY - from.y));
    Object.assign(el.style, { position: 'fixed', margin: '0', left: `${left}px`, top: `${top}px` });
  });
  const end = (): void => void (from = null);
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
}

export const button = (
  label: string,
  run: () => void,
  kind: '' | 'primary' | 'danger' = '',
): HTMLButtonElement => h('button', { type: 'button', class: `btn ${kind}`, on: { click: run } }, label);

export function promptDialog(o: {
  title: string;
  label?: string;
  value?: string;
  placeholder?: string;
  confirm?: string;
  type?: string;
  /** Stands below the field. */
  more?: HTMLElement;
  /** Returns an error text to keep the dialog open. */
  validate?(v: string): string | null;
}): Promise<string | null> {
  return new Promise((resolve) => {
    let result: string | null = null;
    const input = h('input', {
      type: o.type ?? 'text',
      class: 'field text',
      value: o.value ?? '',
      placeholder: o.placeholder ?? '',
      maxLength: 80,
      required: true,
      data: { autofocus: '' },
    });
    const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
    const form = h(
      'form',
      {
        class: 'dialog-form',
        on: {
          submit: (ev) => {
            ev.preventDefault();
            const v = input.value.trim();
            if (!v) return;
            const problem = o.validate?.(v) ?? null;
            if (problem) {
              error.textContent = problem;
              error.hidden = false;
              return;
            }
            result = v;
            dlg.close();
          },
        },
      },
      h('div', { class: 'dialog-body' }, h('label', { class: 'stack-field' }, o.label ?? null, input), o.more ?? null, error),
      h(
        'div',
        { class: 'dialog-foot' },
        h('span', { class: 'spacer' }),
        button(t('common.cancel'), () => dlg.close()),
        h('button', { type: 'submit', class: 'btn primary' }, o.confirm ?? t('common.save')),
      ),
    );
    const dlg = openDialog({
      title: o.title,
      body: form,
      className: 'dialog-small',
      onClose: () => resolve(result),
    });
  });
}

export function confirmDialog(o: {
  title: string;
  message: string;
  confirm?: string;
  danger?: boolean;
}): Promise<boolean> {
  return new Promise((resolve) => {
    let result = false;
    const ok = button(
      o.confirm ?? t('common.confirm'),
      () => {
        result = true;
        dlg.close();
      },
      o.danger ? 'danger' : 'primary',
    );
    ok.dataset.autofocus = '';
    const dlg = openDialog({
      title: o.title,
      body: h('div', { class: 'dialog-body' }, o.message),
      footer: [h('span', { class: 'spacer' }), button(t('common.cancel'), () => dlg.close()), ok],
      className: 'dialog-small',
      onClose: () => resolve(result),
    });
  });
}

/** Tabbed settings, see ./settings-dialog. Forms and the colour picker are fetched with the first one, so they do not burden the first screen. */
export function settingsDialog(o: SettingsDialogOptions): { close(): void } {
  let dlg: DialogHandle | null = null;
  let closed = false;
  void import('./settings-dialog').then((m) => {
    if (!closed) dlg = m.openSettingsDialog(o);
  });
  return {
    close: () => {
      closed = true;
      dlg?.close();
    },
  };
}

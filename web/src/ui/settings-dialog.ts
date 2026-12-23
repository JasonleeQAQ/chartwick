import { deepEqual } from '../core/equal';
import { t } from '../core/i18n';
import { button, openDialog, type DialogHandle } from './dialog';
import { h, isPhone, type Child } from './dom';
import { buildForm, type Form } from './form';
import { openMenu, type MenuItem } from './menu';
import type { OptionSpec, Values } from './options';
import { createTabs } from './tabs';

export interface SettingsTab {
  id: string;
  title: string;
  icon?: string;
  specs: readonly OptionSpec[];
  /** Below the options, for what is no value of theirs */
  after?: HTMLElement;
}

export interface SettingsDialogOptions {
  title: string;
  tabs: SettingsTab[];
  values: Values;
  defaults: Values;
  tab?: string;
  /** Option to show first, on its tab */
  reveal?: string;
  className?: string;
  footerExtra?: Child;
  /** A line under the options of the first tab */
  note?(): string | undefined;
  /** A menu in place of the button that restores the defaults */
  defaultsMenu?(d: SettingsApi): MenuItem[];
  /** Runs once it is open; what it returns runs when it closes. */
  ready?(d: SettingsApi): void | (() => void);
  onChange?(v: Values): void;
  onOk?(v: Values): void;
}

export interface SettingsApi {
  el: HTMLElement;
  values(): Values;
  /** Like an edit of the user */
  set(v: Values): void;
  /** Asks again what is greyed out. */
  refresh(): void;
}

/**
 * Tabbed settings with OK / Cancel / Defaults. `onChange` runs after every edit, for a
 * live preview; Cancel calls it once more with the values the dialog started with.
 */
export function openSettingsDialog(o: SettingsDialogOptions): DialogHandle {
  let values = o.values;
  let accepted = false;
  let form: Form;
  const pane = h('div', { class: 'settings-pane' });
  const note = h('p', { class: 'settings-note' });
  const say = (): void => {
    note.textContent = o.note?.() ?? '';
    note.hidden = !note.textContent;
  };
  const show = (id: string): void => {
    const tab = o.tabs.find((x) => x.id === id) ?? o.tabs[0];
    form = buildForm(tab.specs, values, (v) => {
      values = v;
      o.onChange?.(v);
    });
    say();
    pane.replaceChildren(form.el, ...(tab.after ? [tab.after] : []), ...(o.note && tab === o.tabs[0] ? [note] : []));
    pane.scrollTop = 0;
  };
  const first = o.tabs.some((x) => x.id === o.tab) ? (o.tab as string) : o.tabs[0].id;
  const tabs =
    o.tabs.length > 1
      ? createTabs({ items: o.tabs, active: first, vertical: !isPhone(), className: 'settings-tabs', onSelect: show })
      : null;
  show(first);

  const put = (v: Values): void => {
    values = v;
    form.set(v);
    o.onChange?.(v);
  };
  const reset: HTMLButtonElement = o.defaultsMenu
    ? button(t('common.defaults'), () => openMenu(reset, o.defaultsMenu?.(api) ?? []))
    : button(t('common.defaults'), () => put(o.defaults));
  let off: void | (() => void);
  const accept = (): void => {
    accepted = true;
    dlg.close();
    o.onOk?.(values);
  };
  const dlg = openDialog({
    title: o.title,
    clear: Boolean(o.onChange),
    className: `settings-dialog ${tabs ? '' : 'single'} ${o.className ?? ''}`,
    body: h('div', { class: 'settings-body' }, tabs?.el, pane),
    footer: [
      reset,
      o.footerExtra,
      h('span', { class: 'spacer' }),
      button(t('common.cancel'), () => dlg.close()),
      button(t('common.ok'), accept, 'primary'),
    ],
    onClose: () => {
      off?.();
      if (!accepted && !deepEqual(values, o.values)) o.onChange?.(o.values);
    },
  });
  const api: SettingsApi = { el: dlg.el, values: () => values, set: put, refresh: () => (form.refresh(), say()) };
  off = o.ready?.(api);
  if (o.reveal) form!.reveal(o.reveal);
  dlg.el.addEventListener('keydown', (ev) => {
    const el = ev.target as HTMLElement;
    if (ev.key === 'Enter' && el.matches('input:not([type=checkbox])')) {
      ev.preventDefault();
      el.blur();
      accept();
    }
  });
  return dlg;
}

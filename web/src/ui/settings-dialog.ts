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
  /** Small buttons in the title bar */
  headActions?: Child;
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
  /** The open tab */
  tab(): string;
  /** Without OK */
  close(): void;
}

/** Tabs and the options of the open one: what a settings dialog and a settings panel have in common. */
export interface SettingsView {
  /** Null with one tab only */
  tabs: HTMLElement | null;
  pane: HTMLElement;
  values(): Values;
  /** Like an edit of the user */
  put(v: Values): void;
  /** Shows other values without telling anyone. */
  show(v: Values): void;
  refresh(): void;
  reveal(key: string): void;
  /** The open tab */
  tab(): string;
}

export function settingsView(o: Pick<SettingsDialogOptions, 'tabs' | 'values' | 'tab' | 'note' | 'onChange'>, vertical: boolean): SettingsView {
  let { values } = o;
  let form: Form;
  let open = o.tabs.some((x) => x.id === o.tab) ? (o.tab as string) : o.tabs[0].id;
  const pane = h('div', { class: 'settings-pane' });
  const note = h('p', { class: 'settings-note' });
  const say = (): void => {
    note.textContent = o.note?.() ?? '';
    note.hidden = !note.textContent;
  };
  const select = (id: string): void => {
    const tab = o.tabs.find((x) => x.id === id) ?? o.tabs[0];
    open = tab.id;
    pane.dataset.tab = open;
    form = buildForm(tab.specs, values, (v) => {
      values = v;
      o.onChange?.(v);
    });
    say();
    pane.replaceChildren(form.el, ...(tab.after ? [tab.after] : []), ...(o.note && tab === o.tabs[0] ? [note] : []));
    pane.scrollTop = 0;
  };
  const tabs = o.tabs.length > 1 ? createTabs({ items: o.tabs, active: open, vertical, className: 'settings-tabs', onSelect: select }) : null;
  select(open);
  const show = (v: Values): void => {
    values = v;
    form.set(v);
  };
  return {
    tabs: tabs?.el ?? null,
    pane,
    values: () => values,
    show,
    put: (v) => {
      show(v);
      o.onChange?.(v);
    },
    refresh: () => (form.refresh(), say()),
    reveal: (key) => form.reveal(key),
    tab: () => open,
  };
}

/**
 * Tabbed settings with OK / Cancel / Defaults. `onChange` runs after every edit, for a
 * live preview; Cancel calls it once more with the values the dialog started with.
 */
export function openSettingsDialog(o: SettingsDialogOptions): DialogHandle {
  let accepted = false;
  const view = settingsView(o, !isPhone());
  const reset: HTMLButtonElement = o.defaultsMenu
    ? button(t('common.defaults'), () => openMenu(reset, o.defaultsMenu?.(api) ?? []))
    : button(t('common.defaults'), () => view.put(o.defaults));
  let off: void | (() => void);
  const accept = (): void => {
    accepted = true;
    dlg.close();
    o.onOk?.(view.values());
  };
  const dlg = openDialog({
    title: o.title,
    clear: Boolean(o.onChange),
    headActions: o.headActions,
    className: `settings-dialog ${view.tabs ? '' : 'single'} ${o.className ?? ''}`,
    body: h('div', { class: 'settings-body' }, view.tabs, view.pane),
    footer: [
      reset,
      o.footerExtra,
      h('span', { class: 'spacer' }),
      button(t('common.cancel'), () => dlg.close()),
      button(t('common.ok'), accept, 'primary'),
    ],
    onClose: () => {
      off?.();
      if (!accepted && !deepEqual(view.values(), o.values)) o.onChange?.(o.values);
    },
  });
  const api: SettingsApi = { el: dlg.el, values: view.values, set: view.put, refresh: view.refresh, tab: view.tab, close: dlg.close };
  off = o.ready?.(api);
  if (o.reveal) view.reveal(o.reveal);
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

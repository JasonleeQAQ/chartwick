import type { ChartController } from '../chart/controller';
import { charts } from '../chart/host';
import type { IndicatorInstance } from '../chart/state';
import { deepEqual } from '../core/equal';
import type { Unsub } from '../core/events';
import { t } from '../core/i18n';
import { debounce } from '../core/scheduler';
import { workspace } from '../layout/workspace';
import type { PanelInstance } from '../panels/registry';
import { menuTarget } from '../ui/contextmenu';
import { button } from '../ui/dialog';
import { h, isTouch } from '../ui/dom';
import { icon } from '../ui/icons';
import { openMenu } from '../ui/menu';
import type { Values } from '../ui/options';
import { settingsView, type SettingsApi, type SettingsView } from '../ui/settings-dialog';
import { leave, serve, setDocked, type Wanted } from './docked';
import { SETTINGS_PANEL } from './docked-panel';
import { indicatorsOf, type IndicatorManager } from './manager';
import type { IndicatorForm } from './native/settings';
import './pin-icons';
import { openIndicatorSettings } from './settings';
import { indicatorForm } from './settings-form';

interface Open {
  c: ChartController;
  m: IndicatorManager;
  key: string;
  /** All changes until another indicator is chosen or the panel goes are one step. */
  put(i: IndicatorInstance): void;
  form: IndicatorForm;
  view: SettingsView;
  /** What the form shows, to notice a change that was made elsewhere */
  inst: IndicatorInstance;
  /** What the form was made for: with other inputs or curves it has other options. */
  shape: string;
}

/** The settings of the indicator that is chosen on the chart. Every change is drawn at once. */
export function createSettingsPanel(host: HTMLElement): PanelInstance {
  const name = h('span', { class: 'dock-name' });
  /** The name is a menu of all that are on the chart. */
  const title = h('button', { type: 'button', class: 'panel-title', 'aria-haspopup': 'menu', on: { click: () => which() } }, name, icon('chevron-down'));
  const body = h('div', { class: 'settings-body' });
  const defaults = button(t('common.defaults'), () => {
    if (now) openMenu(defaults, now.form.defaultsMenu?.(api) ?? [{ label: 'common.defaults', icon: 'refresh', run: () => now && api.set(now.form.defaults) }]);
  });
  const foot = h('div', { class: 'dialog-foot' }, defaults);
  host.classList.add('dock-settings');
  host.append(
    h(
      'div',
      { class: 'panel-head' },
      title,
      h('span', { class: 'spacer' }),
      h('button', { type: 'button', class: 'icon-btn', tip: t('ind.undock'), data: { settings: 'undock' }, on: { click: () => undock() } }, icon('unpin')),
      h('button', { type: 'button', class: 'icon-btn', tip: t('common.close'), on: { click: leave } }, icon('x')),
    ),
    body,
    foot,
  );

  let chart: ChartController | null = null;
  let now: Open | null = null;
  let off: Unsub[] = [];

  const shapeOf = (c: ChartController, m: IndicatorManager, key: string): string => {
    const raw = m.raw(key);
    return JSON.stringify([c.tf, m.paneOf(key), m.list().map((i) => i.key), raw?.inputs.map((i) => i.id), raw?.plots.map((p) => p.index)]);
  };
  const drawing = (wait: number) =>
    debounce((o: Open, v: Values) => {
      o.inst = o.form.build(v);
      o.put(o.inst);
    }, wait);
  let draw = drawing(0);
  const api: SettingsApi = {
    el: host,
    values: () => now?.view.values() ?? {},
    set: (v) => now?.view.put(v),
    refresh: () => now?.view.refresh(),
    tab: () => now?.view.tab() ?? '',
    close: leave,
  };

  const which = (): void => {
    const m = chart && indicatorsOf(chart);
    if (m) openMenu(title, m.list().map((i) => ({ label: m.label(i.key), checked: i.key === now?.key, run: () => m.select(i.key) })));
  };

  let choice = '';
  /** Nothing chosen: what there is to choose from */
  const none = (): void => {
    draw.flush();
    const m = chart && indicatorsOf(chart);
    const list = m?.list() ?? [];
    const names = list.map((i) => `${i.key} ${m?.label(i.key)}`).join();
    // A button that is being pressed stays.
    if (!now && names === choice && body.childElementCount > 0) return;
    now = null;
    choice = names;
    name.textContent = t('panel.indicator');
    title.disabled = list.length === 0;
    foot.hidden = true;
    body.replaceChildren(
      h(
        'div',
        { class: 'settings-pane' },
        h('p', { class: 'settings-note' }, t(list.length > 0 ? 'ind.dock.none' : 'ind.dock.empty')),
        list.map((i) => h('button', { type: 'button', class: 'btn', data: { choose: i.key }, on: { click: () => m?.select(i.key) } }, m?.label(i.key) ?? i.id)),
      ),
    );
  };

  const show = (c: ChartController, m: IndicatorManager, key: string, tab?: string, values?: Values): void => {
    draw.flush();
    const inst = m.get(key);
    const form = inst && indicatorForm(c, m, key);
    if (!inst || !form) return none();
    draw = drawing(form.wait);
    const same = now?.key === key && now.m === m ? now : null;
    // The field one is in stays the one, also when the options around it are others now.
    const focus = same && (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.dock-settings .form-row')?.dataset.key;
    const scroll = same?.view.pane.scrollTop ?? 0;
    const view = settingsView({ tabs: form.tabs, values: form.values, tab: tab ?? now?.view.tab(), note: form.note, onChange: (v) => now?.view === view && draw(now, v) }, false);
    now = { c, m, key, form, view, inst, put: same?.put ?? m.session(key), shape: shapeOf(c, m, key) };
    name.textContent = m.label(key);
    title.disabled = false;
    foot.hidden = false;
    body.replaceChildren(...(view.tabs ? [view.tabs] : []), view.pane);
    view.pane.scrollTop = scroll;
    if (focus) view.pane.querySelector<HTMLElement>(`.form-row[data-key="${CSS.escape(focus)}"] :is(input, select, button)`)?.focus({ preventScroll: true });
    if (values && !deepEqual(values, form.values)) view.put(values);
  };

  /** The indicators of the chart changed, by this panel or by anything else. */
  const changed = (): void => {
    if (!now) return none();
    const { c, m, key } = now;
    const inst = m.get(key);
    if (!inst) {
      draw.cancel();
      return none();
    }
    if (!deepEqual(inst, now.inst)) {
      // Undone, or changed in a menu: that counts, not what was typed a moment ago.
      draw.cancel();
      show(c, m, key);
    } else if (shapeOf(c, m, key) !== now.shape) show(c, m, key);
    else {
      name.textContent = m.label(key);
      now.view.refresh();
    }
  };

  const follow = (c: ChartController | null): void => {
    if (c === chart) return;
    off.forEach((f) => f());
    off = [];
    chart = c;
    const m = c && indicatorsOf(c);
    if (c && m) {
      off = [
        m.events.on('changed', changed),
        m.events.on('selected', () => {
          // A click beside everything chooses nothing: one looks at the chart while trying values.
          if (m.selection && m.selection !== now?.key) show(c, m, m.selection);
        }),
      ];
    }
    if (c && m?.selection) show(c, m, m.selection);
    else none();
  };

  const take = ({ c, key, tab, reveal, values }: Wanted): void => {
    const m = indicatorsOf(c);
    if (!m) return;
    follow(c);
    if (now?.key !== key || tab || values) show(c, m, key, tab, values);
    // It is marked on the chart, so that one sees whose settings these are.
    m.select(key);
    if (reveal) return now?.view.reveal(reveal);
    if (isTouch()) return;
    const first = body.querySelector<HTMLInputElement>('input[type=number]');
    first?.focus({ preventScroll: true });
    first?.select();
  };

  const undock = (): void => {
    draw.flush();
    const was = now;
    const tab = was?.view.tab();
    setDocked(false);
    if (was) void openIndicatorSettings(was.c, was.key, tab);
  };

  // The menu of the indicator itself, without the entry that leads here.
  menuTarget(host, () => (now ? { target: 'legend.indicator', chart: now.c, pane: now.m.paneOf(now.key), ids: [now.key], data: SETTINGS_PANEL, title: now.m.label(now.key) } : 'none'));
  follow(charts.active());
  const stop = [serve(take), workspace.events.on('active', () => follow(charts.active()))];
  return {
    shown: (on) => {
      draw.flush();
      // What is changed after the panel was away is a step of its own.
      if (!on && now) now.put = now.m.session(now.key);
    },
    destroy: () => {
      draw.flush();
      [...stop, ...off].forEach((f) => f());
    },
  };
}

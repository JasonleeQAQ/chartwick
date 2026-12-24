import type { ChartController } from '../chart/controller';
import type { IndicatorInstance } from '../chart/state';
import { t } from '../core/i18n';
import { debounce } from '../core/scheduler';
import { settingsDialog } from '../ui/dialog';
import { h, isPhone, isTouch } from '../ui/dom';
import { icon } from '../ui/icons';
import type { Values } from '../ui/options';
import type { SettingsApi } from '../ui/settings-dialog';
import { setDocked, showDocked } from './docked';
import { isDocked } from './docked-panel';
import * as edits from './edits';
import { lacksLibraryNames, loadLibraryNames, settingName } from './library-names';
import { indicatorsOf } from './manager';
import { pickOnChart } from './pick';
import './pin-icons';
import { indicatorForm } from './settings-form';
import './settings-messages';
import { isPoint } from './sources';

/** Opens the settings where the user wants them: in the panel at the right, or in a dialog with OK and Cancel. */
export async function openIndicatorSettings(c: ChartController, key: string, tab?: string, reveal?: string): Promise<void> {
  if (isDocked()) return showDocked({ c, key, tab, reveal });
  if (lacksLibraryNames()) await loadLibraryNames();
  const m = indicatorsOf(c);
  const inst = m?.get(key);
  let dlg: SettingsApi | null = null;
  const aside = (away: boolean): void => {
    const backdrop = dlg?.el.parentElement;
    if (backdrop) backdrop.hidden = away;
    if (!away) dlg?.el.focus({ preventScroll: true });
  };
  const form = m && indicatorForm(c, m, key, aside);
  if (!m || !inst || !form) return;
  const start = form.values;
  const put = (i: IndicatorInstance): void => m.apply(m.list().map((x) => (x.key === key ? i : x)));
  const preview = debounce((v: Values) => put(form.build(v)), form.wait);
  /** What was tried so far goes along, so that it is one step with what follows. */
  const dock = (): void => {
    if (!dlg) return;
    const [values, open] = [dlg.values(), dlg.tab()];
    dlg.close();
    setDocked(true);
    showDocked({ c, key, tab: open, values });
  };
  settingsDialog({
    title: m.title(key),
    className: form.className,
    headActions: isPhone() ? undefined : h('button', { type: 'button', class: 'icon-btn', tip: t('ind.dock'), data: { settings: 'dock' }, on: { click: dock } }, icon('pin')),
    tabs: form.tabs,
    tab,
    reveal,
    note: form.note,
    values: start,
    defaults: form.defaults,
    defaultsMenu: form.defaultsMenu,
    ready: (d) => {
      dlg = d;
      // The length is what is changed most: it can be typed at once.
      if (form.className && !isTouch() && document.activeElement === d.el) {
        const first = d.el.querySelector<HTMLInputElement>('.settings-pane input[type=number]');
        first?.focus({ preventScroll: true });
        first?.select();
      }
      return m.events.on('changed', d.refresh);
    },
    onChange: (v) => {
      if (v !== start) return preview(v);
      preview.cancel();
      put(inst);
    },
    onOk: (v) => {
      preview.cancel();
      // The preview is no step of its own: back to the start, then all at once.
      put(inst);
      m.edit(`${t('ind.settings')}: ${m.title(key)}`, (l) => l.map((x) => (x.key === key ? form.build(v) : x)));
    },
  });
}

/** Asks for the inputs a script wants to be asked for, by clicks on the chart where they are times and prices; `points`: for all of these again. */
export async function askInputs(c: ChartController, key: string, points = false): Promise<void> {
  const m = indicatorsOf(c);
  const want = m?.raw(key)?.inputs.filter((s) => (points ? isPoint(s) : s.confirm)) ?? [];
  if (!m || want.length === 0) return;
  if (lacksLibraryNames()) await loadLibraryNames();
  const got: Record<string, unknown> = {};
  for (let i = 0; i < want.length; i++) {
    const s = want[i];
    if (s.type !== 'time' && s.type !== 'price') continue;
    if (s.id in got) continue;
    const at = await pickOnChart(c, t(s.type === 'time' ? 'ind.pick.time' : 'ind.pick.price', { name: settingName(m.get(key)?.id, s.title) }));
    if (!at) break;
    const read = (x: typeof s): unknown => (x.type === 'time' ? at.time * 1000 : at.price);
    got[s.id] = read(s);
    // A time and a price of one line are one point.
    const pair = want.find((x) => s.inline && x.inline === s.inline && x.type !== s.type && (x.type === 'time' || x.type === 'price'));
    if (pair) got[pair.id] = read(pair);
  }
  if (Object.keys(got).length > 0) edits.setInputs(m, key, { ...m.get(key)?.inputs, ...got });
  if (want.some((s) => s.type !== 'time' && s.type !== 'price')) await openIndicatorSettings(c, key, 'inputs');
}

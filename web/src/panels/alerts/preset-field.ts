import { t } from '../../core/i18n';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { field } from './controls';
import { openPresets, type PresetHost } from './preset-commands';
import './preset-messages';
import { presets } from './presets';

/** The preset an alert is made from, on top of the editor. */
export function presetField(host: PresetHost): HTMLElement {
  const now = presets.get(host.chosen());
  const pick: HTMLElement = h(
    'button',
    { type: 'button', class: 'btn alert-preset', 'aria-haspopup': 'menu', 'aria-label': t('alert.preset'), tip: now ? undefined : t('alert.preset.save.hint'), data: { f: 'preset' }, on: { click: () => openPresets(pick, host) } },
    h('span', null, now?.data.name ?? t(presets.list().length > 0 ? 'alert.preset.none' : 'alert.preset.save')),
    icon('chevron-down'),
  );
  menuTarget(pick, () => ({ target: 'alert.preset', data: { host, id: now?.id }, title: now?.data.name ?? t('alert.presets') }));
  return field(t('alert.preset'), pick);
}

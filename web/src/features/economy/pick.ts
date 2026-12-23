import { t } from '../../core/i18n';
import { h } from '../../ui/dom';
import { nameOf } from './look';
import { GROUPS, REGIONS } from './model';
import { CONTINENTS } from './places';

/** A field with all countries by continent. The browser's own list can be typed into and fits a phone. */
export function pickCountry(o: { label: string; chosen: string; disabled?: boolean; pick(code: string): void }): HTMLSelectElement {
  const option = (code: string): HTMLElement => h('option', { value: code }, nameOf(code));
  const byName = (codes: readonly string[]): string[] => [...codes].sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  const el: HTMLSelectElement = h(
    'select',
    { class: 'field ec-pick', 'aria-label': o.label, disabled: o.disabled === true, on: { change: () => el.value && o.pick(el.value) } },
    o.chosen === '' ? h('option', { value: '' }, `+ ${o.label}`) : null,
    h('optgroup', { label: t('ec.country.groups') }, GROUPS.map(option)),
    REGIONS.map((c) => h('optgroup', { label: t(`ec.region.${c}`) }, byName(CONTINENTS[c].split(' ')).map(option))),
  );
  el.value = o.chosen;
  return el;
}

import { t } from '../../core/i18n';
import { h } from '../../ui/dom';
import type { Financials } from './api';
import { detailSettings, type DetailSettings } from './settings';
import './statement-messages';

/** Chips of which one is on, for a setting of the details */
export const choice = <K extends 'reports' | 'dividends' | 'sheet'>(key: K, all: ReadonlyArray<DetailSettings[K]>, now: DetailSettings[K]): HTMLElement => {
  const el = h(
    'div',
    { class: 'dt-chips', role: 'group', data: { of: key } },
    all.map((m) => h('button', { type: 'button', class: `dt-chip${m === now ? ' on' : ''}`, 'aria-pressed': String(m === now), data: { mode: m }, on: { click: () => detailSettings.set({ [key]: m }) } }, t(`det.by.${m}`))),
  );
  // On a phone the row is wider than the screen.
  requestAnimationFrame(() => {
    const on = el.querySelector<HTMLElement>('.on');
    if (on) el.scrollLeft += on.getBoundingClientRect().right - el.getBoundingClientRect().right;
  });
  return el;
};

/** Which splits the earnings a share were brought over, or that nobody told of any */
export function splitNote(f: Pick<Financials, 'splits' | 'splitsUnknown'>): HTMLElement | false {
  const list = (f.splits ?? []).map((s) => t('det.splits.one', s)).join(', ');
  const text = f.splitsUnknown ? t('det.splits.unknown') : list && t('det.splits', { list });
  return text !== '' && h('div', { class: 'dt-note' }, text);
}

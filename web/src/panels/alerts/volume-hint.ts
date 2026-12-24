import { t } from '../../core/i18n';
import type { AlertCondition, AlertOperand, AlertTrigger } from '../../net/types';
import { h } from '../../ui/dom';
import './again-messages';
import { isPrint, printInputs } from './footprint';

/** Begins at zero with each bar and only grows: the volume, or what was bought or sold of it. */
const growsInBar = (o: AlertOperand): boolean => (o.type === 'plot' && o.plotTitle === 'Volume') || (isPrint(o) && ['bought', 'sold'].includes(printInputs(o).figure));

/** Will the first trade of a bar fire it because the bar before was above the number? Not where only whole bars are looked at. */
export const crossesAtOpen = (c: AlertCondition, trigger: AlertTrigger): boolean =>
  growsInBar(c.left) && (c.op === 'crossing' || c.op === 'crossing_down') && c.right?.type === 'value' && (c.right.value ?? 0) > 0 && trigger !== 'once_per_bar_close';

export const volumeHint = (name: string, use: () => void): HTMLElement =>
  h(
    'div',
    { class: 'alert-line', data: { hint: 'volume' } },
    h('span', { class: 'muted' }, t('alert.volume')),
    h('button', { type: 'button', class: 'btn sm', data: { f: name }, on: { click: use } }, t('alert.volume.use')),
  );

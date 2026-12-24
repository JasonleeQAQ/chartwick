import { t } from '../../core/i18n';
import type { AlertNotify } from '../../net/types';
import { h } from '../../ui/dom';
import './again-messages';
import { check, field } from './controls';
import { standsAlone, type Draft } from './draft';
import { eventOf } from './event';
import { isMoving, momentOf } from './format';

/** Can it stay on after it fired "once" in a quiet time? As `staysOn` in server/internal/alerts/again.go. */
export function canStay(d: Pick<Draft, 'conditions' | 'trigger'>): boolean {
  const [c] = d.conditions;
  return d.trigger === 'once' && momentOf(d) === null && eventOf(d) === null && !standsAlone(c.left) && c.left.type !== 'report' && c.right?.drawing?.shape !== 'plan';
}

const LASTS = ['greater', 'less', 'inside', 'outside'];

/** What becomes of an alert that fires in a quiet time, where there are any and it does not make noise then too. */
export function againField(d: Draft, quietTimes: boolean, change: (n: AlertNotify) => void): HTMLElement | null {
  const n = d.notify;
  if (!canStay(d) || n.loud || (!quietTimes && !n.again)) return null;
  const lasts = d.conditions.every((c) => LASTS.includes(c.op) || isMoving(c.op));
  return field(
    '',
    h('div', { class: 'alert-line' }, check('again', t('alert.again'), n.again === true, (on) => change({ ...n, again: on || undefined }))),
    h('div', { class: 'alert-line muted', data: { hint: 'again' } }, t(!n.again ? 'alert.again.off' : lasts ? 'alert.again.holds' : 'alert.again.cross')),
  );
}

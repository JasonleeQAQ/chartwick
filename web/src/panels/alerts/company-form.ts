import { t } from '../../core/i18n';
import { familyOf, isFundamental } from '../../features/markets/fundamental';
import { periodChoices, periodName } from '../../features/markets/fundamental-view';
import type { AlertCondition, AlertOperand } from '../../net/types';
import { h } from '../../ui/dom';
import { figureGroups, ofField, settleCompany, toField, unitOf } from './company';
import { numberField, plain, select } from './controls';

type Change = (c: AlertCondition, quiet?: boolean) => void;

/** Which figure of the company, and of which period: another one is another number. */
export function companyWhat(c: AlertCondition, name: string, change: Change): HTMLElement {
  const o = c.left;
  const id = o.figure ?? '';
  const set = (figure: string): void => change(settleCompany({ left: { type: o.type, figure }, op: c.op }));
  if (o.type === 'report') {
    const items = (['eps', 'revenue'] as const).map((value) => ({ value, label: t(`alert.company.${value}`) }));
    return h('div', { class: 'alert-line' }, select(`${name}.figure`, t('alert.company.figure'), plain(items), id, set, 'grow'));
  }
  const periods = isFundamental(id) && familyOf(id) ? periodChoices(id).map((p) => ({ value: p.id as string, label: periodName(p.period) })) : [];
  return h(
    'div',
    { class: 'alert-line' },
    select(`${name}.figure`, t('alert.company.figure'), figureGroups(id), id, set, 'grow'),
    periods.length > 1 && select(`${name}.period`, t('mkt.period'), plain(periods), id, set),
  );
}

/** What the figure is compared with: a number in its own unit, or of a report the forecast. */
export function companyWith(c: AlertCondition, name: string, change: Change): HTMLElement {
  const o = c.left;
  const unit = unitOf(o);
  const put = (right: AlertOperand, quiet = false): void => change({ ...c, right }, quiet);
  const own = c.right?.type !== 'forecast';
  return h(
    'div',
    { class: 'alert-line' },
    o.type === 'report' &&
      select(
        `${name}.right`,
        t('alert.company.with'),
        plain([
          { value: 'forecast', label: t('alert.company.forecast'), disabled: o.figure === 'revenue' },
          { value: 'value', label: t('alert.company.number') },
        ]),
        own ? 'value' : 'forecast',
        (v) => put(v === 'forecast' ? { type: 'forecast' } : { type: 'value' }),
        'grow',
      ),
    own && numberField(`${name}.right.value`, t('alert.src.value'), toField(c.right?.value, unit), (v) => put({ type: 'value', value: ofField(v, unit) }, true), { cls: 'wide' }),
    own && unit !== 'times' && h('span', { class: 'muted' }, unit === 'percent' ? '%' : t(`alert.company.unit.${unit}`)),
  );
}

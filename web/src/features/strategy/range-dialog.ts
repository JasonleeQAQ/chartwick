import { t } from '../../core/i18n';
import { formatDate } from '../../core/time';
import { parseDateTime } from '../../core/time-input';
import { button, openDialog } from '../../ui/dialog';
import { dateField, type DateField } from '../../ui/date-field';
import { h } from '../../ui/dom';
import { tester } from './service';

const DAY = 86_400;

/** Asks for the first and the last day of a test, in the chart's zone. */
export function openRangeDialog(): void {
  const s = tester.subject();
  if (!s) return;
  const zone = s.c.zone();
  const now = tester.range(s);
  const day = (sec: number): string => formatDate(sec, { zone });
  const last = Math.floor(Date.now() / 1000);
  const field = (id: 'from' | 'to', sec: number): DateField => {
    const f = dateField(day(sec), { time: false, today: day(last), autofocus: id === 'from' });
    f.input.dataset.field = id;
    return { ...f, el: h('label', { class: 'stack-field' }, t(`strategy.${id}`), f.el) };
  };
  const from = field('from', now.from ?? tester.detail?.range.from ?? last - 365 * DAY);
  const to = field('to', now.to ?? tester.detail?.range.to ?? last);
  const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
  const go = (): void => {
    const a = parseDateTime(from.value()?.slice(0, 10) ?? '', zone);
    const b = parseDateTime(to.value()?.slice(0, 10) ?? '', zone);
    if (a === null || b === null) return;
    if (b < a || a > last) {
      error.textContent = t('strategy.range.order');
      error.hidden = false;
      return;
    }
    dlg.close();
    // The last day counts whole.
    tester.setRange({ id: 'custom', from: a, to: b + DAY - 1 });
  };
  const dlg = openDialog({
    title: t('strategy.range.custom').replace('…', ''),
    className: 'dialog-small',
    body: h(
      'form',
      { class: 'dialog-form', on: { submit: (ev) => (ev.preventDefault(), go()) } },
      h('div', { class: 'dialog-body' }, from.el, to.el, h('p', { class: 'st-hint' }, t('strategy.range.hint')), error),
      h('div', { class: 'dialog-foot' }, h('span', { class: 'spacer' }), button(t('common.cancel'), () => dlg.close()), h('button', { type: 'submit', class: 'btn primary' }, t('strategy.range.test'))),
    ),
  });
}

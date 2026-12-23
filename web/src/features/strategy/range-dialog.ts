import { t } from '../../core/i18n';
import { formatDate } from '../../core/time';
import { parseDateTime } from '../../core/time-input';
import { button, openDialog } from '../../ui/dialog';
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
  const field = (label: string, sec: number, auto = false): { el: HTMLElement; input: HTMLInputElement } => {
    const input = h('input', { type: 'date', class: 'field', value: day(sec), max: day(last), required: true });
    if (auto) input.dataset.autofocus = '';
    return { input, el: h('label', { class: 'stack-field' }, t(label), input) };
  };
  const from = field('strategy.from', now.from ?? tester.detail?.range.from ?? last - 365 * DAY, true);
  const to = field('strategy.to', now.to ?? tester.detail?.range.to ?? last);
  const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
  const go = (): void => {
    const a = parseDateTime(from.input.value, zone);
    const b = parseDateTime(to.input.value, zone);
    if (a === null || b === null) return;
    if (b < a) {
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

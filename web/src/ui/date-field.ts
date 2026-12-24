import { t } from '../core/i18n';
import { button, openDialog } from './dialog';
import { h, isTouch } from './dom';
import { icon } from './icons';
import './date-field.css';

const pad = (n: number): string => String(n).padStart(2, '0');

/**
 * A date as people type it, as '2025-03-14' or '2025-03-14T09:30': with dashes, slashes, dots, in one piece, in
 * Chinese, a month or a year alone (its first day), or without a year: the last such day up to `today`, or with
 * `ahead` the next one from it.
 */
export function readDate(text: string, today: string, ahead = false): string | null {
  const s = text.trim().replace(/[年月]/g, '-').replace(/日/g, ' ').replace(/-(?=\s|$)/, '').trim();
  const m = /^(?:(\d{4})(?:[-/.](\d{1,2})(?:[-/.](\d{1,2}))?)?|(\d{4})(\d{2})(\d{2})|(\d{1,2})[-/.](\d{1,2}))(?:[T\s]+(\d{1,2}):?(\d{2}))?$/.exec(s);
  if (!m) return null;
  const short = m[7] !== undefined;
  const month = Number(m[2] ?? m[5] ?? m[7] ?? 1);
  const day = Number(m[3] ?? m[6] ?? m[8] ?? 1);
  let year = Number(m[1] ?? m[4] ?? today.slice(0, 4));
  const asked = `${year}-${pad(month)}-${pad(day)}`;
  if (short && !ahead && asked > today) year--;
  if (short && ahead && asked < today.slice(0, 10)) year++;
  const date = `${year}-${pad(month)}-${pad(day)}`;
  // The 30th of February would become a day in March.
  if (year < 1800 || Number.isNaN(Date.parse(date)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) return null;
  if (m[9] === undefined) return date;
  return Number(m[9]) < 24 && Number(m[10]) < 60 ? `${date}T${pad(Number(m[9]))}:${m[10]}` : null;
}

export interface DateField {
  el: HTMLElement;
  input: HTMLInputElement;
  /** 'YYYY-MM-DD' with 'THH:MM' where a time was given; null while it is not a date */
  value(): string | null;
}

/**
 * A field for a date that is typed the same way whatever the language of the system, with the browser's calendar
 * behind a button. A phone keeps its own wheels.
 */
export function dateField(value: string, o: { time: boolean; today: string; ahead?: boolean; autofocus?: boolean }): DateField {
  const type = o.time ? 'datetime-local' : 'date';
  if (isTouch()) {
    const input = h('input', { type, class: 'field datetime', value, required: true });
    return { el: input, input, value: () => readDate(input.value, o.today, o.ahead) };
  }
  const read = (): string | null => readDate(input.value, o.today, o.ahead);
  const input = h('input', { type: 'text', class: 'field datetime', value: value.replace('T', ' '), placeholder: o.time ? t('date.hint.time') : t('date.hint'), autocomplete: 'off', spellcheck: false, required: true });
  if (o.autofocus) input.dataset.autofocus = '';
  const mark = (): void => {
    const bad = input.value.trim() !== '' && read() === null;
    input.classList.toggle('bad', bad);
    input.setCustomValidity(bad ? t('date.bad') : '');
  };
  input.addEventListener('input', mark);
  const calendar = h('input', { type, class: 'date-native', tabIndex: -1, 'aria-hidden': 'true' });
  calendar.addEventListener('change', () => {
    if (!calendar.value) return;
    input.value = calendar.value.replace('T', ' ');
    mark();
    // As if it had been typed: who listens to the field hears of it.
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.focus();
  });
  const pick = h(
    'button',
    {
      type: 'button',
      class: 'icon-btn sm',
      tip: t('date.pick'),
      on: {
        click: () => {
          const now = read();
          calendar.value = now === null ? '' : o.time && !now.includes('T') ? `${now}T00:00` : o.time ? now : now.slice(0, 10);
          calendar.showPicker();
        },
      },
    },
    icon('calendar'),
  );
  return { el: h('span', { class: 'date-field' }, input, calendar, pick), input, value: read };
}

/** Asks for one date; null when it was cancelled. */
export function askDate(o: { title: string; value: string; time: boolean; today: string; confirm: string }): Promise<string | null> {
  return new Promise((resolve) => {
    let result: string | null = null;
    const field = dateField(o.value, { ...o, autofocus: true });
    const submit = (ev: Event): void => {
      ev.preventDefault();
      result = field.value();
      if (result !== null) dlg.close();
    };
    const foot = h('div', { class: 'dialog-foot' }, h('span', { class: 'spacer' }), button(t('common.cancel'), () => dlg.close()), h('button', { type: 'submit', class: 'btn primary' }, o.confirm));
    const dlg = openDialog({
      title: o.title,
      className: 'dialog-small',
      body: h('form', { class: 'dialog-form', on: { submit } }, h('div', { class: 'dialog-body' }, h('label', { class: 'stack-field' }, field.el)), foot),
      onClose: () => resolve(result),
    });
  });
}

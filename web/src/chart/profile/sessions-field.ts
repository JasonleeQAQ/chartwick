import { t } from '../../core/i18n';
import { createColorField } from '../../ui/colorpicker';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import type { FormControl } from '../../ui/options';
import { zoneChoices } from '../zones';
import { MOST_SESSIONS, readSessions, type DaySession } from './day-sessions';
import './messages';
import './profile.css';
import { sessionName } from './session-name';

const COLORS = ['#ab47bc', '#26a69a', '#2979ff', '#ff9800', '#ef5350'];

/** The next one starts out as the hours after the last. */
const fresh = (list: readonly DaySession[]): DaySession => ({
  name: t('profile.session.new', { n: list.length + 1 }),
  start: list.at(-1)?.end ?? '09:30',
  end: '00:00',
  zone: list.at(-1)?.zone ?? 'exchange',
  color: COLORS.find((c) => !list.some((s) => s.color === c)) ?? COLORS[0],
  on: true,
});

const clock = (text: string): string => (text === '24:00' ? '00:00' : text.padStart(5, '0'));

/** Table of up to five sessions: switch, colour, name, hours and zone. */
export function sessionsField(value: unknown, emit: (v: unknown) => void): FormControl {
  const el = h('div', { class: 'own-sessions form-wide' });
  let list = readSessions(value);
  const change = (next: DaySession[], again = false): void => {
    list = next;
    emit(next);
    if (again) draw();
  };
  const put = (i: number, p: Partial<DaySession>): void => change(list.map((s, k) => (k === i ? { ...s, ...p } : s)));

  const row = (s: DaySession, i: number): HTMLElement => {
    const name = sessionName(s.name);
    const label = (key: string): string => `${name}: ${t(`profile.session.${key}`)}`;
    const on = h('input', { type: 'checkbox', class: 'check', checked: s.on, 'aria-label': label('on') });
    on.addEventListener('change', () => put(i, { on: on.checked }));
    const text = h('input', { type: 'text', class: 'field text', value: name, maxLength: 24, 'aria-label': label('name') });
    text.addEventListener('input', () => put(i, { name: text.value.trim() }));
    const time = (k: 'start' | 'end'): HTMLInputElement => {
      const f = h('input', { type: 'time', class: 'field time', value: clock(s[k]), 'aria-label': label(k) });
      f.addEventListener('change', () => f.value && put(i, { [k]: f.value }));
      return f;
    };
    const zones = zoneChoices().filter((z) => z.value !== 'local');
    if (!zones.some((z) => z.value === s.zone)) zones.push({ value: s.zone, label: s.zone });
    const zone = h(
      'select',
      { class: 'field', 'aria-label': label('zone') },
      zones.map((z) => h('option', { value: String(z.value) }, t(z.label))),
    );
    zone.value = s.zone;
    zone.addEventListener('change', () => put(i, { zone: zone.value }));
    const color = createColorField({ value: s.color, label: label('color'), onChange: (v) => put(i, { color: String(v) }) });
    const remove = h('button', { type: 'button', class: 'icon-btn sm', tip: t('profile.session.remove'), 'aria-label': label('remove'), on: { click: () => change(list.filter((_, k) => k !== i), true) } }, icon('x'));
    return h(
      'div',
      { class: 'own-session', role: 'group', 'aria-label': name, data: { session: String(i) } },
      h('span', { class: 'own-session-line' }, on, color.el, text, remove),
      h('span', { class: 'own-session-line' }, time('start'), '–', time('end'), zone),
    );
  };

  const draw = (): void => {
    const add =
      list.length < MOST_SESSIONS &&
      h('button', { type: 'button', class: 'btn sm', data: { add: 'session' }, on: { click: () => change([...list, fresh(list)], true) } }, icon('plus'), t('profile.session.add'));
    el.replaceChildren(...list.map(row), ...(add ? [add] : []));
  };
  draw();
  return {
    el,
    set: (v) => {
      list = readSessions(v);
      draw();
    },
  };
}

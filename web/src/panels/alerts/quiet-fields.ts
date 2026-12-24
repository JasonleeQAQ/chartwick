import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import type { AlertSpan } from '../../net/types';
import { zoneName } from '../../chart/zones';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import type { FormControl } from '../../ui/options';
import { plain, select } from './controls';
import { deviceZone, NEW_YORK, spanIn } from './quiet';
import './quiet-messages';
import { alerts } from './service';

/** As people read a week here: Monday first */
const DAYS = [1, 2, 3, 4, 5, 6, 0];
export const MOST_SPANS = 20;

/** What the menu of a row works on. */
export interface SpanArg {
  copy?(): void;
  remove(): void;
}

/** The times of the week at which alerts may make noise, one row each. */
export function spansField(value: unknown, emit: (v: unknown) => void): FormControl {
  let spans = value as AlertSpan[];
  const el = h('div', { class: 'alert-spans', role: 'group' });
  const put = (next: AlertSpan[], redraw = true): void => {
    spans = next;
    emit(next);
    if (redraw) draw();
  };

  const row = (s: AlertSpan, i: number): HTMLElement => {
    const set = (p: Partial<AlertSpan>): void => put(spans.map((x, k) => (k === i ? { ...x, ...p } : x)));
    const day = (d: number): HTMLElement => {
      const on = s.days.includes(d);
      return h(
        'button',
        {
          type: 'button',
          class: `day${on ? ' active' : ''}`,
          'aria-pressed': String(on),
          data: { f: `s${i}.day${d}` },
          // The last day stays: a time on no day is removed instead.
          on: { click: () => (!on || s.days.length > 1) && set({ days: on ? s.days.filter((x) => x !== d) : [...s.days, d].sort() }) },
        },
        t(`alert.day.${d}`),
      );
    };
    const time = (k: 'from' | 'to'): HTMLElement => {
      const f = h('input', { type: 'time', class: 'field time', value: s[k], 'aria-label': t(`alert.quiet.${k}`), data: { f: `s${i}.${k}` } });
      f.addEventListener('change', () => (f.value ? set({ [k]: f.value.slice(0, 5) }) : (f.value = s[k])));
      return f;
    };
    const zones = [...new Set([deviceZone(), NEW_YORK, s.zone])].map((z) => ({ value: z, label: zoneName(z) }));
    const here = s.zone === deviceZone() ? null : spanIn(s, alerts.now());
    const notes = [
      s.to <= s.from ? t('alert.quiet.nextDay') : '',
      here ? t(here.days > 0 ? 'alert.quiet.hereShift' : here.days < 0 ? 'alert.quiet.hereEarlier' : 'alert.quiet.here', here) : '',
    ].filter(Boolean);
    const arg: SpanArg = {
      copy: spans.length < MOST_SPANS ? () => put([...spans.slice(0, i + 1), { ...s }, ...spans.slice(i + 1)]) : undefined,
      remove: () => put(spans.filter((_, k) => k !== i)),
    };
    const out = h(
      'div',
      { class: 'alert-span', data: { span: String(i) } },
      h('span', { class: 'days', role: 'group' }, DAYS.map(day)),
      h(
        'span',
        { class: 'alert-span-time' },
        time('from'),
        '–',
        time('to'),
        select(`s${i}.zone`, t('alert.quiet.zone'), plain(zones), s.zone, (zone) => set({ zone })),
        h('button', { type: 'button', class: 'icon-btn sm', tip: t('alert.quiet.remove'), data: { f: `s${i}.remove` }, on: { click: () => commands.run('alert.quiet.span.remove', arg) } }, icon('x')),
      ),
      notes.length > 0 && h('span', { class: 'alert-span-note muted' }, notes.join(' · ')),
    );
    menuTarget(out, () => ({ target: 'alert.span', data: arg, title: t('alert.quiet.times') }));
    return out;
  };

  const draw = (): void => {
    const at = (document.activeElement as HTMLElement | null)?.dataset.f;
    const add = h(
      'button',
      {
        type: 'button',
        class: 'btn sm',
        data: { f: 'span.add' },
        // By the clocks of here: those of New York are there already.
        on: { click: () => put([...spans, { days: [1, 2, 3, 4, 5], from: '08:00', to: '23:00', zone: deviceZone() }]) },
      },
      icon('plus'),
      t('alert.quiet.add'),
    );
    el.replaceChildren(...(spans.length > 0 ? spans.map(row) : [h('span', { class: 'muted' }, t('alert.quiet.none'))]), ...(spans.length < MOST_SPANS ? [add] : []));
    if (at) el.querySelector<HTMLElement>(`[data-f="${CSS.escape(at)}"]`)?.focus({ preventScroll: true });
  };
  draw();
  return {
    el,
    set: (v) => {
      spans = v as AlertSpan[];
      draw();
    },
  };
}

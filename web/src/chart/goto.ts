import { t } from '../core/i18n';
import { formatDateTime, isIntraday } from '../core/time';
import { parseDateTime } from '../core/time-input';
import { button, openDialog } from '../ui/dialog';
import { dateField, type DateField } from '../ui/date-field';
import { h } from '../ui/dom';
import { createTabs } from '../ui/tabs';
import { toast } from '../ui/toast';
import type { ChartController } from './controller';
import { charts } from './host';
import { furtherOn } from './nav/first-bar';

/** The date lies before the bars there are: the oldest are shown, and a longer interval that has it is offered. */
async function outside(c: ChartController, want: number): Promise<void> {
  const { symbol, tf } = c;
  const longer = isIntraday(tf) && !c.replay ? await furtherOn(c, want + 86_400) : null;
  if (c.gone || c.symbol !== symbol || c.tf !== tf) return;
  if (!longer) return void toast({ title: t('goto.outside') });
  const go = async (): Promise<void> => {
    const view = c.visibleTimeRange();
    c.undo.push({ label: longer, undo: () => void c.switchTo({ tf }).then(() => view && c.setVisibleTimeRange(view.from, view.to)), redo: () => void show() });
    await show();
    charts.host?.followInterval?.(c);
  };
  const show = async (): Promise<void> => {
    await c.switchTo({ tf: longer });
    if (c.tf === longer) await c.goTo(want);
  };
  toast({ title: t('goto.outside.tf', { tf }), timeout: 10_000, action: { label: t('goto.outside.show', { tf: longer }), run: () => void go() } });
}

/** Asks for a date, or a range, and scrolls there. */
export function openGoTo(c: ChartController): void {
  const zone = c.zone();
  const intraday = isIntraday(c.tf);
  const text = (sec: number): string => {
    const s = formatDateTime(sec, { zone }).replace(' ', 'T');
    return intraday ? s : s.slice(0, 10);
  };
  const view = c.visibleTimeRange();
  // Not a day in the empty room right of the newest bar, where the view ends and the pointer may be
  const real = (sec: number | undefined): number | undefined => (sec === undefined ? undefined : Math.min(sec, c.data.last?.time ?? sec));
  const today = formatDateTime(Date.now() / 1000, { zone }).slice(0, 10);
  const field = (label: string, sec: number | undefined, autofocus = false): DateField => {
    const f = dateField(sec === undefined ? '' : text(sec), { time: intraday, today, autofocus });
    return { ...f, el: h('label', { class: 'stack-field' }, t(label), f.el) };
  };
  const single = field('goto.date', real(c.crosshair?.time ?? view?.to), true);
  const from = field('goto.from', view?.from);
  const to = field('goto.to', real(view?.to));
  const error = h('div', { class: 'form-error', role: 'alert', hidden: true });
  const one = h('div', { class: 'dialog-body' }, single.el);
  const range = h('div', { class: 'dialog-body', hidden: true }, from.el, to.el, error);
  let mode = 'date';
  const tabs = createTabs({
    items: [
      { id: 'date', title: 'goto.date' },
      { id: 'range', title: 'goto.range' },
    ],
    active: mode,
    onSelect: (id) => {
      mode = id;
      one.hidden = id !== 'date';
      range.hidden = id !== 'range';
      for (const f of [from.input, to.input]) f.disabled = id !== 'range';
      single.input.disabled = id !== 'date';
    },
  });
  from.input.disabled = to.input.disabled = true;
  const go = async (): Promise<void> => {
    const read = (f: DateField): number | null => parseDateTime(f.value() ?? '', zone);
    const target = read(single);
    const a = read(from);
    const b = read(to);
    if (mode === 'range' && a !== null && b !== null && b <= a) {
      error.textContent = t('goto.order');
      error.hidden = false;
      return;
    }
    if (mode === 'date' ? target === null : a === null || b === null) return;
    dlg.close();
    const want = (mode === 'date' ? target : a) as number;
    if (mode === 'date') await c.goTo(want);
    else await c.setVisibleTimeRange(want, b as number);
    const first = c.data.bars[0]?.time;
    if (first !== undefined && want < first && !c.data.more) void outside(c, want);
  };
  const dlg = openDialog({
    title: t('goto.title'),
    className: 'dialog-small',
    body: h(
      'form',
      {
        class: 'dialog-form',
        on: {
          submit: (ev) => {
            ev.preventDefault();
            void go();
          },
        },
      },
      tabs.el,
      one,
      range,
      h(
        'div',
        { class: 'dialog-foot' },
        h('span', { class: 'spacer' }),
        button(t('common.cancel'), () => dlg.close()),
        h('button', { type: 'submit', class: 'btn primary' }, t('goto.go')),
      ),
    ),
  });
}

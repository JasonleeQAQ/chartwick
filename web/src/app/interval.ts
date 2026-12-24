import { charts } from '../chart/host';
import { editValue } from '../chart/edit';
import { commands } from '../core/commands';
import { t } from '../core/i18n';
import { parseInterval } from '../core/time';
import { intervalText, parseTicks, stockCode } from '../core/time-input';
import { h, setText } from '../ui/dom';
import { openDialog } from '../ui/dialog';
import './later-messages';
import './messages';

/** '10R' is a kind of bars, not a time: the interval stays as the source of them. */
function showTicks(ticks: number): void {
  const c = charts.active();
  if (!c) return;
  editValue(
    c,
    `${ticks}R`,
    () => ({ type: c.type, options: c.typeOptions() }),
    (v) => c.setType(v.type, v.options),
    () => c.setType('range', { method: 'ticks', ticks }),
  );
}

/** Small box for typing an interval; opens with the digit typed on the chart. */
export function openIntervalBox(text = ''): void {
  const input = h('input', { type: 'text', class: 'field text interval-input', value: text, autocomplete: 'off', 'aria-label': t('app.interval') });
  const hint = h('div', { class: 'muted interval-hint' });
  const read = (): string | null => parseInterval(intervalText(input.value));
  const show = (): void => {
    const code = stockCode(input.value);
    const tf = read();
    const ticks = parseTicks(intervalText(input.value));
    input.classList.toggle('bad', input.value.trim() !== '' && !tf && !ticks && !code);
    if (code) return setText(hint, t('app.interval.stock', { code }));
    setText(hint, tf ?? (ticks ? t('app.interval.ticks', { n: ticks }) : t('app.interval.bad')));
  };
  const form = h(
    'form',
    {
      class: 'dialog-form interval-form',
      on: {
        submit: (ev) => {
          ev.preventDefault();
          const code = stockCode(input.value);
          if (code) {
            dlg.close();
            return commands.run('symbol.search', { text: code });
          }
          const tf = read();
          const ticks = parseTicks(intervalText(input.value));
          if (!tf && !ticks) return;
          dlg.close();
          if (tf) commands.run('chart.interval', { tf });
          else showTicks(ticks as number);
        },
      },
    },
    input,
    hint,
  );
  const dlg = openDialog({ title: t('app.interval').replace('…', ''), className: 'interval-box', clear: true, body: form });
  input.addEventListener('input', show);
  show();
  input.focus();
  input.setSelectionRange(text.length, text.length);
}

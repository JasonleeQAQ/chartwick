import type { ChartController } from '../../chart/controller';
import { zoneName } from '../../chart/zones';
import { t } from '../../core/i18n';
import { formatDateTime } from '../../core/time';
import { parseDateTime } from '../../core/time-input';
import type { AlertCondition } from '../../net/types';
import { h } from '../../ui/dom';
import { plain, select } from './controls';
import { nextHour, sourceKey } from './draft';
import { span, timeOf, timeText, zoneNow } from './format';
import type { SourceGroup } from './sources';

interface MomentHost {
  chart: ChartController | null;
  sources(): SourceGroup[];
  change(c: AlertCondition, quiet?: boolean): void;
}

/** When: a time to enter, in the zone of the chart, or the one of a vertical line. */
export function momentLine(x: MomentHost, c: AlertCondition, name: string): HTMLElement {
  const zone = zoneNow(x.chart ?? undefined);
  const at = timeOf(c.right) ?? 0;
  const note = h('span', { class: 'muted', data: { f: `${name}.note` } });
  const say = (sec: number): void => {
    const left = sec - Date.now() / 1000;
    note.textContent = [zoneName(zone), left > 0 ? t('alert.time.in', { span: span(left) }) : sec > 0 ? t('alert.err.past') : ''].filter(Boolean).join(' · ');
  };
  say(at);
  const lines = x.sources().flatMap((g) => g.items).filter((s) => s.key.startsWith('drawing:') && timeOf(s.make()) !== null);
  const pick =
    lines.length > 0
      ? select(name, t('alert.src.time'), plain([{ value: 'time', label: t('alert.src.at') }, ...lines.map((s) => ({ value: s.key, label: s.label }))]), c.right ? sourceKey(c.right) : 'time', (key) =>
          x.change({ ...c, right: lines.find((s) => s.key === key)?.make() ?? { type: 'time', at: at || nextHour() } }),
        )
      : null;
  if (c.right?.type === 'drawing') return h('div', { class: 'alert-line when' }, pick, h('span', { data: { f: `${name}.at` } }, timeText(at, zone)), note);
  const input = h('input', { type: 'datetime-local', class: 'field datetime', 'aria-label': t('alert.src.time'), data: { f: `${name}.at` } });
  if (at > 0) input.value = formatDateTime(at, { zone }).replace(' ', 'T');
  input.addEventListener('input', () => {
    const sec = parseDateTime(input.value.slice(0, 16), zone) ?? 0;
    say(sec);
    x.change({ ...c, right: { type: 'time', at: sec } }, true);
  });
  return h('div', { class: 'alert-line when' }, pick, input, note);
}

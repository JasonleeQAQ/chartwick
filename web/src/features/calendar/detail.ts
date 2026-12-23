import { commands } from '../../core/commands';
import { getLang, t } from '../../core/i18n';
import { formatClock, formatDate } from '../../core/time';
import { isAbort } from '../../net/api';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { openMenu } from '../../ui/menu';
import { createPlot, legendOf, type Plot } from '../strategy/plot';
import { aboutFigure, officeOf } from './about';
import { getHistory, type EconomicEvent, type HistoryReply } from './api';
import { figureName, numberOf, reminderOf, periodText, shortFigure, unitText, valueText } from './figures';
import { Again, nowSec } from './parts';
import { remindItems, remindMenu } from './remind';
import { zoneNow } from './state';
import { dateText } from './week';

type Value = HistoryReply['values'][number];

/** Releases that tell of the same period are one point, the latest word on it. */
export function points(values: readonly Value[]): Value[] {
  const by = new Map<string, Value>();
  for (const v of [...values].sort((a, b) => a.at - b.at)) by.set(v.of || String(v.at), v);
  const period = (v: Value): string => v.of || new Date(v.at * 1000).toISOString().slice(0, 10);
  return Array.from(by.values())
    .filter((v) => numberOf(v.actual) !== null)
    .sort((a, b) => (period(a) < period(b) ? -1 : 1));
}

/** Changes stand on zero; a level that never comes near it is a line, or its moves could not be seen. */
export function asBars(values: readonly number[]): boolean {
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  return lo <= 0 || lo < hi * 0.6;
}

/** What a figure is, who publishes it and how it went before. */
export function createDetail(e: EconomicEvent): { el: HTMLElement; destroy(): void } {
  const past = h('div', { class: 'cal-past' });
  const asking = new AbortController();
  let plot: Plot | null = null;
  const fact = (label: string, text: string): Node | null => (text ? h('div', null, h('dt', null, t(label)), h('dd', null, text)) : null);
  const zone = zoneNow();
  const unit = unitText(e.unit);
  const about = aboutFigure(e);
  const name = figureName(e);

  const drawHistory = (r: HistoryReply): void => {
    const list = points(r.values);
    plot?.destroy();
    plot = null;
    if (list.length === 0) return past.replaceChildren(h('p', { class: 'muted' }, t(r.missing ? 'cal.history.wait' : 'cal.history.none')));
    const actual = list.map((v) => numberOf(v.actual) as number);
    const forecast = list.map((v) => numberOf(v.forecast));
    const bars = asBars(actual);
    const show = (v: number): string => (e.unit === '%' ? `${Number(v.toFixed(2))}%` : getLang() === 'en' && /^[万亿]/.test(e.unit ?? '') ? shortFigure(v * (e.unit?.startsWith('亿') ? 1e8 : 1e4)) : String(Number(v.toFixed(2))));
    const what = (v: Value): string => periodText({ of: v.of, period: e.period }) || dateText(formatDate(v.at, { zone }));
    plot = createPlot({ label: `${name}: ${t('cal.history', { n: list.length })}` });
    plot.set({
      n: list.length,
      categories: true,
      panes: [
        {
          share: 1,
          zero: bars,
          format: show,
          series: [
            { label: t('cal.col.actual'), color: '--cal-actual', kind: bars ? 'bars' : 'line', y: actual },
            { label: t('cal.col.forecast'), color: '--cal-forecast', kind: 'line', dots: true, y: forecast },
          ],
        },
      ],
      label: (i) => what(list[i]).replace(/ \d{4}$|^\d{4}年/, ''),
      tip: (i) => ({
        title: `${what(list[i])} · ${dateText(formatDate(list[i].at, { zone }))}`,
        rows: [
          { label: t('cal.col.actual'), value: valueText(list[i].actual, e.unit), color: '--cal-actual' },
          ...(list[i].forecast ? [{ label: t('cal.col.forecast'), value: valueText(list[i].forecast, e.unit), color: '--cal-forecast' }] : []),
        ],
      }),
    });
    const row = (v: Value): HTMLElement => h('tr', null, h('td', null, dateText(formatDate(v.at, { zone }), Number(formatDate(nowSec(), { zone }).slice(0, 4)))), h('td', null, what(v)), [v.actual, v.forecast, v.revised ?? v.previous].map((x) => h('td', { class: 'num' }, valueText(x, e.unit) || '—')));
    past.replaceChildren(
      h('div', { class: 'cal-past-head' }, h('b', null, t('cal.history', { n: list.length })), legendOf([{ label: t('cal.col.actual'), color: '--cal-actual' }, { label: t('cal.col.forecast'), color: '--cal-forecast' }]), r.missing ? h('span', { class: 'muted' }, t('cal.history.wait')) : null),
      h(
        'div',
        { class: 'cal-past-body' },
        plot.el,
        h('div', { class: 'cal-past-list' }, h('table', null, h('thead', null, h('tr', null, h('th', null, t('cal.about.when')), h('th', null, t('cal.about.period')), ['actual', 'forecast', 'previous'].map((c) => h('th', { class: 'num' }, t(`cal.col.${c}`))))), h('tbody', null, [...list].reverse().map(row)))),
      ),
    );
  };
  const ask = (): void => {
    if (!e.key) return;
    getHistory(e.key, asking.signal).then(
      (r) => {
        if (asking.signal.aborted) return;
        drawHistory(r);
        if (r.missing) again.in(3_000);
      },
      (err: Error) => {
        if (asking.signal.aborted || isAbort(err)) return;
        past.replaceChildren(h('p', { class: 'muted' }, t('cal.history.failed', { error: err.message })));
      },
    );
  };
  const again = new Again(ask);
  if (e.key) {
    past.append(h('p', { class: 'muted' }, t('cal.loading')));
    ask();
  }

  const remind: HTMLButtonElement = h('button', { type: 'button', class: 'btn sm', data: { act: 'remind' }, on: { click: () => void openMenu(remind, remindItems(remindMenu(reminderOf(e))), { sheet: true, title: name }) } }, icon('alarm'), t('cal.remind'), icon('chevron-down'));
  const el = h(
    'div',
    { class: 'cal-detail' },
    about && h('p', { class: 'cal-about' }, about),
    h(
      'dl',
      { class: 'cal-facts' },
      fact('cal.about.when', `${dateText(formatDate(e.at, { zone }), Number(formatDate(nowSec(), { zone }).slice(0, 4)))} ${formatClock(e.at, { zone })}`),
      fact('cal.about.period', periodText(e)),
      fact('cal.about.office', officeOf(e)),
      fact('cal.about.topic', t(`cal.topic.${e.topic}`)),
      fact('cal.about.unit', unit),
      name !== e.name && fact('cal.about.original', e.title || e.name),
    ),
    h(
      'div',
      { class: 'cal-acts' },
      e.at > nowSec() ? remind : h('button', { type: 'button', class: 'btn sm', data: { act: 'chart' }, on: { click: () => commands.run('calendar.onChart', { at: e.at }) } }, icon('chart'), t('cal.onChart')),
    ),
    past,
  );
  return {
    el,
    destroy: () => {
      asking.abort();
      again.destroy();
      plot?.destroy();
    },
  };
}

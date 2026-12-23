import { t } from '../../core/i18n';
import './messages';
import { getEvents, type ChartEvent, type CorporateEvent, type EventSource } from './source';

const LOOK = {
  earnings: { letter: 'E', color: '#ab47bc' },
  dividend: { letter: 'D', color: '#2962ff' },
  split: { letter: 'S', color: '#fb8c00' },
  roll: { letter: 'R', color: '#00897b' },
} as const;

const number = (v: number): string => String(Number(v.toFixed(4)));

/** What the popup says about an event; only what the source knows. */
export function describe(e: CorporateEvent): ChartEvent['rows'] {
  const out: ChartEvent['rows'] = [];
  const add = (label: string, v: string | number | undefined, color?: string): void => {
    if (v !== undefined && v !== '') out.push({ label: t(label), text: typeof v === 'number' ? number(v) : v, color });
  };
  if (e.kind === 'earnings') {
    add('ev.period', e.period);
    add('ev.eps', e.eps);
    add('ev.yearEps', e.yearEps);
    add('ev.forecast', e.forecast);
    if (e.surprise !== undefined) add('ev.surprise', `${e.surprise > 0 ? '+' : ''}${e.surprise.toFixed(2)}%`, e.surprise < 0 ? 'var(--down)' : 'var(--up)');
  } else if (e.kind === 'dividend') {
    if (e.amount !== undefined) add('ev.amount', `${number(e.amount)} ${e.currency ?? ''}`.trim());
    add('ev.declared', e.declared);
    add('ev.record', e.record);
    add('ev.paid', e.paid);
  } else if (e.kind === 'roll') {
    add('ev.from', e.from);
    add('ev.to', e.to);
    if (e.gap !== undefined) add('ev.gap', `${e.gap > 0 ? '+' : ''}${number(e.gap)}`);
  } else add('ev.ratio', e.ratio);
  return out;
}

/** What the source of an event does not tell, in one sentence. */
export const noteOf = (e: CorporateEvent): string | undefined =>
  e.kind === 'roll' ? t('ev.rollNote') : e.source === 'SEC' ? t('ev.from.sec') : e.source === 'Sina' ? t(e.kind === 'dividend' ? (e.amount === undefined ? 'ev.from.unsure' : e.paid || e.record ? 'ev.from.checked' : 'ev.from.dividend') : 'ev.from.split') : undefined;

/** Earnings, dividends and splits of the main symbol, or the rolls of a future. */
export const corporateEvents: EventSource = {
  id: 'corporate',
  load: async (symbol, signal) => {
    const res = await getEvents(symbol, signal);
    return {
      status: res.status,
      lacks: res.lacks,
      events: (res.events ?? [])
        .filter((e) => e.kind in LOOK)
        .map((e) => ({ id: `${e.kind}:${e.date}`, kind: e.kind, date: e.date, ...LOOK[e.kind], title: t(`ev.${e.kind}`), rows: describe(e), expected: e.expected, note: noteOf(e) })),
    };
  },
};

import type { AlertEvent, AlertItem } from '../../net/types';
import { eventOf } from '../../panels/alerts/event';
import { alertPrefs } from '../../panels/alerts/prefs';
import { alerts } from '../../panels/alerts/service';
import { CHART, type Flow } from './flow';
import { flows } from './flows';

/** Whose new stories are told of */
export interface About {
  symbol?: string;
  /** Id of a saved flow */
  flow?: string;
}

/** An alert that tells of every new story, as the switch makes it: one with words or that ends is another. */
export const noticeOf = (list: readonly AlertItem[], x: About): AlertItem | undefined =>
  list.find((a) => {
    const e = eventOf(a);
    if (!a.enabled || a.trigger !== 'every' || a.watchlist || e?.kind !== 'story' || e.words || e.not) return false;
    return x.flow ? e.flow === x.flow : !e.flow && a.symbol === x.symbol;
  });

export const hasNotice = (x: About): boolean => noticeOf(alerts.list, x) !== undefined;

/** The server does not know which symbol a chart shows. */
const ofChart = (f: Flow | undefined): boolean => f?.symbol === CHART;
export const canNotice = (x: About): boolean => (x.flow ? flows.get(x.flow) !== undefined && !ofChart(flows.get(x.flow)?.data.flow) : Boolean(x.symbol));

export async function makeNotice(x: About, lang: '' | 'en' | 'zh'): Promise<AlertItem> {
  const event: AlertEvent = x.flow ? { kind: 'story', flow: x.flow } : { kind: 'story', ...(lang ? { lang } : {}) };
  return alerts.save({
    symbol: x.flow ? '' : x.symbol,
    conditions: [{ left: { type: 'event', event }, op: 'happens' }],
    trigger: 'every',
    notify: alertPrefs.next().notify,
  });
}

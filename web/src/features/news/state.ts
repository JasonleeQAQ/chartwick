import { charts } from '../../chart/host';
import type { Unsub } from '../../core/events';
import { prefs } from '../../core/store';
import { CHART, empty, ofSymbol, readFlow, sameFlow, type Flow } from './flow';
import { flows } from './flows';

/** The page has a list of its own, and the panel beside the charts another. */
export type Surface = 'page' | 'panel';

export interface NewsView {
  flow: Flow;
  /** The saved one it was opened as, '' for none */
  open: string;
}

const first = (on: Surface): NewsView => ({ flow: on === 'panel' ? ofSymbol(empty(), CHART) : empty(), open: '' });
const read = (on: Surface): NewsView => {
  const raw = prefs.get<unknown>(`news.${on}`, undefined) as Partial<NewsView> | undefined;
  if (!raw || typeof raw !== 'object') return first(on);
  return { flow: readFlow(raw.flow), open: typeof raw.open === 'string' ? raw.open : '' };
};

export const news = {
  get: read,
  set: (on: Surface, v: Partial<NewsView>): void => prefs.set(`news.${on}`, { ...read(on), ...v }),
  /** Another filter in the flow that is open: it stays the open one, changed. */
  change: (on: Surface, by: (f: Flow) => Flow): void => news.set(on, { flow: by(read(on).flow) }),
  on: (on: Surface, fn: () => void): Unsub => prefs.on(`news.${on}`, fn),
  /** The saved one that is open, and whether something was changed since */
  opened: (on: Surface) => {
    const v = read(on);
    const doc = v.open ? flows.get(v.open) : undefined;
    return { doc, changed: doc !== undefined && !sameFlow(doc.data.flow, v.flow) };
  },
};

/** The flow with the symbol of the chart in it */
export const resolved = (f: Flow): Flow => (f.symbol === CHART ? { ...f, symbol: charts.active()?.symbol ?? '' } : f);

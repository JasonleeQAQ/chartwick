import { Emitter, type Unsub } from '../../core/events';
import { request } from '../../net/api';
import type { ChartSettings } from '../settings';

/** A mark on the time axis. Sources give times; what they mean is up to them. */
export interface ChartEvent {
  id: string;
  /** Names the switch that shows it: earnings, dividend, split, roll; later news, economic … */
  kind: string;
  /** Calendar date, YYYY-MM-DD, in the zone of the exchange */
  date: string;
  /** Unix seconds, of what happens at a minute and not on a day */
  at?: number;
  /** One or two letters in the mark */
  letter: string;
  color: string;
  title: string;
  /** Lines of the popup; texts from outside are shown as text only */
  rows: Array<{ label: string; text: string; color?: string; /** A page to read about it */ url?: string }>;
  /** Not certain yet: drawn hollow */
  expected?: boolean;
  /** Where it is from when that has less to say than usual */
  note?: string;
  /** What the source knows of it, for the menu */
  data?: unknown;
}

export interface EventBatch {
  /** 'none': this symbol has no such events; 'unavailable': the source did not answer */
  status: 'ok' | 'none' | 'unavailable';
  events: ChartEvent[];
  /** Kinds, and 'estimates', that the sources in use do not tell of */
  lacks?: string[];
  /** Milliseconds after which the source may know more */
  again?: number;
}

/** Where marks come from. News and the economic calendar register here when they exist. */
export interface EventSource {
  id: string;
  load(symbol: string, signal: AbortSignal): Promise<EventBatch>;
  /** Whether its switch is on; nothing is asked for before. Without it, always. */
  wanted?(events: ChartSettings['events']): boolean;
  /** Events of the kind it is named after become a single mark on each bar. */
  join?(events: ChartEvent[]): ChartEvent;
}

const sources = new Map<string, EventSource>();
export const eventSources = {
  changed: new Emitter<{ changed: void }>(),
  add(s: EventSource): Unsub {
    sources.set(s.id, s);
    this.changed.emit('changed', undefined);
    return () => {
      sources.delete(s.id);
      this.changed.emit('changed', undefined);
    };
  },
  list: (): EventSource[] => Array.from(sources.values()),
};

export interface CorporateEvent {
  kind: 'earnings' | 'dividend' | 'split' | 'roll';
  date: string;
  period?: string;
  eps?: number;
  forecast?: number;
  surprise?: number;
  yearEps?: number;
  /** When the release was filed with the SEC, Unix seconds */
  filedAt?: number;
  expected?: boolean;
  amount?: number;
  currency?: string;
  declared?: string;
  record?: string;
  paid?: string;
  ratio?: string;
  /** Contracts of a roll, `NQZ2026` */
  from?: string;
  to?: string;
  /** How much dearer the new one was at the last close of the old one */
  gap?: number;
  /** Set when it is from a source that knows less */
  source?: 'SEC' | 'Sina';
}

export const getEvents = (symbol: string, signal: AbortSignal): Promise<{ status: EventBatch['status']; events: CorporateEvent[] | null; lacks?: string[] }> =>
  request(`/api/events?symbol=${encodeURIComponent(symbol)}`, { signal });

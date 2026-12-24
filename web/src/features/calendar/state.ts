import { charts } from '../../chart/host';
import { Emitter, type Unsub } from '../../core/events';
import { prefs } from '../../core/store';
import { isZone, type Zone } from '../../core/time';
import { workspace } from '../../layout/workspace';
import { TOPICS, type Topic } from './api';
import { zoneFrom } from './clock';

const VIEW = 'calendar.view';
const TAB = 'chartwick.calendar.tab';

export const PARTS = ['economic', 'earnings', 'dividends', 'splits', 'listings', 'forecasts'] as const;
export type Part = (typeof PARTS)[number];

export const MAJOR = ['US', 'EU', 'CN', 'JP', 'GB', 'DE', 'CA', 'AU', 'CH'] as const;
/** By the size of their economies, with the euro area in front */
export const LARGEST = ['EU', 'US', 'CN', 'DE', 'JP', 'IN', 'GB', 'FR', 'IT', 'BR', 'CA', 'RU', 'MX', 'AU', 'KR', 'ES', 'ID', 'TR', 'NL', 'SA', 'CH'] as const;
export const OTHERS = ['NZ', 'SE', 'NO', 'DK', 'PL', 'HK', 'TW', 'SG', 'TH', 'VN', 'ZA', 'AR', 'IL'] as const;

/** 'chart' is the zone of the active chart. */
export const ZONES = ['chart', 'local', 'America/New_York', 'UTC', 'Asia/Shanghai', 'Europe/London', 'Asia/Tokyo'] as const;

export const CAPS = [0, 1e9, 1e10, 1e11, 1e12] as const;

/** What the calendars leave out: the same on every device. */
export interface CalendarView {
  /** The least that is shown, 1 to 3 */
  level: number;
  /** Empty for all */
  countries: string[];
  topics: Topic[];
  zone: string;
  /** Watchlist of the earnings and splits, '' for all of them */
  list: string;
  /** Dividends of the watchlists only */
  mine: boolean;
  /** Dividends of companies worth at least so much */
  cap: number;
  /** New listings with units and shell companies */
  shells: boolean;
}

export const EMPTY: CalendarView = { level: 2, countries: [], topics: [], zone: 'chart', list: '', mine: false, cap: 0, shells: false };

/** What is stored may come from another version. */
export function readView(raw: unknown): CalendarView {
  const o = (raw ?? {}) as Partial<Record<keyof CalendarView, unknown>>;
  const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  return {
    level: [1, 2, 3].includes(o.level as number) ? (o.level as number) : EMPTY.level,
    countries: texts(o.countries).filter((c) => /^[A-Z]{2}$/.test(c)).slice(0, 60),
    topics: TOPICS.filter((x) => texts(o.topics).includes(x)),
    zone: typeof o.zone === 'string' && (o.zone === 'chart' || isZone(o.zone)) ? o.zone : EMPTY.zone,
    list: typeof o.list === 'string' ? o.list : '',
    mine: o.mine === true,
    cap: CAPS.find((x) => x === o.cap) ?? 0,
    shells: o.shells === true,
  };
}

export const view = {
  get: (): CalendarView => readView(prefs.get<unknown>(VIEW, undefined)),
  set: (part: Partial<CalendarView>): void => prefs.set(VIEW, { ...view.get(), ...part }),
  on: (fn: () => void): Unsub => prefs.on(VIEW, fn),
};

export const isFiltered = (v: CalendarView): boolean => v.level !== EMPTY.level || v.countries.length > 0 || v.topics.length > 0;

/** The zone the times are written in */
export function zoneNow(v = view.get()): Zone {
  if (v.zone !== 'chart') return v.zone;
  const c = charts.active();
  // As with the clock below the chart: daily bars are dated by their exchange, times of the day are not.
  const want = c?.settings.get().symbol.timezone ?? 'local';
  return want === 'exchange' ? (c?.zone() ?? 'local') : want;
}
zoneFrom(() => zoneNow());
/** Another chart is active, or its zone is another now. */
export function onChartZone(fn: () => void): Unsub {
  let off: Unsub | undefined;
  const follow = (c = charts.active()): void => {
    off?.();
    off = c?.events.on('settings', fn);
  };
  const offActive = workspace.events.on('active', (c) => {
    follow(c);
    fn();
  });
  follow();
  return () => {
    offActive();
    off?.();
  };
}

/** The calendar this device showed last */
export const lastPart = {
  get(): Part {
    try {
      return PARTS.find((x) => x === localStorage.getItem(TAB)) ?? 'economic';
    } catch {
      return 'economic';
    }
  },
  set(p: Part): void {
    try {
      localStorage.setItem(TAB, p);
    } catch {
      // A browser without storage begins with the first.
    }
  },
};

/** Where the page is to begin, or to go when it is open */
export interface Goal {
  part?: Part;
  /** Unix seconds */
  at?: number;
}
let pending: Goal | null = null;
export const goal = {
  events: new Emitter<{ set: void }>(),
  set(g: Goal): void {
    pending = g;
    goal.events.emit('set', undefined);
  },
  /** Once: the next opening of the page is free again. */
  take(): Goal | null {
    const g = pending;
    pending = null;
    return g;
  },
};

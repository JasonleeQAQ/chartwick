import type { Unsub } from '../../core/events';
import { prefs } from '../../core/store';
import { figureOf } from '../../indicators/figures';

/** So many companies and so many figures at once */
export const MOST = 9;
export const PERIODS = ['quarters', 'years', 'months12'] as const;
export type Period = (typeof PERIODS)[number];
/** Years back from today, 0 for all there is */
export const YEARS = [1, 3, 5, 10, 0] as const;
export const SCALES = ['normal', 'log', 'percent', 'indexed'] as const;
export type Scale = (typeof SCALES)[number];

/** A company or a figure, and the colour or dash it keeps while others come and go */
export interface Entry {
  id: string;
  slot: number;
}

export interface GraphView {
  symbols: Entry[];
  figures: Entry[];
  period: Period;
  years: number;
  scale: Scale;
  /** A picture for each figure instead of one for all */
  apart: boolean;
  /** The price of the stocks as well */
  price: boolean;
  /** Lines that are not drawn, by their key */
  hidden: string[];
}

export const keyOf = (symbol: string, figure: string): string => `${symbol}|${figure}`;

const freeSlot = (list: readonly Entry[]): number => {
  for (let n = 0; ; n++) if (!list.some((e) => e.slot === n)) return n;
};
/** The list with `id` at its end; the same list when it is there or the list is full. */
export const withEntry = (list: Entry[], id: string): Entry[] => (list.length >= MOST || list.some((e) => e.id === id) ? list : [...list, { id, slot: freeSlot(list) }]);

function readEntries(raw: unknown, good: (id: string) => boolean): Entry[] {
  const out: Entry[] = [];
  for (const x of Array.isArray(raw) ? raw.slice(0, 50) : []) {
    const { id, slot } = (x ?? {}) as Record<string, unknown>;
    if (typeof id !== 'string' || !good(id) || out.length >= MOST || out.some((e) => e.id === id)) continue;
    const own = Number.isInteger(slot) && (slot as number) >= 0 && (slot as number) < MOST && !out.some((e) => e.slot === slot);
    out.push({ id, slot: own ? (slot as number) : freeSlot(out) });
  }
  return out;
}
const isSymbol = (id: string): boolean => /^[^\s|]{1,60}$/.test(id);

/** What is stored may come from another version. */
export function readGraphs(raw: unknown): GraphView {
  const o = (raw ?? {}) as Partial<Record<keyof GraphView, unknown>>;
  return {
    symbols: readEntries(o.symbols, isSymbol),
    figures: o.figures === undefined ? ['TOTAL_REVENUE', 'NET_INCOME'].map((id, slot) => ({ id, slot })) : readEntries(o.figures, (id) => figureOf(id) !== undefined),
    period: PERIODS.find((p) => p === o.period) ?? 'months12',
    years: YEARS.find((n) => n === o.years) ?? 5,
    scale: SCALES.find((s) => s === o.scale) ?? 'normal',
    apart: o.apart === true,
    price: o.price === true,
    hidden: Array.isArray(o.hidden) ? o.hidden.filter((x): x is string => typeof x === 'string' && x.length < 120).slice(0, MOST * (MOST + 1)) : [],
  };
}

const KEY = 'graphs.view';
let first = 'US:AAPL';

export const graphs = {
  /** The company that is shown before one was chosen */
  suggest: (symbol: string | undefined): void => {
    if (symbol?.startsWith('US:')) first = symbol;
  },
  get(): GraphView {
    const raw = prefs.get<unknown>(KEY, undefined);
    const v = readGraphs(raw);
    return raw === undefined ? { ...v, symbols: [{ id: first, slot: 0 }] } : v;
  },
  /** Whether anything was chosen yet */
  chosen: (): boolean => prefs.get<unknown>(KEY, undefined) !== undefined,
  set: (part: Partial<GraphView>): void => {
    const next = { ...graphs.get(), ...part };
    // What is gone is not hidden when it comes back.
    const there = (key: string): boolean => {
      const [symbol, figure] = key.split('|');
      return next.symbols.some((s) => s.id === symbol) && (figure === PRICE || next.figures.some((f) => f.id === figure));
    };
    prefs.set(KEY, { ...next, hidden: next.hidden.filter(there) });
  },
  on: (fn: () => void): Unsub => prefs.on(KEY, fn),
};

/** Stands for the price of the stock among the figures */
export const PRICE = 'PRICE';

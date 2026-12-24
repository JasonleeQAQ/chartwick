import { CURRENCIES, route } from '../../chart/convert/model';
import type { Command } from '../../core/commands';
import type { ContextEntry } from '../../core/contextmenu';
import type { Unsub } from '../../core/events';
import { t } from '../../core/i18n';
import { prefs } from '../../core/store';
import { getBars } from '../../net/api';
import './display-messages';
import { colName, market } from './market';
import { isAbroad, type AbroadId } from './tabs';
import { isNumber, kindOf, type SortId } from './model';
import type { StockRow } from './types';
import { dayText } from './when';

/** What is shown of each row beside its code, and the currency its amounts are in */
export const DISPLAY_PARTS = ['logo', 'name', 'kind', 'currency'] as const;
export type DisplayPart = (typeof DISPLAY_PARTS)[number];
export type Display = Record<DisplayPart, boolean> & { money: string };

/** What is stored may come from another version. */
export function readDisplay(raw: unknown): Display {
  const o = (raw ?? {}) as Partial<Record<keyof Display, unknown>>;
  return { logo: o.logo !== false, name: o.name !== false, kind: o.kind === true, currency: o.currency === true, money: CURRENCIES.find((c) => c === o.money) ?? 'USD' };
}

/** A dollar in the other currency, and the day it was worth that */
interface Rate {
  money: string;
  per: number;
  day: string;
}
const AGE = 3 * 3600_000;
const RETRY = 5 * 60_000;
let rate: Rate | null = null;
let asked = { money: '', at: 0, answered: false };
const waiting = new Set<() => void>();
const tell = (): void => waiting.forEach((f) => f());

/** The last daily close of the pair, the same as in its chart; nothing is guessed when there is none. */
async function learn(money: string): Promise<void> {
  const known = rate?.money === money;
  if (money === 'USD' || (asked.money === money && Date.now() - asked.at < (known ? AGE : RETRY))) return;
  asked = { money, at: Date.now(), answered: false };
  const step = route('USD', money)?.[0];
  const r = step && (await getBars(`FX:${step.pair}`, '1D', { limit: 2 }).catch(() => null));
  if (asked.money !== money) return;
  asked.answered = true;
  const last = r ? r.c[r.c.length - 1] : 0;
  if (r && last > 0) rate = { money, per: step?.op === '*' ? last : 1 / last, day: new Date(r.t[r.t.length - 1]).toISOString().slice(0, 10) };
  tell();
}

export const display = {
  get: (): Display => readDisplay(prefs.get<unknown>('markets.display', undefined)),
  set: (part: Partial<Display>): void => prefs.set('markets.display', { ...display.get(), ...part }),
  /** Also when the rate has come */
  on(fn: () => void): Unsub {
    waiting.add(fn);
    const off = prefs.on('markets.display', fn);
    return () => {
      waiting.delete(fn);
      off();
    };
  },
  /** Asks for the rate if one is needed. */
  refresh: (): void => void learn(display.get().money),
};

/** What the amounts of another country's stocks are in: they are shown as they come. */
const OWN: Record<AbroadId, string> = { hk: 'HKD', cn: 'CNY', jp: 'JPY' };

/** The rate the amounts are shown at, null for dollars: also as long as none is known. */
export function rateNow(): Rate | null {
  if (isAbroad(market.id)) return null;
  const { money } = display.get();
  return money !== 'USD' && rate?.money === money ? rate : null;
}

/** Not amounts, though they are written like some: a rating, an index. The others of the kind are in dollars a share. */
const IN_MONEY = new Set<string>(['momentum', 'ao', 'macd', 'macdSignal', 'macdHist']);
const A_SHARE = /^(epsD|book)\.|^divShare$/;
export function isMoney(id: string): boolean {
  if (!isNumber(id)) return false;
  const kind = kindOf(id);
  // The price of a pair is in what stands behind the stroke.
  if (kind === 'price') return market.id !== 'pairs';
  return kind === 'money' || IN_MONEY.has(id) || A_SHARE.test(id);
}

/** A number of a row as it is shown */
export function amount(id: string, v: number | undefined): number | undefined {
  const r = v === undefined || !isMoney(id) ? null : rateNow();
  return r && v !== undefined ? v * r.per : v;
}

const SIGNS: Record<string, string> = { USD: '$', EUR: '€', GBP: '£', JPY: 'JP¥', CNY: '¥', CNH: 'CNH', HKD: 'HK$', AUD: 'A$', CAD: 'C$', CHF: 'CHF', NZD: 'NZ$' };
const signed = (name: string, sign: string): string => (name.endsWith('$') ? name.slice(0, -1) + sign : `${name} ${sign}`);
/** The name of a column whose amounts are shown in another currency */
export function headName(id: SortId): string {
  const r = rateNow();
  return r && isMoney(id) ? signed(colName(id), SIGNS[r.money] ?? r.money) : colName(id);
}
/** Conditions stay in dollars: that is said where the table is not. */
export const condName = (id: SortId): string => (rateNow() && isMoney(id) && !colName(id).endsWith('$') ? `${colName(id)} $` : colName(id));

/** '1 USD = 0.8521 EUR, Dec 22', '' for dollars */
export function rateText(): string {
  const { money } = display.get();
  if (money === 'USD' || isAbroad(market.id)) return '';
  const r = rateNow();
  if (!r) return asked.money === money && !asked.answered ? '' : t('mkt.money.none', { money });
  return t('mkt.money.rate', { money, per: r.per.toPrecision(5), day: dayText(r.day, !r.day.startsWith(`${new Date().getFullYear()}-`)) });
}

/** What a row is; only what is known for certain */
export function kindText(r: StockRow): string {
  switch (market.id) {
    case 'stocks':
    case 'hk':
    case 'cn':
    case 'jp':
      return t(/\b(ADRs?|ADSs?|Depositary)\b/i.test(r.name) ? 'mkt.kind.adr' : 'mkt.kind.stock');
    case 'funds':
      return t('mkt.kind.fund');
    case 'coins':
      return t(r.sector === 'stable' ? 'mkt.kind.stable' : 'mkt.kind.coin');
    case 'pairs':
      return t(r.sector === 'perp' ? 'mkt.kind.perp' : 'mkt.kind.spot');
    case 'pools':
      return t('mkt.kind.pool');
  }
}
/** The currency the price of a row is shown in */
export const currencyOf = (r: StockRow): string => (market.id === 'pairs' ? (r.quote ?? '') : isAbroad(market.id) ? OWN[market.id] : (rateNow()?.money ?? 'USD'));

/** Behind the name of a row: what it is, and what its price is in */
export function rowNotes(r: StockRow): string {
  const d = display.get();
  return [d.kind && kindText(r), d.currency && currencyOf(r)].filter(Boolean).join(' · ');
}

const part = (raw: unknown): { part?: DisplayPart; money?: string } => (raw ?? {}) as { part?: DisplayPart; money?: string };
export const displayCommands = (): Command[] => {
  const hidden = { category: 'view', hidden: true } as const;
  return [
    { ...hidden, id: 'markets.display', title: 'mkt.display', checked: (raw) => { const p = part(raw).part; return p !== undefined && display.get()[p]; }, run: (raw) => { const p = part(raw).part; if (p) display.set({ [p]: !display.get()[p] }); } },
    { ...hidden, id: 'markets.money', title: 'mkt.money', checked: (raw) => display.get().money === part(raw).money, run: (raw) => display.set({ money: part(raw).money ?? 'USD' }) },
  ];
};

const partEntries = (): ContextEntry[] => DISPLAY_PARTS.map((p) => ({ command: 'markets.display', arg: { part: p }, label: t(`mkt.display.${p}`), icon: '', keepOpen: true }));
const moneyEntries = (): ContextEntry[] => CURRENCIES.map((money) => ({ command: 'markets.money', arg: { money }, label: t(`mkt.money.${money}`), icon: '' }));
/** For the menus of the table and of the tiles */
export const displayEntries = (): ContextEntry[] => [
  { label: 'mkt.display', icon: 'eye', submenu: partEntries() },
  ...(isAbroad(market.id) ? [] : [{ label: 'mkt.money', icon: 'swap', submenu: moneyEntries() }]),
];

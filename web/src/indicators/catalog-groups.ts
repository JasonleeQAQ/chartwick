import { getLang, t } from '../core/i18n';
import type { IndicatorInfo } from '../net/types';
import { favorites, recent } from './chosen';
import { currentId } from './other-names';

// Apart from catalog.ts, which is loaded before the first picture: only the lists of indicators need these.

/** Name and description in the user's language, as far as the catalogue has them */
export const titleOf = (i: IndicatorInfo): string => (getLang() === 'zh' && i.nameZh) || i.name;

export const describe = (i: IndicatorInfo): string => (getLang() === 'zh' && i.descZh) || i.desc || '';

/** A category as it is shown; one that somebody made up keeps its name. */
export const categoryTitle = (name: string): string => {
  const key = `ind.cat.${name}`;
  return t(key) === key ? name || t('ind.other') : t(key);
};

const FIRST = ['favorites', 'recent', 'Featured', 'User Scripts', 'Extra Scripts', 'Moving Averages', 'Channels', 'Trend', 'Oscillators', 'Volatility', 'Volume', 'Patterns', 'Financials'];

/** The ones on most charts, most used first: they come before others that fit what was typed as well. */
const USUAL = [
  'sma', 'ema', 'vwap', 'bollinger', 'rsi', 'macd', 'volume', 'atr', 'supertrend', 'stochastic', 'ichimoku', 'psar', 'kdj', 'stoch_rsi', 'dmi', 'adx', 'cci', 'obv', 'mfi', 'williams_r', 'keltner',
  'donchian', 'vwma', 'wma', 'hma', 'ma_ribbon', 'ma_cross', 'vwap_auto', 'pivots_standard', 'auto_fib_retracement', 'zigzag', 'gaps', 'cmf', 'momentum', 'roc', 'linreg_channel', 'historical_volatility',
];
const usual = new Map(USUAL.map((id, i) => [`lib:${id}`, i]));
/** Scripts of the user, and those somebody added to the server: they are known by name here. */
const own = (i: IndicatorInfo): boolean => i.kind === 'user' || i.kind === 'extra';

/**
 * How well an indicator is meant by what was typed: 0 is its very name or short name, 5 a word somewhere in its description.
 * A usual one, and one of the user's own, counts as one step nearer, unless only its description fits.
 */
export function rankIndicator(i: IndicatorInfo, query: string): number {
  const q = query.trim().toLowerCase();
  const names = [i.short, i.id.slice(i.id.indexOf(':') + 1), i.name, i.nameZh ?? ''].map((x) => x.toLowerCase());
  const alias = (i.alias ?? '').toLowerCase();
  const nearer = usual.has(i.id) || own(i) ? 1 : 0;
  if (names.includes(q)) return 0;
  if (alias.split(/[\s,;/]+/).includes(q) || names.some((n) => n.startsWith(q) || n.endsWith(` ${q}`))) return 2 - nearer;
  if (names.some((n) => n.includes(` ${q}`))) return 3 - nearer;
  if (names.some((n) => n.includes(q)) || alias.includes(q)) return 4 - nearer;
  return 5;
}

/** What is left of a query that names nothing: "EMA20", "5日均线" and "布林带指标" mean the indicator without its length and without the word for one. */
export const loosened = (query: string): string =>
  query
    .toLowerCase()
    .replace(/\d+\s*(日|天|周|月|根|分钟|小时|days?\b|periods?\b|d\b)?|技术指标|指标|曲线|\bindicators?\b/g, ' ')
    .replace(/[-_/()（）,，.。]+/g, ' ')
    .trim();

/**
 * Categories in their fixed order, then any others by name; every word of the query must occur, in either language.
 * With a query the best match is the first line, so that Enter takes it.
 */
export function groupIndicators(all: readonly IndicatorInfo[], query: string): Array<[string, IndicatorInfo[]]> {
  const found = grouped(all, query);
  const less = loosened(query);
  if (!less || less === query.trim().toLowerCase()) return found;
  const named = (l: typeof found, q: string): boolean => l.length > 0 && rankIndicator(l[0][1][0], q) < 5;
  if (named(found, query)) return found;
  const more = grouped(all, less);
  return found.length === 0 || named(more, less) ? more : found;
}

function grouped(all: readonly IndicatorInfo[], query: string): Array<[string, IndicatorInfo[]]> {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const groups = new Map<string, IndicatorInfo[]>();
  const last = recent.list().map(currentId);
  for (const i of all) {
    const hay = `${i.id} ${i.name} ${i.short} ${i.category} ${i.alias ?? ''} ${i.nameZh ?? ''} ${i.desc ?? ''} ${i.descZh ?? ''}`.toLowerCase();
    if (!words.every((w) => hay.includes(w))) continue;
    if (favorites.has(i.id)) groups.set('favorites', [...(groups.get('favorites') ?? []), i]);
    if (words.length === 0 && last.includes(i.id)) groups.set('recent', [...(groups.get('recent') ?? []), i]);
    const list = groups.get(i.category || '') ?? [];
    list.push(i);
    groups.set(i.category || '', list);
  }
  groups.get('recent')?.sort((a, b) => last.indexOf(a.id) - last.indexOf(b.id));
  const rank = (c: string): number => (FIRST.includes(c) ? FIRST.indexOf(c) : FIRST.length);
  const order = ([a]: [string, unknown], [b]: [string, unknown]): number => rank(a) - rank(b) || a.localeCompare(b);
  if (words.length === 0) return Array.from(groups).sort(order);
  const fit = new Map(all.map((i) => [i, rankIndicator(i, query)]));
  const of = (i: IndicatorInfo): number => fit.get(i) ?? 9;
  /** Of those that fit as well: the user's own first, then the usual ones, strategies last */
  const place = (i: IndicatorInfo): number => (own(i) ? -1 : undefined) ?? usual.get(i.id) ?? (i.category === 'Strategies' ? USUAL.length + 1 : USUAL.length);
  const better = (a: IndicatorInfo, b: IndicatorInfo): number => of(a) - of(b) || place(a) - place(b);
  for (const l of groups.values()) l.sort(better);
  return Array.from(groups).sort((a, b) => better(a[1][0], b[1][0]) || order(a, b));
}

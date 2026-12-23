import { getLang } from '../core/i18n';
import type { IndicatorInfo } from '../net/types';
import { favorites, recent } from './catalog';

// Apart from catalog.ts, which is loaded before the first picture: only the lists of indicators need these.

/** Name and description in the user's language, as far as the catalogue has them */
export const titleOf = (i: IndicatorInfo): string => (getLang() === 'zh' && i.nameZh) || i.name;

export const describe = (i: IndicatorInfo): string => (getLang() === 'zh' && i.descZh) || i.desc || '';

const FIRST = ['favorites', 'recent', 'Featured', 'User Scripts', 'Moving Averages', 'Channels', 'Trend', 'Oscillators', 'Volatility', 'Volume', 'Patterns', 'Financials'];

/** How well an indicator is meant by what was typed: 0 is its very name or short name, 5 a word somewhere in its description. */
export function rankIndicator(i: IndicatorInfo, query: string): number {
  const q = query.trim().toLowerCase();
  const names = [i.short, i.id.slice(i.id.indexOf(':') + 1), i.name, i.nameZh ?? ''].map((x) => x.toLowerCase());
  const alias = (i.alias ?? '').toLowerCase();
  if (names.includes(q)) return 0;
  if (alias.split(/[\s,;/]+/).includes(q)) return 1;
  if (names.some((n) => n.startsWith(q))) return 2;
  if (names.some((n) => n.includes(` ${q}`))) return 3;
  if (names.some((n) => n.includes(q)) || alias.includes(q)) return 4;
  return 5;
}

/**
 * Categories in their fixed order, then any others by name; every word of the query must occur, in either language.
 * With a query the best match is the first line, so that Enter takes it.
 */
export function groupIndicators(all: readonly IndicatorInfo[], query: string): Array<[string, IndicatorInfo[]]> {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const groups = new Map<string, IndicatorInfo[]>();
  const last = recent.list();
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
  for (const l of groups.values()) l.sort((a, b) => of(a) - of(b));
  return Array.from(groups).sort((a, b) => of(a[1][0]) - of(b[1][0]) || order(a, b));
}

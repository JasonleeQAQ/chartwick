import { getLang, t } from '../../core/i18n';
import type { Command } from '../../core/commands';
import type { ContextEntry } from '../../core/contextmenu';
import { deepEqual } from '../../core/equal';
import { prefs } from '../../core/store';
import type { Unsub } from '../../core/events';
import type { MenuItem } from '../../ui/menu';
import './countries-messages';
import { market } from './market';
import { screen } from './state';
import type { StockRow } from './types';

/** `GET /api/markets/lists` and the lists of the movers: of one country, '' for all */
export const moversCountry = {
  get: (): string => {
    const v = prefs.get<unknown>('markets.country', '');
    return market.now.countries.find((c) => c === v) ?? '';
  },
  set: (v: string): void => prefs.set('markets.country', v),
  on: (fn: () => void): Unsub => prefs.on('markets.country', fn),
};

/** 'United States', '美国'; the long names of these two are sentences. */
export function countryName(code: string | undefined): string {
  if (!code) return '';
  if (code === 'other') return t('mkt.country.other');
  try {
    return new Intl.DisplayNames([getLang() === 'zh' ? 'zh-CN' : 'en'], { type: 'region', style: code === 'HK' || code === 'MO' ? 'short' : 'long' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** Most are of the first; the others by their names, and last those that are not known. */
export function countriesByName(): string[] {
  const rank = (c: string): number => (c === 'US' ? 0 : c === 'other' ? 2 : 1);
  return market.now.countries
    .map((id) => ({ id, name: countryName(id) }))
    .sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name, getLang() === 'zh' ? 'zh-CN' : 'en'))
    .map((x) => x.id);
}

/** The choices of the condition; any number of them */
export const countryItems = (choice: (label: string, checked: () => boolean, run: () => void) => MenuItem): MenuItem[] => [
  { label: 'mkt.country.all', checked: screen.get().countries.length === 0, run: () => screen.set({ countries: [] }) },
  'separator',
  ...countriesByName().map((c) =>
    choice(countryName(c), () => screen.get().countries.includes(c), () => {
      const { countries } = screen.get();
      screen.set({ countries: market.now.countries.filter((x) => (x === c ? !countries.includes(x) : countries.includes(x))) });
    }),
  ),
];

const read = (raw: unknown): { country?: string } => (raw ?? {}) as { country?: string };
export const countryCommands = (): Command[] => [
  {
    id: 'markets.country',
    title: 'mkt.country',
    category: 'view',
    hidden: true,
    icon: 'filter',
    checked: (raw) => deepEqual(screen.get().countries, [read(raw).country]),
    // A second time shows all again.
    run: (raw) => {
      const want = market.now.countries.filter((c) => c === read(raw).country);
      screen.set({ countries: deepEqual(screen.get().countries, want) ? [] : want });
    },
  },
  { id: 'markets.moversCountry', title: 'mkt.country', category: 'view', hidden: true, checked: (raw) => moversCountry.get() === (read(raw).country ?? ''), run: (raw) => moversCountry.set(read(raw).country ?? '') },
];

/** 'Only United States', for the menu of a row */
export const countryEntry = (r: StockRow): ContextEntry | false => market.now.countries.length > 0 && { command: 'markets.country', arg: { country: r.country ?? 'other' }, label: 'mkt.only.sector', vars: { name: countryName(r.country ?? 'other') } };

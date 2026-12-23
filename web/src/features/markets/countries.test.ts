import { describe, expect, it } from 'vitest';
import file from '../../../../server/internal/markets/countries.txt?raw';
import './page-messages';
import { countriesByName, countryName } from './countries';
import { MARKETS } from './market';
import { COUNTRIES, EMPTY, isFiltered, queryOf, readScreen, unfiltered } from './model';

describe('countries', () => {
  it('are those of the server, and one for what is not known', () => {
    const server = file.split('\n').filter((x) => x && !x.startsWith('#')).map((x) => x.split(' ')[0]);
    expect([...COUNTRIES].sort()).toEqual([...server, 'other'].sort());
  });
  it('have names, the United States first and the unknown last', () => {
    expect([countryName('US'), countryName('HK'), countryName('other'), countryName(undefined)]).toEqual(['United States', 'Hong Kong', 'Country not known', '']);
    const all = countriesByName();
    expect([all[0], all[1], all.at(-1), all.length]).toEqual(['US', 'AR', 'other', COUNTRIES.length]);
  });
  it('are a condition of stocks alone', () => {
    const raw = { countries: ['CA', 'XX', 3, 'US'], index: ['ndx'] };
    const s = readScreen(raw);
    expect([s.countries, s.index, isFiltered(s), isFiltered(unfiltered(s))]).toEqual([['CA', 'US'], ['ndx'], true, false]);
    expect(queryOf(s, { offset: 0, limit: 1 })).toContain('index=ndx&country=CA%2CUS');
    expect(readScreen(raw, MARKETS.funds).countries).toEqual([]);
    // Saved before there were any
    expect(readScreen({ sort: 'cap' })).toEqual(EMPTY);
  });
});

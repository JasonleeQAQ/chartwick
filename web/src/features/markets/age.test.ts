import { afterEach, describe, expect, it } from 'vitest';
import { setLang } from '../../core/i18n';
import { pricesAge } from './format';
import './page-messages';

const NOW = 1_798_075_427;
const age = (r: Parameters<typeof pricesAge>[0]): string => pricesAge(r, NOW * 1000);

describe('how old the prices are', () => {
  afterEach(() => setLang('en'));

  it('goes by the newest trade, not by when the source was asked', () => {
    setLang('en');
    expect(age({ asOf: NOW - 5 })).toBe('just now');
    expect(age({ asOf: NOW - 5, priceAt: NOW - 1464 })).toBe('24 min ago');
    expect(age({ asOf: NOW - 5, priceAt: NOW - 20 })).toBe('just now');
    expect(age({ asOf: 0 })).toBe('');
  });

  it('says of a source that it is late by rule', () => {
    setLang('en');
    expect(age({ asOf: NOW, priceAt: NOW - 1320, late: 20 })).toBe('22 min ago, about 20 min late');
    setLang('zh');
    expect(age({ asOf: NOW, priceAt: NOW - 1320, late: 20 })).toBe('22 分钟前，延迟约 20 分钟');
  });
});

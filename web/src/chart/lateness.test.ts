import { afterEach, expect, test } from 'vitest';
import { setLang } from '../core/i18n';
import type { SymbolInfo } from '../net/types';
import { lateText, tradesText } from './lateness';
import './later-messages';
import './messages';
import { infoRows } from './symbol-info';

afterEach(() => setLang('en'));

const share = { symbol: 'US:RKLB', timezone: 'America/New_York', source: 'Sina' } as SymbolInfo;
// 21 December 2026, half past nine in New York.
const sure = { ...share, tradesFrom: Date.UTC(2026, 11, 21, 14, 30) };

test('says up to when highs and lows may be off, only where that is so', () => {
  setLang('en');
  expect(tradesText(null)).toBe('');
  expect(tradesText(share)).toBe('');
  expect(tradesText(sure)).toContain('before 2026-12-21');
  setLang('zh');
  expect(tradesText(sure)).toContain('2026-12-21 之前');
});

test('it is a row of the symbol information and no lateness', () => {
  setLang('en');
  expect(infoRows(share).some(([k]) => k === 'info.trades')).toBe(false);
  expect(infoRows(sure).find(([k]) => k === 'info.trades')?.[1]).toBe(tradesText(sure));
  expect(lateText(sure)).toEqual({ text: '', tip: '' });
});

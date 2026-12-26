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

const index = { symbol: 'TVC:SPX', timezone: 'America/New_York', source: 'Naver', delay: 'realtime' } as SymbolInfo;

test('says beside the symbol that the ranges of an index are too small, and since when they are not', () => {
  setLang('en');
  expect(lateText(index)).toEqual({ text: '', tip: '' });
  const flat = { ...index, onePrice: true };
  expect(lateText(flat).text).toBe('highs too low, lows too high');
  expect(lateText(flat).tip).toContain('the real range is larger');
  expect(lateText(flat).tip).toContain('daily bars are right');
  expect(infoRows(flat).find(([k]) => k === 'info.trades')?.[1]).toBe(lateText(flat).tip);
  // Midnight of 28 December 2026 in New York.
  const since = { ...flat, rangesFrom: Date.UTC(2026, 11, 28, 5) };
  expect(lateText(since).text).toBe('before 2026-12-28: highs too low, lows too high');
  expect(lateText(since).tip).toContain('From 2026-12-28 on');
  setLang('zh');
  expect(lateText(flat).text).toBe('盘中最高偏低、最低偏高');
  expect(lateText(since).text).toBe('2026-12-28 前：盘中最高偏低、最低偏高');
});

test('stands beside the age, and stays in a replay, which has no age', () => {
  setLang('en');
  const both = { ...index, delay: 15, onePrice: true } as SymbolInfo;
  expect(lateText(both).text).toBe('15 min late · highs too low, lows too high');
  expect(lateText(both, true).text).toBe('highs too low, lows too high');
  expect(lateText({ ...index, delay: 15 } as SymbolInfo, true)).toEqual({ text: '', tip: '' });
});

test('says of a future that its price is no trade', () => {
  setLang('en');
  const future = { ...index, symbol: 'CME:ES', smoothed: true };
  expect(lateText(future).text).toBe('smoothed price');
  expect(lateText(future).tip).toContain('are not trades');
  expect(infoRows(future).find(([k]) => k === 'info.trades')?.[1]).toBe(lateText(future).tip);
});

test('it is a row of the symbol information and no lateness', () => {
  setLang('en');
  expect(infoRows(share).some(([k]) => k === 'info.trades')).toBe(false);
  expect(infoRows(sure).find(([k]) => k === 'info.trades')?.[1]).toBe(tradesText(sure));
  expect(lateText(sure)).toEqual({ text: '', tip: '' });
});

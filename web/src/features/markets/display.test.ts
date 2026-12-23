import { afterEach, describe, expect, it, vi } from 'vitest';
import { prefs } from '../../core/store';
import './page-messages';
import { amount, condName, currencyOf, display, headName, isMoney, kindText, rateNow, rateText, readDisplay } from './display';
import { market } from './market';

const bars = (c: number) => ({ symbol: '', tf: '1D', t: [Date.UTC(2026, 11, 21), Date.UTC(2026, 11, 22)], o: [c, c], h: [c, c], l: [c, c], c: [c - 0.1, c], v: [0, 0], more: false });
const answer = (c: number | null): void => {
  vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify(c === null ? { error: 'x' } : bars(c)), { status: c === null ? 502 : 200, headers: { 'Content-Type': 'application/json' } })));
};

describe('what is shown of a row', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    market.set('stocks');
    prefs.set('markets.display', undefined);
  });
  it('is logo and name until something else is chosen', () => {
    expect(readDisplay(undefined)).toEqual({ logo: true, name: true, kind: false, currency: false, money: 'USD' });
    expect(readDisplay({ logo: false, kind: 1, money: 'XXX' })).toEqual({ logo: false, name: true, kind: false, currency: false, money: 'USD' });
  });
  it('has amounts in dollars until the rate is there', async () => {
    display.set({ money: 'EUR' });
    expect(amount('cap', 100)).toBe(100);
    expect(headName('cap')).toBe('Market cap $');
    answer(1.25);
    display.refresh();
    await vi.waitFor(() => expect(rateNow()?.per).toBeCloseTo(0.8));
    expect(rateNow()?.day).toBe('2026-12-22');
    expect(amount('cap', 100)).toBeCloseTo(80);
    expect(amount('pct', 5)).toBe(5);
    expect(amount('volume', 5)).toBe(5);
    expect([headName('cap'), headName('price'), headName('pct')]).toEqual(['Market cap €', 'Price €', 'Chg %']);
    expect([condName('cap'), condName('price')]).toEqual(['Market cap $', 'Price $']);
    expect(rateText()).toContain('0.80000');
  });
  it('multiplies where the dollar comes first, and stays in dollars without a rate', async () => {
    display.set({ money: 'JPY' });
    answer(150);
    display.refresh();
    await vi.waitFor(() => expect(amount('price', 2)).toBe(300));
    display.set({ money: 'CHF' });
    answer(null);
    display.refresh();
    expect(rateText()).toBe('');
    await vi.waitFor(() => expect(rateText()).toContain('No rate for CHF'));
    expect(amount('price', 2)).toBe(2);
    expect(headName('price')).toBe('Price');
  });
  it('leaves the price of a pair in what it is priced in', () => {
    market.set('pairs');
    expect([isMoney('price'), isMoney('turnover')]).toEqual([false, true]);
    expect(currencyOf({ symbol: 'X', name: '', quote: 'USDT' })).toBe('USDT');
  });
  it('says what a row is', () => {
    expect(kindText({ symbol: 'US:BABA', name: 'Alibaba Group Holding Ltd ADR' })).not.toBe(kindText({ symbol: 'US:AAPL', name: 'Apple Inc' }));
    expect(kindText({ symbol: 'US:AMD', name: 'Adrian Metals' })).toBe(kindText({ symbol: 'US:AAPL', name: 'Apple Inc' }));
  });
});

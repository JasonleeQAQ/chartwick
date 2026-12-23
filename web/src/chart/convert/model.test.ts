import { describe, expect, it } from 'vitest';
import { converted, currenciesOf, inCurrency, inUnit, ownCurrency, route, unitsOf } from './model';

describe('currencies', () => {
  it('takes the pair there is, the right way round, or goes by the dollar', () => {
    expect(inCurrency('US:AAPL', 'USD', 'JPY')).toBe('US:AAPL*FX:USDJPY');
    expect(inCurrency('US:AAPL', 'USD', 'EUR')).toBe('US:AAPL/FX:EURUSD');
    expect(inCurrency('HKEX:700', 'HKD', 'CNY')).toBe('HKEX:700/FX:USDHKD*FX:USDCNY');
    expect(inCurrency('TSE:7203', 'JPY', 'EUR')).toBe('TSE:7203/FX:EURJPY');
    expect(route('KRW', 'USD')).toBeNull();
  });

  it('knows from the shown one what the market trades in, and goes back there', () => {
    expect(ownCurrency('US:AAPL/FX:EURUSD', 'EUR')).toBe('USD');
    expect(ownCurrency('HKEX:700/FX:USDHKD*FX:USDCNY', 'CNY')).toBe('HKD');
    expect(inCurrency('US:AAPL/FX:EURUSD', 'EUR', 'USD')).toBe('US:AAPL');
    expect(inCurrency('US:AAPL/FX:EURUSD', 'EUR', 'JPY')).toBe('US:AAPL*FX:USDJPY');
  });

  it('offers nothing where the currency is not known, has no pair, or the symbol is an expression of another kind', () => {
    expect([currenciesOf('CBOE:VIX', ''), currenciesOf('KRX:005930', 'KRW'), currenciesOf('US:AAPL/US:MSFT', 'USD'), currenciesOf('US:A-US:B', 'USD')]).toEqual([[], [], [], []]);
    expect(currenciesOf('HKEX:700', 'HKD').slice(0, 3)).toEqual(['HKD', 'USD', 'EUR']);
  });
});

describe('units', () => {
  it('goes from one to the other and back', () => {
    expect(inUnit('CME:GC', 'g')).toBe('CME:GC/31.1034768');
    expect(inUnit('CME:GC', 'kg')).toBe('CME:GC*32.15074657');
    expect(inUnit('SHFE:au', 'ozt')).toBe('SHFE:au*31.1034768');
    expect(inUnit('CME:CL', 'gal')).toBe('CME:CL/42');
    for (const u of ['g', 'kg', 'lb', 't']) expect(unitsOf(inUnit('CME:SI', u)!)?.now).toBe(u);
    expect(inUnit('CME:GC*32.15074657', 'ozt')).toBe('CME:GC');
  });

  it('keeps the currency, and the currency keeps the unit', () => {
    expect(inUnit('CME:GC*FX:USDCNH', 'g')).toBe('CME:GC*FX:USDCNH/31.1034768');
    expect(inCurrency('CME:GC/31.1034768', 'USD', 'CNH')).toBe('CME:GC*FX:USDCNH/31.1034768');
    expect(unitsOf('CME:GC*FX:USDCNH/31.1034768')).toEqual({ list: ['ozt', 'g', 'kg', 'lb', 't'], own: 'ozt', now: 'g' });
  });

  it('is only for goods', () => {
    expect([unitsOf('US:GLD'), unitsOf('CME:NQ'), unitsOf('CME:GC/2')]).toEqual([null, null, null]);
  });
});

describe('what a symbol converts', () => {
  const prices: Record<string, number> = { 'FX:USDJPY': 150, 'FX:EURUSD': 1.25, 'FX:USDHKD': 8, 'FX:USDCNY': 7 };
  const now = (symbol: string): unknown => {
    const x = converted(symbol);
    return x && [x.market, x.text, x.pairs.length, x.rate((p) => prices[p])];
  };

  it('tells the market, what the prices are in, and the rate of now', () => {
    expect(now('US:AAPL*FX:USDJPY')).toEqual(['US:AAPL', 'JPY', 1, 150]);
    expect(now('US:AAPL/FX:EURUSD')).toEqual(['US:AAPL', 'EUR', 1, 0.8]);
    expect(now('HKEX:700/FX:USDHKD*FX:USDCNY')).toEqual(['HKEX:700', 'CNY', 2, 0.875]);
    expect(now('CME:GC/31.1034768')).toEqual(['CME:GC', 'g', 0, 1 / 31.1034768]);
    expect(converted('CME:GC*FX:USDCNH*32.15074657')?.text).toBe('CNH/kg');
  });

  it('has no rate without the price of a pair, and nothing to say of other symbols', () => {
    expect(converted('US:AAPL*FX:USDJPY')?.rate(() => undefined)).toBeNull();
    expect(['US:AAPL', 'US:AAPL/US:MSFT', 'US:AAPL*2', 'US:AAPL*FX:USDJPY*2', '1/FX:EURUSD', 'US:AAPL+FX:USDJPY'].map(now)).toEqual([null, null, null, null, null, null]);
  });
});

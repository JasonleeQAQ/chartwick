import { describe, expect, it } from 'vitest';
import './messages';
import { formatCompactNames, formatFraction, formatPct, formatPrice, formatVolume, shortSymbol } from './format';

describe('formatting', () => {
  it('formats prices, percents, volumes and symbols', () => {
    expect(formatPrice(725.96)).toBe('725.96');
    expect(formatPrice(7123.45)).toBe('7,123.45');
    expect(formatPrice(0.05231)).toBe('0.0523');
    expect(formatPrice(1.23456, 4)).toBe('1.2346');
    expect(formatPrice(NaN)).toBe('—');
    expect(formatPct(0.01234)).toBe('+1.23%');
    expect(formatPct(-0.005)).toBe('-0.50%');
    expect(formatVolume(1_500_000)).toBe('1.50M');
    expect(formatVolume(-7_230_000)).toBe('-7.23M');
    expect(formatVolume(NaN)).toBe('0');
    expect(shortSymbol('US:SPY')).toBe('SPY');
    expect(shortSymbol('BTCUSDT')).toBe('BTCUSDT');
  });

  it('writes prices in fractions', () => {
    expect(formatFraction(110.5, 32)).toBe("110'16");
    expect(formatFraction(110.03125, 32)).toBe("110'01");
    expect(formatFraction(-0.25, 4)).toBe("-0'1");
    expect(formatFraction(-0.001, 4)).toBe("0'0");
    expect(formatFraction(1234.999, 128)).toBe("1,235'000");
    expect(formatFraction(NaN, 8)).toBe('—');
  });

  it('formats the compact indicator summary for phones', () => {
    expect(formatCompactNames([])).toBe('');
    expect(
      formatCompactNames([
        { name: 'ST', visible: true },
        { name: 'VWAP Stdev Bands v2', visible: true },
        { name: 'RSI', visible: false },
      ]),
    ).toBe('ST · VWAP Stdev Ba… · RSI (off)');
    expect(formatCompactNames([{ name: 'Exponential Moving Average', visible: true }])).toBe('Exponential Moving Average');
  });
});

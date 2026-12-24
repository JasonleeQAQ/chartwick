import { describe, expect, it } from 'vitest';
import type { IndicatorInfo } from '../net/types';
import { groupIndicators, rankIndicator } from './catalog-groups';

const info = (id: string, name: string, short: string, category: string, more: Partial<IndicatorInfo> = {}): IndicatorInfo =>
  ({ id: `lib:${id}`, name, short, category, kind: 'builtin', pane: 'separate', inputs: [], ...more }) as unknown as IndicatorInfo;

const LIST = [
  info('momentum_divergence', 'Momentum Divergence', 'KD', 'Featured', { desc: 'Momentum and RSI against the price' }),
  info('dema', 'Double Exponential Moving Average', 'DEMA', 'Moving Averages', { desc: 'Two EMA combined' }),
  info('ema', 'Exponential Moving Average', 'EMA', 'Moving Averages'),
  info('stochrsi', 'Stochastic RSI', 'Stoch RSI', 'Oscillators'),
  info('rsi', 'Relative Strength Index', 'RSI', 'Oscillators', { nameZh: '相对强弱指数' }),
  info('bb', 'Bollinger Bands', 'BB', 'Channels', { alias: 'boll, 布林' }),
];

describe('finding an indicator', () => {
  const first = (q: string): string | undefined => groupIndicators(LIST, q)[0]?.[1][0]?.id;

  it('has the one whose name was typed first, not one that mentions it', () => {
    expect(first('rsi')).toBe('lib:rsi');
    expect(first('ema')).toBe('lib:ema');
    expect(first('EMA ')).toBe('lib:ema');
    expect(first('相对')).toBe('lib:rsi');
    expect(first('boll')).toBe('lib:bb');
    expect(first('exponential moving average')).toBe('lib:ema');
    expect(groupIndicators(LIST, 'rsi').map(([c]) => c)).toEqual(['Oscillators', 'Featured']);
  });

  it('has the user’s own script before one that only has the word among its other names', () => {
    const list = [
      info('zigzag', 'Zig Zag', 'ZigZag', 'Trend', { alias: 'swing reversal deviation' }),
      info('stddev', 'Standard Deviation', 'StdDev', 'Volatility', { alias: 'stdev' }),
      info('supertrend', 'Supertrend', 'Supertrend', 'Trend'),
      info('vwap', 'Volume Weighted Average Price', 'VWAP', 'Volume'),
      ...['Reversal Bands of Mine', 'Stdev of Mine', 'Supertrend'].map((name) => ({ ...info(name, name, name.slice(0, 13), 'Featured'), id: `user:${name}`, kind: 'user' as const })),
    ];
    const at = (q: string): string | undefined => groupIndicators(list, q)[0]?.[1][0]?.id;
    expect(['reversal', 'stdev', 'supertrend'].map(at)).toEqual(['user:Reversal Bands of Mine', 'user:Stdev of Mine', 'user:Supertrend']);
    expect(at('vwap'), 'the very name still goes first').toBe('lib:vwap');
  });

  it('keeps the fixed order of the categories without a query', () => {
    expect(groupIndicators(LIST, '').map(([c]) => c)).toEqual(['Featured', 'Moving Averages', 'Channels', 'Oscillators']);
  });

  it('ranks names before words of a description', () => {
    const tsi = info('trend_strength_index', 'Trend Strength Index', 'Trend Str', 'Trend', { desc: 'Correlation with time' });
    expect(['trend str', 'trend', 'index', 'strength', 'dex', 'time'].map((q) => rankIndicator(tsi, q))).toEqual([0, 2, 2, 3, 4, 5]);
    expect(['rsi', 'relative', 'strength', 'dex', 'momentum'].map((q) => rankIndicator(LIST[4], q)), 'a usual one is a step nearer').toEqual([0, 1, 2, 3, 5]);
  });

  it('has the usual ones first and strategies last where several fit as well', () => {
    const ma = (id: string, name: string, category = 'Moving Averages'): IndicatorInfo => info(id, name, id, category, { alias: '均线', desc: 'of 50 days' });
    const list = [ma('strat_sar', 'SAR Strategy', 'Strategies'), ma('alma', 'Arnaud Legoux Moving Average'), ma('ema', 'Exponential Moving Average'), ma('sma', 'Simple Moving Average'), ma('psar', 'Parabolic SAR', 'Trend')];
    const ids = (q: string): string[] => groupIndicators(list, q).flatMap(([, l]) => l.map((i) => i.id.slice(4)));
    expect(ids('moving average')).toEqual(['sma', 'ema', 'alma']);
    expect(ids('sar')).toEqual(['psar', 'strat_sar']);
    expect(ids('均线')).toEqual(['sma', 'ema', 'alma', 'psar', 'strat_sar']);
  });

  it('forgives a length or the word for an indicator, where nothing is called that', () => {
    for (const q of ['ema20', 'EMA 200', '200 ema', '50 day exponential moving average', 'EMA指标', 'ema(9)']) expect(first(q), q).toBe('lib:ema');
    expect(first('布林指标')).toBe('lib:bb');
    expect(first('20')).toBeUndefined();
    expect(groupIndicators([info('volume_24h', '24-hour Volume', '24h Vol', 'Volume'), info('volume', 'Volume', 'Vol', 'Volume')], '24-hour volume').flatMap(([, l]) => l).length).toBe(1);
  });
});

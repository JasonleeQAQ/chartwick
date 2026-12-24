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

  it('keeps the fixed order of the categories without a query', () => {
    expect(groupIndicators(LIST, '').map(([c]) => c)).toEqual(['Featured', 'Moving Averages', 'Channels', 'Oscillators']);
  });

  it('ranks names before words of a description', () => {
    expect(['rsi', 'relative', 'strength', 'dex', 'momentum'].map((q) => rankIndicator(LIST[4], q))).toEqual([0, 2, 3, 4, 5]);
  });
});

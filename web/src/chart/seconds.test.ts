import { describe, expect, it } from 'vitest';
import { fitting, likelySeconds } from './seconds';

describe('bars of seconds', () => {
  it('who has them, by the name', () => {
    expect(['BTCUSDT', 'BTCUSDT/ETHUSDT', 'SHFE:au', 'CZCE:SR605', '1/BTCUSDT'].map(likelySeconds)).toEqual([true, true, true, true, true]);
    expect(['US:NVDA', 'TVC:SPX', 'CME:NQ', 'BTCUSDT.P', 'BYBIT:BTCUSDT', 'BTCUSDT/US:NVDA', 'Oanda:XAUUSD', 'BTCUSDT.P/ETHUSDT'].map(likelySeconds)).toEqual(Array(8).fill(false));
  });

  it('what stands in for them', () => {
    expect([fitting('5s', false), fitting('5s', true), fitting('5m', false)]).toEqual([{ tf: '1m', kept: '5s' }, { tf: '5s' }, { tf: '5m' }]);
  });
});

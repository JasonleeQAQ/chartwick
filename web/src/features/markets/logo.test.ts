// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { picturesOf } from '../../ui/logos/which';
import { setPainter } from '../../ui/symbol-logo';
import { rowLogo } from './logo';

describe('the picture of a row', () => {
  const asked: string[] = [];
  setPainter((_, symbol) => void asked.push(symbol));
  const of = (r: Partial<Parameters<typeof rowLogo>[0]>): string[] => {
    asked.length = 0;
    rowLogo({ symbol: '', name: '', ...r });
    return picturesOf(asked[0]);
  };

  it('is asked for by the symbol of a stock', () => expect(of({ symbol: 'US:AAPL' })).toEqual(['/api/logo/US%3AAAPL']));
  it('is none for a pool, where anyone may use the name', () => {
    expect(of({ symbol: 'POOL:eth:0x88', code: 'SOL/WETH' })).toEqual([]);
  });
  it('is not another coin’s of the same code', () => {
    expect(of({ symbol: 'COIN:sol-wormhole', code: 'SOL', rank: 720 })).toEqual([]);
    expect(of({ symbol: 'COIN:susd', code: 'SUSD', rank: 800 })).toEqual([]);
    expect(of({ symbol: 'COIN:x', code: 'SOL' })).toEqual([]);
  });
});

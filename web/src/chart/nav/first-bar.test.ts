import { describe, expect, it } from 'vitest';
import { reachesFurther } from './first-bar';

describe('the interval that goes back further', () => {
  const asked: string[] = [];
  const from = (start: Record<string, number>) => async (tf: string, before: number) => {
    asked.push(tf);
    return start[tf] <= before ? 1 : 0;
  };
  it('is the shortest longer one with older bars', async () => {
    const first = 1_797_626_160;
    expect(await reachesFurther('3m', first, from({ '5m': first - 14 * 86_400 }))).toBe('5m');
    expect(await reachesFurther('1m', first, from({ '5m': first, '15m': first - 3600, '1h': first - 90 * 86_400 }))).toBe('1h');
    asked.length = 0;
    expect(await reachesFurther('15m', first, from({ '1h': first, '1D': 0 }))).toBe('1D');
    expect(asked).toEqual(['1h', '1D']);
    expect(await reachesFurther('4h', first, from({ '1D': first }))).toBeNull();
  });
});

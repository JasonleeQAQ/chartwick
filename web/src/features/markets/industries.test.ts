import { expect, it } from 'vitest';
import list from '../../../../server/internal/markets/sectors.txt?raw';
import { INDUSTRIES_ZH } from './industries';

it('every industry the server knows has a Chinese name, and no other', () => {
  const known = new Set(
    list
      .split('\n')
      .filter((l) => l && !l.startsWith('#'))
      .map((l) => l.split('|')[2])
      .filter(Boolean),
  );
  expect(known.size).toBeGreaterThan(100);
  expect([...known].filter((i) => !(i in INDUSTRIES_ZH))).toEqual([]);
  expect(Object.keys(INDUSTRIES_ZH).filter((i) => !known.has(i))).toEqual([]);
});

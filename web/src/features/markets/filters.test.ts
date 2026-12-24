// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { isUsed, without } from './filters';
import { market } from './market';
import type { Screen } from './model';

it('takes away one filter or one condition, and leaves the others', () => {
  const s: Screen = { ...market.now.empty, sectors: ['tech'], list: 'wl', where: [{ col: 'pct', from: 1 }, { col: 'cap', from: 1e9 }] };
  expect(['sector', 'list', 'index', 'pct', 'pe'].map((x) => isUsed(s, x))).toEqual([true, true, false, true, false]);
  expect(without(s, 'sector')).toEqual({ sectors: [] });
  expect(without(s, 'list')).toEqual({ list: '' });
  expect(without(s, 'pct')).toEqual({ where: [{ col: 'cap', from: 1e9 }] });
});

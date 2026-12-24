import { expect, it } from 'vitest';
import type { AlertCondition } from '../../net/types';
import { asTyped, type ConditionHost } from './condition';

it('keeps what was typed into one field when the next one is typed into', () => {
  let saved: AlertCondition | null = null;
  const given: AlertCondition = { left: { type: 'price' }, op: 'moving_pct', right: { type: 'value', value: 1 }, bars: 10 };
  const { c, x } = asTyped({ change: (next: AlertCondition) => (saved = next) } as unknown as ConditionHost, given);
  x.change({ ...c, right: { type: 'value', value: 5 } }, true);
  x.change({ ...c, bars: 1 }, true);
  expect(saved).toEqual({ left: { type: 'price' }, op: 'moving_pct', right: { type: 'value', value: 5 }, bars: 1 });
  expect(given.bars).toBe(10);
  const { bars: _, ...without } = c;
  x.change(without);
  expect(saved).not.toHaveProperty('bars');
  expect(c).not.toHaveProperty('bars');
});

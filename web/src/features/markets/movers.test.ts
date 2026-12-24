// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { inOrder } from './movers';
import type { GroupRow } from './types';

it('sectors whose figure is not known come last either way', () => {
  const list = [{ id: 'a', pe: 20 }, { id: 'b' }, { id: 'c', pe: 10 }] as GroupRow[];
  expect(inOrder(list, { by: 'pe', up: true }).map((g) => g.id)).toEqual(['c', 'a', 'b']);
  expect(inOrder(list, { by: 'pe', up: false }).map((g) => g.id)).toEqual(['a', 'c', 'b']);
});

// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { commands } from '../../core/commands';
import { registerPageMenus } from './menus';

it('takes keys only while the page is open', () => {
  const ids = ['markets.save', 'markets.undo', 'markets.redo', 'markets.bar', 'markets.columnsMenu'];
  const there = (): string[] => ids.filter((id) => commands.get(id));
  expect(there()).toEqual([]);
  const off = registerPageMenus(() => null);
  expect(there()).toEqual(ids);
  off();
  expect(there()).toEqual([]);
});

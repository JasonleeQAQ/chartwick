import { expect, it } from 'vitest';
import { dropAt } from './drag';

const pane = (id: string, top: number, height: number) => ({ id, top, height, left: 50, width: 800 });
const rects = [pane('main', 0, 400), pane('a', 401, 100), pane('b', 502, 100)];
const at = (x: number, y: number, own = 'main', alone = false) => dropAt(rects, x, y, 900, own, alone);

it('goes into the pane it is let go over', () => {
  expect(at(300, 450)).toEqual({ to: 'pane', pane: 'a' });
  expect(at(300, 200)).toBeNull();
  expect(at(300, 200, 'a')).toEqual({ to: 'pane', pane: 'main' });
});

it('makes a new pane at an edge, the same one from both sides', () => {
  expect(at(300, 395)).toEqual({ to: 'new', pane: 'main', below: true });
  expect(at(300, 405)).toEqual({ to: 'new', pane: 'main', below: true });
  expect(at(300, 3)).toEqual({ to: 'new', pane: 'main', below: false });
  expect(at(300, 600)).toEqual({ to: 'new', pane: 'b', below: true });
});

it('does nothing where one that has its pane to itself is already', () => {
  expect(at(300, 395, 'a', true)).toBeNull();
  expect(at(300, 498, 'a', true)).toBeNull();
  expect(at(300, 505, 'a', true)).toBeNull();
  expect(at(300, 600, 'a', true)).toEqual({ to: 'new', pane: 'b', below: true });
  expect(at(300, 3, 'a', true)).toEqual({ to: 'new', pane: 'main', below: false });
});

it('goes to a scale of its own pane', () => {
  expect(at(20, 200)).toEqual({ to: 'scale', pane: 'main', side: 'left' });
  expect(at(870, 200)).toEqual({ to: 'scale', pane: 'main', side: 'right' });
  expect(at(870, 450)).toEqual({ to: 'pane', pane: 'a' });
  expect(at(950, 200)).toBeNull();
  expect(at(300, 700)).toBeNull();
});

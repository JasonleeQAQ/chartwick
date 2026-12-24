import { expect, it } from 'vitest';
import { roomOf } from './keyboard';

const view = (height: number, offsetTop = 0, scale = 1) => ({ height, offsetTop, scale });

it('says what the keyboard leaves of the page', () => {
  expect(roomOf(844, view(508))).toEqual({ keys: 336, top: 0, height: 508 });
  // Safari has pushed the page up to show the field.
  expect(roomOf(844, view(508, 200))).toEqual({ keys: 136, top: 200, height: 508 });
});

it('a bar of the browser is no keyboard, nor is a page made larger', () => {
  expect(roomOf(844, view(844))).toBeNull();
  expect(roomOf(844, view(790))).toBeNull();
  expect(roomOf(844, view(422, 100, 2))).toBeNull();
});

// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { prefs } from '../../core/store';
import { options } from './options';

afterEach(() => vi.unstubAllGlobals());

it('keeps the buy and sell buttons off a phone unless asked for', () => {
  vi.stubGlobal('innerWidth', 1440);
  expect(options.flag('buttons')).toBe(true);
  vi.stubGlobal('innerWidth', 390);
  expect(options.flag('buttons')).toBe(false);
  expect(options.flag('confirm')).toBe(true);
  options.setFlag('buttons', true);
  expect(prefs.get('paper.buttons', false)).toBe(true);
  expect(options.flag('buttons')).toBe(true);
});

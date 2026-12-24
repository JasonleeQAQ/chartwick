// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { waiting } from '../core/waiting';
import { ApiError } from '../net/api';
import { clearToasts } from '../ui/toast';
import { sayKept } from './kept';

const shown = (): string[] => Array.from(document.querySelectorAll('.toast'), (el) => el.textContent?.trim() ?? '');
let off = (): void => undefined;

beforeEach(() => {
  vi.useFakeTimers();
  off = sayKept();
});
afterEach(() => {
  off();
  waiting.parts.clear();
  clearToasts();
  vi.useRealTimers();
});

it('says nothing of a server that is back at once', () => {
  waiting.set('state', new TypeError('no connection'));
  vi.advanceTimersByTime(3000);
  waiting.set('state', null);
  vi.advanceTimersByTime(10_000);
  expect(shown()).toEqual([]);
});

it('says once why changes wait, and when they are stored', () => {
  waiting.set('state', new TypeError('no connection'));
  waiting.set('layout/a', new TypeError('no connection'));
  vi.advanceTimersByTime(5000);
  expect(shown()).toEqual([expect.stringContaining('cannot be reached')]);
  waiting.set('state', new ApiError(500, 'the state could not be written', undefined, { disk: 'full' }));
  waiting.set('layout/a', new ApiError(500, 'document store error', undefined, { disk: 'full' }));
  expect(shown()).toEqual([expect.stringContaining('disk of the server is full')]);
  document.querySelector<HTMLElement>('.toast .icon-btn')?.click();
  waiting.set('state', new ApiError(500, 'the state could not be written', undefined, { disk: 'full' }));
  expect(shown()).toEqual([]); // read and closed
  waiting.set('state', null);
  expect(shown()).toEqual([]);
  waiting.set('layout/a', null);
  expect(shown()).toEqual(['Your changes are stored']);
});

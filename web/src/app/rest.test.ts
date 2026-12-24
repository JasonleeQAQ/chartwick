// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { quotes } from '../net/market';
import { registerRest } from './rest';

afterEach(() => vi.useRealTimers());

it('asks for no quotes a minute after the page was hidden, and at once when it is seen again', () => {
  vi.useFakeTimers();
  const rest = vi.spyOn(quotes, 'rest');
  let hidden = false;
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
  const turn = (to: boolean): void => {
    hidden = to;
    document.dispatchEvent(new Event('visibilitychange'));
  };
  const off = registerRest();
  turn(true);
  vi.advanceTimersByTime(59_000);
  turn(false);
  expect(rest).not.toHaveBeenCalledWith(true);
  turn(true);
  vi.advanceTimersByTime(60_000);
  expect(rest).toHaveBeenLastCalledWith(true);
  turn(false);
  expect(rest).toHaveBeenLastCalledWith(false);
  off();
  turn(true);
  vi.advanceTimersByTime(60_000);
  expect(rest).toHaveBeenLastCalledWith(false);
});

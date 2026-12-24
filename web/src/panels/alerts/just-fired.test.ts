// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';
import type { AlertItem, AlertLogEntry } from '../../net/types';
import { byDrawing } from './drawing-bells';
import { justFired, onFired, SHOWN_FOR } from './just-fired';
import { alerts } from './service';

beforeEach(() => {
  vi.useFakeTimers();
  return () => void vi.useRealTimers();
});

const done = (id: string): AlertItem =>
  ({ id, symbol: 'US:SPY', enabled: false, status: 'triggered', conditions: [{ left: { type: 'price' }, op: 'crossing', right: { type: 'drawing', drawing: { id: 'line' } } }] }) as unknown as AlertItem;
const fire = (alertId: string, more: Partial<AlertLogEntry> = {}): void => alerts.events.emit('log', { entry: { id: 'e', alertId, symbol: 'US:SPY', ...more } as AlertLogEntry, fresh: true });

it('keeps an alert that is over on the chart for some seconds after it fired', () => {
  let drawn = 0;
  const off = onFired(() => 'US:SPY', () => drawn++);
  const onChart = (id: string): number => byDrawing([done(id)], 'US:SPY', true).size;
  expect(onChart('a')).toBe(0);
  fire('a');
  expect([justFired('a'), onChart('a'), drawn]).toEqual([true, 1, 1]);
  vi.advanceTimersByTime(SHOWN_FOR - 1);
  expect([onChart('a'), drawn]).toEqual([1, 1]); // steady: nothing is drawn anew in between
  vi.advanceTimersByTime(1);
  expect([onChart('a'), drawn]).toEqual([0, 2]);

  fire('b', { problem: { code: 'script_error', message: 'x' } });
  expect(justFired('b')).toBe(false);
  fire('c', { symbol: 'US:META' });
  expect(drawn).toBe(2);
  alerts.events.emit('log', { entry: { id: 'e', alertId: 'd' } as AlertLogEntry }); // what became of its webhook
  expect(justFired('d')).toBe(false);
  off();
});

it('is filled again, and as long, when it fires once more', () => {
  const off = onFired(() => 'US:SPY', () => undefined);
  fire('a');
  vi.advanceTimersByTime(SHOWN_FOR - 1000);
  fire('a');
  vi.advanceTimersByTime(2000);
  expect(justFired('a')).toBe(true);
  off();
  expect(vi.getTimerCount()).toBe(0);
});

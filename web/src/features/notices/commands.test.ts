// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { AlertLogEntry } from '../../net/types';
import { alerts } from '../../panels/alerts/service';
import { toast } from '../../ui/toast';
import { registerNotices } from './commands';
import { notices } from './log';

const fired = (id: string, status: string): AlertLogEntry =>
  ({ id, alertId: 'a', symbol: 'US:TEST', name: 'Mine', message: 'm', firedAt: 1, notify: {}, webhook: { status, error: 'timeout' } }) as unknown as AlertLogEntry;

let off: () => void;
beforeEach(() => {
  document.body.innerHTML = '<button data-open="notices"></button>';
  off = registerNotices();
});
afterEach(() => {
  off();
  notices.clear();
});

it('keeps errors and what says so, not the answers to a click', () => {
  toast({ title: 'copied' });
  toast({ title: 'broken', kind: 'error' });
  toast({ title: 'broken, but known', kind: 'error', keep: false });
  toast({ title: 'filled', keep: true });
  toast({ title: 'fired', kind: 'alert' });
  expect(notices.list.map((n) => n.title)).toEqual(['filled', 'broken']);
  expect(document.querySelector<HTMLElement>('[data-open]')?.dataset.count).toBe('2');
  notices.markRead();
  expect(document.querySelector<HTMLElement>('[data-open]')?.dataset.count).toBeUndefined();
});

it('tells once of a webhook that did not get through', () => {
  alerts.events.emit('log', { entry: fired('1', 'pending'), fresh: true });
  alerts.events.emit('log', { entry: fired('1', 'failed') });
  alerts.events.emit('log', { entry: fired('1', 'failed') });
  alerts.events.emit('log', { entry: fired('2', 'ok') });
  expect(notices.list.map((n) => [n.title, n.times, n.bad])).toEqual([['Webhook of “Mine”', 1, true]]);
});

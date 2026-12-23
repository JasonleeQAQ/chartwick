import { beforeEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  listAlerts: vi.fn(async () => [] as unknown[]),
  getAlertsLog: vi.fn(async () => ({ entries: [] as unknown[], total: 0 })),
}));
vi.mock('../../net/api', async (real) => ({ ...(await real<object>()), ...api }));

import { socket } from '../../net/market';
import { alerts } from './service';

beforeEach(() => {
  vi.useFakeTimers();
  return () => void vi.useRealTimers();
});

it('asks again once connected, the first time too', async () => {
  const stop = alerts.start();
  await vi.advanceTimersByTimeAsync(500);
  expect(api.listAlerts).toHaveBeenCalledTimes(1);

  // It fired after the list was read and before the server knew this tab.
  api.listAlerts.mockResolvedValue([{ id: 'a', status: 'triggered', enabled: false }]);
  socket.events.emit('status', 'connecting');
  await vi.advanceTimersByTimeAsync(500);
  expect(api.listAlerts).toHaveBeenCalledTimes(1);
  socket.events.emit('status', 'connected');
  await vi.advanceTimersByTimeAsync(500);
  expect(api.listAlerts).toHaveBeenCalledTimes(2);
  expect(alerts.get('a')?.status).toBe('triggered');

  stop();
  socket.events.emit('status', 'connected');
  await vi.advanceTimersByTimeAsync(500);
  expect(api.listAlerts).toHaveBeenCalledTimes(2);
});

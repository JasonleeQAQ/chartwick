import { beforeEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ getPush: vi.fn(), putPush: vi.fn(), deletePush: vi.fn(), testPush: vi.fn() }));
vi.mock('./api', () => api);

import { ApiError } from '../../net/api';
import { push } from './service';

const KEYS = ['BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8', 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4'];
const own = { id: 's1', service: 'Google', agent: '', current: true, createdAt: 1 };

/** What the browser has: a subscription made for a key, or none. */
let has: ReturnType<typeof make> | null;
const make = (key: Uint8Array) => ({ options: { applicationServerKey: key.slice().buffer }, unsubscribe: vi.fn(async () => { has = null; return true; }) });
const subscribe = vi.fn(async (o: { applicationServerKey: Uint8Array }) => (has = make(o.applicationServerKey)));

beforeEach(() => {
  has = null;
  vi.clearAllMocks();
  api.putPush.mockResolvedValue({ ok: true });
  const PushManager = class {};
  vi.stubGlobal('Notification', { permission: 'granted' });
  vi.stubGlobal('PushManager', PushManager);
  vi.stubGlobal('window', { isSecureContext: true, PushManager, Notification });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  const registration = { pushManager: { getSubscription: async () => has, subscribe } };
  vi.stubGlobal('navigator', { userAgent: '', maxTouchPoints: 0, serviceWorker: { getRegistration: async () => registration, ready: Promise.resolve(registration) } });
  return () => vi.unstubAllGlobals();
});

it('tells the server the address it has, and asks the browser for nothing', async () => {
  api.getPush.mockResolvedValue({ key: KEYS[0], devices: [own] });
  await subscribe({ applicationServerKey: (await import('./support')).keyBytes(KEYS[0]) });
  subscribe.mockClear();
  await push.resume();
  expect(subscribe).not.toHaveBeenCalled();
  expect(api.putPush).toHaveBeenCalledWith(has, expect.any(String), true);
  expect(push.here).toBe(true);
});

it('gets another address when the server has another key, or the browser has lost its own', async () => {
  api.getPush.mockResolvedValue({ key: KEYS[0], devices: [own] });
  await push.resume();
  const first = has;
  expect(first).not.toBeNull();
  api.getPush.mockResolvedValue({ key: KEYS[1], devices: [own] });
  await push.resume();
  expect(first?.unsubscribe).toHaveBeenCalled();
  expect(subscribe).toHaveBeenCalledTimes(2);
  expect(api.putPush).toHaveBeenLastCalledWith(has, expect.any(String), true);
});

it('lets go when it was turned off elsewhere, but not when the server is away', async () => {
  api.getPush.mockResolvedValue({ key: KEYS[0], devices: [] });
  await subscribe({ applicationServerKey: (await import('./support')).keyBytes(KEYS[0]) });
  api.putPush.mockRejectedValue(new ApiError(502, 'away'));
  await push.resume();
  expect(has).not.toBeNull();
  api.putPush.mockRejectedValue(new ApiError(404, 'no such device'));
  await push.resume();
  expect(has).toBeNull();
  expect(push.here).toBe(false);
});

it('is quiet where it was never turned on', async () => {
  api.getPush.mockResolvedValue({ key: KEYS[0], devices: [{ ...own, current: false }] });
  await push.resume();
  vi.stubGlobal('Notification', { permission: 'default' });
  await push.resume();
  expect(subscribe).not.toHaveBeenCalled();
  expect(api.putPush).not.toHaveBeenCalled();
});

it('leaves the browser as it is where the server sends nothing', async () => {
  await subscribe({ applicationServerKey: (await import('./support')).keyBytes(KEYS[0]) });
  const mine = has;
  subscribe.mockClear();
  api.getPush.mockResolvedValue({ key: '', devices: [own], silent: true });
  await push.resume();
  expect([has, push.silent]).toEqual([mine, true]);
  expect(mine?.unsubscribe).not.toHaveBeenCalled();
  expect(subscribe).not.toHaveBeenCalled();
  expect(api.putPush).not.toHaveBeenCalled();
});

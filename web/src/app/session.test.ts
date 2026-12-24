// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';

const auth = { needsSetup: false, authenticated: true };
let silent: boolean[] = []; // for each question to come, whether nobody answers
const unauthorized: { tell: () => void } = { tell: () => undefined };
vi.mock('../net/api-first', () => ({
  askEarly: vi.fn(),
  getAuthStatus: () => (silent.shift() ? Promise.reject(new Error('offline')) : Promise.resolve({ ...auth })),
  postLogout: vi.fn(),
  postLogoutAll: vi.fn(),
  setUnauthorizedHandler: (fn: () => void) => (unauthorized.tell = fn),
}));
vi.mock('../net/market', () => ({ socket: { connect: vi.fn(), disconnect: vi.fn() } }));
vi.mock('../core/store', () => ({ store: { saved: () => Promise.resolve(true) } }));
vi.mock('./auth', () => ({ changePassword: vi.fn(), showAuth: vi.fn(), showOffline: vi.fn() }));
vi.mock('./look', () => ({ applyCachedLook: vi.fn() }));
vi.mock('./boot', () => ({ mountApp: () => Promise.resolve(() => undefined) }));

it('forgets the messages when the session was ended elsewhere', async () => {
  const { session } = await import('./session');
  const { showAuth } = await import('./auth');
  const { toastLog } = await import('../ui/toast');
  const forget = vi.fn();
  toastLog.forget = forget;
  await session.start(document.createElement('div'));
  unauthorized.tell();
  await new Promise((r) => setTimeout(r));
  expect(forget).not.toHaveBeenCalled(); // only the connection was lost
  auth.authenticated = false;
  unauthorized.tell();
  await vi.waitFor(() => expect(showAuth).toHaveBeenCalled());
  expect(forget).toHaveBeenCalledOnce();
});

it('stays when the "no" was from the moment between the old cookie and the new one', async () => {
  const { session } = await import('./session');
  const { showAuth } = await import('./auth');
  const { socket } = await import('../net/market');
  auth.authenticated = true;
  await session.start(document.createElement('div'));
  vi.mocked(showAuth).mockClear();
  vi.mocked(socket.connect).mockClear();
  auth.authenticated = false;
  unauthorized.tell();
  await new Promise((r) => setTimeout(r));
  auth.authenticated = true;
  await vi.waitFor(() => expect(socket.connect).toHaveBeenCalled());
  expect(showAuth).not.toHaveBeenCalled();
});

it.each([
  ['the second question', [false, true]],
  ['the first questions', [true, true]],
])('does not keep a page that is signed out when nobody answers %s', async (_, answers) => {
  const { session } = await import('./session');
  const { showAuth } = await import('./auth');
  const { socket } = await import('../net/market');
  auth.authenticated = true;
  await session.start(document.createElement('div'));
  vi.mocked(showAuth).mockClear();
  vi.mocked(socket.connect).mockClear();
  vi.useFakeTimers();
  try {
    auth.authenticated = false;
    silent = [...answers];
    unauthorized.tell();
    await vi.advanceTimersByTimeAsync(7000);
  } finally {
    vi.useRealTimers();
  }
  await vi.waitFor(() => expect(showAuth).toHaveBeenCalled());
  expect(socket.connect).not.toHaveBeenCalled();
});

it('connects again after a time without any answer, still signed in', async () => {
  const { session } = await import('./session');
  const { showAuth } = await import('./auth');
  const { socket } = await import('../net/market');
  auth.authenticated = true;
  await session.start(document.createElement('div'));
  vi.mocked(showAuth).mockClear();
  vi.mocked(socket.connect).mockClear();
  vi.useFakeTimers();
  try {
    silent = [true, true, true];
    unauthorized.tell();
    await vi.advanceTimersByTimeAsync(5000);
    expect(socket.connect).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
  } finally {
    vi.useRealTimers();
  }
  expect(socket.connect).toHaveBeenCalledOnce();
  expect(showAuth).not.toHaveBeenCalled();
});

it('asks before something that was not sent is lost, and deletes it only when the server has ended the session', async () => {
  const { session } = await import('./session');
  const { postLogout } = await import('../net/api-first');
  const { showAuth } = await import('./auth');
  const kept = (): string[] => Object.keys(localStorage).filter((k) => k !== 'other').sort();
  const all = ['chartwick.portfolio.unsent.a', 'chartwick.unsaved.b'];
  for (const k of [...all, 'other']) localStorage.setItem(k, '{}');
  auth.authenticated = true;
  await session.start(document.createElement('div'));
  const answer = async (which: string): Promise<void> => {
    const done = session.logout();
    await vi.waitFor(() => expect(document.querySelector('.dialog')).not.toBeNull());
    document.querySelector<HTMLElement>(`.dialog-foot ${which}`)?.click();
    await done;
  };
  vi.mocked(postLogout).mockReset().mockResolvedValue({ ok: true });
  await answer('.btn:not(.danger)');
  expect(postLogout).not.toHaveBeenCalled();
  expect(kept()).toEqual(all);

  vi.mocked(postLogout).mockRejectedValueOnce(new TypeError('Failed to fetch'));
  await answer('.btn.danger');
  expect(kept()).toEqual(all); // nobody answered: still signed in

  auth.authenticated = false;
  await answer('.btn.danger');
  expect(kept()).toEqual([]);
  expect(localStorage.getItem('other')).toBe('{}');

  // Nothing lies in the browser, but a part cannot say whether it has sent everything.
  const { unsent } = await import('../core/unsent');
  for (const says of [() => Promise.resolve(false), () => Promise.reject(new Error('not loaded'))]) {
    const off = unsent.register(says);
    vi.mocked(postLogout).mockClear();
    await answer('.btn:not(.danger)');
    expect(postLogout).not.toHaveBeenCalled();
    off();
  }

  vi.mocked(postLogout).mockClear();
  vi.mocked(showAuth).mockClear();
  await session.logout(); // nothing is left, so nothing is asked
  expect(postLogout).toHaveBeenCalledOnce();
  expect(showAuth).toHaveBeenCalled();
});

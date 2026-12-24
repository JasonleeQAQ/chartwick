// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const auth = { needsSetup: false, authenticated: true };
let silent: boolean[] = []; // for each question to come, whether nobody answers
const unauthorized: { tell: () => void } = { tell: () => undefined };
vi.mock('../net/api-first', () => ({
  askEarly: vi.fn(),
  forgetEarly: vi.fn(),
  getAuthStatus: () => (silent.shift() ? Promise.reject(new Error('offline')) : Promise.resolve({ ...auth })),
  setUnauthorizedHandler: (fn: () => void) => (unauthorized.tell = fn),
}));
vi.mock('../net/api-auth', () => ({ postLogout: vi.fn(), postLogoutAll: vi.fn() }));
vi.mock('../net/market', () => ({ socket: { connect: vi.fn(), disconnect: vi.fn(), events: { on: () => () => undefined } } }));
vi.mock('../core/store', () => ({ store: { saved: () => Promise.resolve(true) } }));
vi.mock('./auth', () => ({ changePassword: vi.fn(), showAuth: vi.fn(), showOffline: vi.fn() }));
vi.mock('./look', () => ({ applyCachedLook: vi.fn(), noteSignedIn: vi.fn(), wasSignedIn: () => false }));
vi.mock('./boot', () => ({ mountApp: vi.fn(() => Promise.resolve(() => undefined)) }));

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
  const { logout } = await import('./account');
  const { postLogout } = await import('../net/api-auth');
  const { showAuth } = await import('./auth');
  const kept = (): string[] => Object.keys(localStorage).filter((k) => k !== 'other' && k !== 'chartwick.signout').sort();
  const all = ['chartwick.portfolio.unsent.a', 'chartwick.unsaved.b'];
  for (const k of [...all, 'other']) localStorage.setItem(k, '{}');
  auth.authenticated = true;
  const root = document.createElement('div');
  await session.start(root);
  const answer = async (which: string): Promise<void> => {
    const done = logout();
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
  const { mountApp } = await import('./boot');
  vi.mocked(mountApp).mockClear();
  root.querySelector<HTMLElement>('.btn:not(.primary)')?.click(); // "Stay signed in"
  await vi.waitFor(() => expect(mountApp).toHaveBeenCalledOnce());
  expect([localStorage.getItem('chartwick.signout'), kept()]).toEqual([null, all]);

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
  await logout(); // nothing is left, so nothing is asked
  expect(postLogout).toHaveBeenCalledOnce();
  expect(showAuth).toHaveBeenCalled();
});

it('a sign-out nobody has answered: the page does not come back, says so, and signs out first when the server does', async () => {
  const { session } = await import('./session');
  const { logout } = await import('./account');
  const { postLogout, postLogoutAll } = await import('../net/api-auth');
  const { showAuth } = await import('./auth');
  const { mountApp } = await import('./boot');
  localStorage.clear();
  auth.authenticated = true;
  const root = document.createElement('div');
  await session.start(root);
  for (const f of [mountApp, showAuth, postLogout, postLogoutAll]) vi.mocked(f).mockClear();
  const out = (): Promise<{ ok: boolean }> => ((auth.authenticated = false), Promise.resolve({ ok: true }));
  vi.useFakeTimers();
  try {
    vi.mocked(postLogout).mockReturnValueOnce(new Promise(() => undefined)).mockRejectedValueOnce(new TypeError('Failed to fetch')).mockImplementationOnce(out);
    const done = logout();
    await vi.advanceTimersByTimeAsync(10_100); // the first one hangs
    await done;
    expect(root.textContent).toContain('You are still signed in here.');
    await vi.advanceTimersByTimeAsync(3100);
    expect([vi.mocked(postLogout).mock.calls.length, vi.mocked(showAuth).mock.calls.length]).toEqual([2, 0]);
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(100);
  } finally {
    vi.useRealTimers();
  }
  await vi.waitFor(() => expect(showAuth).toHaveBeenCalledOnce());
  expect(postLogout).toHaveBeenCalledTimes(3);
  expect(localStorage.getItem('chartwick.signout')).toBeNull();

  // Closed before the server was back, and opened again later.
  localStorage.setItem('chartwick.signout', 'all');
  auth.authenticated = true;
  vi.mocked(postLogoutAll).mockImplementationOnce(out);
  await session.start(root);
  expect(postLogoutAll).toHaveBeenCalledOnce();
  expect(showAuth).toHaveBeenCalledTimes(2);
  expect(mountApp).not.toHaveBeenCalled();
});

it('offers to stay signed in only where the sign-out was asked for, and for a minute', async () => {
  const { session } = await import('./session');
  const { logout } = await import('./account');
  const { postLogout } = await import('../net/api-auth');
  const { mountApp } = await import('./boot');
  const { wish } = await import('./wish');
  localStorage.clear();
  auth.authenticated = true;
  const root = document.createElement('div');
  await session.start(root);
  vi.mocked(mountApp).mockClear();
  vi.mocked(postLogout).mockReset().mockRejectedValue(new TypeError('Failed to fetch'));
  const stay = (): HTMLElement | null => root.querySelector('.btn:not(.primary)');
  vi.useFakeTimers();
  try {
    await logout();
    const early = stay();
    expect(early?.textContent).toBe('Stay signed in');
    await vi.advanceTimersByTimeAsync(59_000);
    expect(stay()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1100);
    expect(stay()).toBeNull();
    early?.click(); // as after a sleep, in which no timer ran
    expect(wish.get()).toBe('one');
    await vi.advanceTimersByTimeAsync(60_000);
    expect([stay(), root.textContent?.includes('still signed in here')]).toEqual([null, true]);

    // Opened again later, still without a server.
    vi.resetModules();
    const again = await import('./session');
    await again.session.start(root);
    expect([stay(), root.querySelector('.btn.primary')?.textContent, wish.get()]).toEqual([null, 'Retry', 'one']);
  } finally {
    vi.useRealTimers();
    localStorage.clear();
    window.dispatchEvent(new Event('online')); // ends the waiting
    await new Promise((r) => setTimeout(r, 20));
  }
});

describe('the wish of another tab to sign out', () => {
  const tab = async () => {
    const { session } = await import('./session');
    const { postLogout } = await import('../net/api-auth');
    const { mountApp } = await import('./boot');
    const { showAuth } = await import('./auth');
    const { watchWish } = await import('./wish-watch');
    localStorage.clear();
    auth.authenticated = true;
    const off = vi.fn();
    // As app/later.ts does it
    vi.mocked(mountApp).mockImplementation(async () => {
      const stop = watchWish();
      return () => (stop(), off());
    });
    await session.start(document.createElement('div'));
    for (const f of [showAuth, postLogout]) vi.mocked(f).mockReset();
    vi.mocked(postLogout).mockImplementation(() => ((auth.authenticated = false), Promise.resolve({ ok: true })));
    const other = (w: string | null): void => {
      if (w) localStorage.setItem('chartwick.signout', w);
      else localStorage.removeItem('chartwick.signout');
      window.dispatchEvent(new StorageEvent('storage', { key: 'chartwick.signout', newValue: w }));
    };
    return { session, postLogout, showAuth, off, other };
  };
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('is carried out here when that tab gets no answer', async () => {
    const { postLogout, showAuth, off, other } = await tab();
    other('one');
    await vi.advanceTimersByTimeAsync(2900);
    expect(off).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(off).toHaveBeenCalledOnce();
    expect(postLogout).toHaveBeenCalledOnce();
    expect(showAuth).toHaveBeenCalledOnce();
  });

  it('is left to that tab when it gets one, or thinks better of it', async () => {
    const { postLogout, off, other } = await tab();
    other('one');
    await vi.advanceTimersByTimeAsync(1000);
    other(null);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(off).not.toHaveBeenCalled();
    expect(postLogout).not.toHaveBeenCalled();
  });

  it.each([['one', 0], ['all', 1]])('"%s" and a sign-in here meanwhile', async (w, ended) => {
    const { session, postLogout, showAuth } = await tab();
    const { postLogoutAll } = await import('../net/api-auth');
    vi.mocked(postLogoutAll).mockReset().mockResolvedValue({ ok: true });
    auth.authenticated = false;
    await session.remount();
    localStorage.setItem('chartwick.signout', w);
    auth.authenticated = true;
    vi.mocked(showAuth).mock.calls[0][2]();
    await vi.advanceTimersByTimeAsync(100);
    expect(postLogout).not.toHaveBeenCalled();
    expect(postLogoutAll).toHaveBeenCalledTimes(ended);
    expect(localStorage.getItem('chartwick.signout')).toBeNull();
  });
});

it('tries again by itself while the server cannot be reached, and at once when the network is back', async () => {
  const { session } = await import('./session');
  localStorage.clear();
  auth.authenticated = true;
  const root = document.createElement('div');
  const offline = (): boolean => root.querySelector('.form-error') !== null;
  vi.useFakeTimers();
  try {
    silent = [true, true, true];
    await session.start(root);
    expect(offline()).toBe(true);
    await vi.advanceTimersByTimeAsync(3100);
    expect(silent).toHaveLength(1);
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(10);
    expect(silent).toHaveLength(0);
    expect(offline()).toBe(true);
    await vi.advanceTimersByTimeAsync(12_100);
  } finally {
    vi.useRealTimers();
  }
  // The workspace is built, and nothing asks any more.
  silent = [true];
  window.dispatchEvent(new Event('online'));
  await new Promise((r) => setTimeout(r));
  expect(silent).toHaveLength(1);
  silent = [];
});

it('goes on from the sign-in when another tab has signed in', async () => {
  const { session } = await import('./session');
  const { showAuth } = await import('./auth');
  auth.authenticated = false;
  const root = document.createElement('div');
  await session.start(root);
  vi.mocked(showAuth).mockClear();
  document.dispatchEvent(new Event('visibilitychange'));
  await new Promise((r) => setTimeout(r, 10));
  expect(showAuth).not.toHaveBeenCalled(); // what is being typed there stays
  auth.authenticated = true;
  const { socket } = await import('../net/market');
  vi.mocked(socket.connect).mockClear();
  document.dispatchEvent(new Event('visibilitychange'));
  await new Promise((r) => setTimeout(r, 10));
  // Signed in now: a refused request is looked into, which the sign-in page does not do.
  unauthorized.tell();
  await vi.waitFor(() => expect(socket.connect).toHaveBeenCalledOnce());
  expect(showAuth).not.toHaveBeenCalled();
});

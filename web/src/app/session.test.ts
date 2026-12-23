// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';

const auth = { needsSetup: false, authenticated: true };
const unauthorized: { tell: () => void } = { tell: () => undefined };
vi.mock('../net/api', () => ({
  getAuthStatus: () => Promise.resolve({ ...auth }),
  postLogout: vi.fn(),
  postLogoutAll: vi.fn(),
  setUnauthorizedHandler: (fn: () => void) => (unauthorized.tell = fn),
}));
vi.mock('../net/market', () => ({ socket: { connect: vi.fn(), disconnect: vi.fn() } }));
vi.mock('../core/store', () => ({ store: { saved: () => Promise.resolve() } }));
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

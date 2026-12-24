import { json, request } from './api-first';

// Only the forms for signing in and for the password, and the menu, send these.

export const postSetup = (code: string, password: string): Promise<{ ok: boolean }> =>
  request('/api/setup', json('POST', { code, password }));

export const postLogin = (password: string, code?: string): Promise<{ ok: boolean }> =>
  request('/api/login', json('POST', { password, code }));

export const postChangePassword = (
  currentPassword: string,
  newPassword: string,
  code?: string,
): Promise<{ ok: boolean }> => request('/api/password', json('POST', { currentPassword, newPassword, code }));

export const postLogout = (): Promise<{ ok: boolean }> => request('/api/logout', { method: 'POST' });
export const postLogoutAll = (): Promise<{ ok: boolean }> =>
  request('/api/logout-all', { method: 'POST' });

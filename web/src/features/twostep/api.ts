import { request } from '../../net/api';

export interface TwoStep {
  enabled: boolean;
  /** Unix seconds, while it is on */
  since?: number;
  /** Recovery codes that are left */
  recovery: number;
}

const post = <T>(path: string, body: unknown): Promise<T> => request<T>(`/api/2fa/${path}`, { method: 'POST', body: JSON.stringify(body) });

export const getTwoStep = (): Promise<TwoStep> => request('/api/2fa');
/** The secret, shown until a code made with it has come back. */
export const startTwoStep = (password: string): Promise<{ secret: string; uri: string }> => post('start', { password });
export const confirmTwoStep = (code: string): Promise<{ recovery: string[] }> => post('confirm', { code });
export const renewRecovery = (password: string, code: string): Promise<{ recovery: string[] }> => post('recovery', { password, code });
export const stopTwoStep = (password: string, code: string): Promise<unknown> => post('off', { password, code });

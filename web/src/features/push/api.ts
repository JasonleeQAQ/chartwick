import { request } from '../../net/api';

export interface PushDevice {
  /** That of its session */
  id: string;
  /** Whose push service it is: Google, Mozilla, Apple or Microsoft */
  service: string;
  agent: string;
  current?: boolean;
  createdAt: number;
  /** When its push service last took a message */
  sentAt?: number;
  /** Set when the last one was refused */
  failedAt?: number;
  error?: string;
  code?: number;
}

export interface PushResult {
  ok: boolean;
  error?: string;
  status?: number;
  /** The browser is not there any more; the server has forgotten it */
  gone?: boolean;
}

const device = (id: string): string => `/api/push/${encodeURIComponent(id)}`;

export const getPush = (): Promise<{ key: string; devices: PushDevice[]; silent?: boolean }> => request('/api/push');

/** With `resume` only what was on is renewed; 404 when nothing was. */
export function putPush(s: PushSubscription, lang: string, resume: boolean): Promise<unknown> {
  const { endpoint, keys } = s.toJSON();
  return request('/api/push', { method: 'PUT', body: JSON.stringify({ endpoint, p256dh: keys?.p256dh, auth: keys?.auth, lang, resume }) });
}

export const deletePush = (id: string): Promise<unknown> => request(device(id), { method: 'DELETE' });
export const testPush = (id: string): Promise<PushResult> => request(`${device(id)}/test`, { method: 'POST' });

import { request } from '../../net/api';

export interface SessionInfo {
  /** Random; not the token, nor anything made from it */
  id: string;
  createdAt: number;
  lastUsedAt: number;
  expiresAt: number;
  agent: string;
  address: string;
  current: boolean;
  /** A page is open there */
  online: boolean;
}

export const getSessions = async (): Promise<SessionInfo[]> => (await request<{ sessions: SessionInfo[] }>('/api/sessions')).sessions;
/** Every session but this one; tells how many there were. */
export const endOthers = async (): Promise<number> => (await request<{ ended: number }>('/api/logout-others', { method: 'POST' })).ended;
export const deleteSession = (id: string): Promise<unknown> => request(`/api/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });

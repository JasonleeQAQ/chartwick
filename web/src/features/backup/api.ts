import { docs } from '../../core/docs';
import { t } from '../../core/i18n';
import { store } from '../../core/store';
import { workspace } from '../../layout/workspace';
import { ApiError, CLIENT_ID, isAbort, request } from '../../net/api';
import { toast } from '../../ui/toast';
import './messages';

export const PARTS = ['settings', 'watchlists', 'layouts', 'alerts', 'scripts', 'templates', 'notes', 'portfolios'] as const;
export type Part = (typeof PARTS)[number];

export type Do = 'add' | 'replace' | 'remove' | 'refuse';

export interface Entry {
  part: Part | '';
  kind?: string;
  id: string;
  name?: string;
  do: Do;
  why?: string;
}

export interface Plan {
  madeAt: number;
  has: Part[];
  whole: Part[];
  /** Set in a file with only one layout */
  layout?: string;
  webhooksLeftOut: number;
  /** Hosts that alerts of the file send to */
  sendsTo?: string[];
  same: Partial<Record<Part, number>>;
  entries: Entry[];
  digest: string;
}

export interface Kept {
  name: string;
  madeAt: number;
  size: number;
}

export interface Source {
  upload?: string;
  kept?: string;
}

export interface Options {
  /** All the file has when left out */
  parts?: Part[];
  exact?: boolean;
  as?: string;
  name?: string;
}

/** A slow server gets more time than at signing out: nobody waits to leave. */
const WAIT_MS = 15_000;

const enc = encodeURIComponent;
const post = <T>(url: string, body: unknown): Promise<T> => request<T>(url, { method: 'POST', body: JSON.stringify(body), headers: { 'X-Client-Id': CLIENT_ID } });

/** Sends what still waits in this page, so that a file has it and an import comes after it. Says when it could not. */
export async function settle(): Promise<void> {
  workspace.flush();
  const sent = await Promise.all([store.saved(WAIT_MS), docs.saved(WAIT_MS)]);
  if (!sent.every(Boolean)) toast({ title: t('backup.unsent'), kind: 'error', timeout: 0 });
}

async function file(url: string): Promise<Blob> {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) throw new ApiError(res.status, ((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `HTTP ${res.status}`);
  return res.blob();
}

export async function download(o: { parts: Part[]; webhooks: boolean } | { layout: string }): Promise<Blob> {
  await settle();
  return file('layout' in o ? `/api/backup?layout=${enc(o.layout)}` : `/api/backup?parts=${o.parts.join(',')}${o.webhooks ? '&webhooks=1' : ''}`);
}

export const kept = async (): Promise<Kept[]> => (await request<{ kept: Kept[] }>('/api/backup/kept')).kept;
export const downloadKept = (name: string): Promise<Blob> => file(`/api/backup/kept/${enc(name)}`);
export const deleteKept = (name: string): Promise<unknown> => request(`/api/backup/kept/${enc(name)}`, { method: 'DELETE' });

/** Sends a file in pieces small enough for the proxy in front of the server. */
export async function upload(f: Blob, sent: (share: number) => void, signal: AbortSignal): Promise<Source> {
  const { id, piece, max } = await request<{ id: string; piece: number; max: number }>('/api/backup/files', { method: 'POST', signal });
  if (f.size > max) throw new ApiError(413, 'the file is too large');
  for (let at = 0; at < f.size; at += piece) {
    const init = { method: 'PUT', body: await f.slice(at, at + piece).arrayBuffer(), headers: { 'Content-Type': 'application/octet-stream' }, signal };
    for (let tries = 0; ; tries++) {
      try {
        await request(`/api/backup/files/${id}?at=${at}`, init);
        break;
      } catch (err) {
        // Without an answer it may have arrived or not; the server takes it twice.
        if (err instanceof ApiError || isAbort(err) || tries === 3) throw err;
        await new Promise((r) => setTimeout(r, 500 * (tries + 1)));
      }
    }
    sent(Math.min(1, (at + piece) / f.size));
  }
  return { upload: id };
}

export const check = (src: Source, o: Options): Promise<Plan> => post('/api/backup/check', { ...src, ...o });
export const restore = (src: Source, o: Options, digest: string): Promise<{ kept: string; plan: Plan; failed: Entry[] }> => post('/api/backup/import', { ...src, ...o, digest });

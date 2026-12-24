import type { ServerState } from '../core/store';
import { said } from '../core/said';
import type {
  Adj,
  AppState,
  AuthStatus,
  BarsResponse,
  Doc,
  DocKind,
  IndicatorInfo,
  IndicatorRunRequest,
  IndicatorRunResult,
  ScriptError,
  Session,
  SymbolInfo,
  WSIndicatorUpdateMsg,
} from './types';

/** Identifies this tab, so it can ignore the echo of its own changes. */
export const CLIENT_ID = `tab-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly scriptError?: ScriptError,
    public readonly body?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const isAbort = (err: unknown): boolean => (err as Error | null)?.name === 'AbortError';

/** Set by the session; called when any request finds the session gone. */
let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: (() => void) | null): void {
  onUnauthorized = fn;
}

/** Questions too long for an address. A job is not one: sent twice it would run twice. */
const QUESTIONS = new Set(['/api/indicator/run', '/api/strategy/report', '/api/portfolios/check']);
/** Requests that change nothing may be sent twice. */
const harmless = (url: string, init?: RequestInit): boolean => (init?.method ?? 'GET') === 'GET' || QUESTIONS.has(url);

/** A device that changes its network drops the requests under way; those that change nothing are sent once more. */
async function send(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (err) {
    if (isAbort(err) || !harmless(url, init)) throw err;
    await new Promise((r) => setTimeout(r, 300));
    init.signal?.throwIfAborted();
    return fetch(url, init);
  }
}

/** Answers asked for before the program that needs them is there, by address. */
const early = new Map<string, Promise<Response>>();
const EARLY_MS = 10_000;
const LAST_BARS = 'cw.bars';

/** Asks at once for what the page will need first, instead of one after the other. Each answer is used once, and soon. */
export function askEarly(): void {
  let bars: string | null = null;
  try {
    bars = localStorage.getItem(LAST_BARS);
  } catch {
    // Without a storage nobody was here before.
  }
  if (!bars?.startsWith('/api/bars?')) return;
  for (const url of ['/api/state', '/api/docs/layout?full=1', bars]) {
    const answer = fetch(url, { credentials: 'same-origin' });
    answer.catch(() => undefined);
    early.set(url, answer);
  }
  setTimeout(() => early.clear(), EARLY_MS);
}

/** The first bars of a chart, to be asked for early the next time. */
export function rememberBars(url: string): void {
  try {
    localStorage.setItem(LAST_BARS, url);
  } catch {
    // Then the next start takes a little longer.
  }
}

async function first(url: string, init: RequestInit): Promise<Response> {
  const known = (init.method ?? 'GET') === 'GET' ? early.get(url) : undefined;
  if (known) {
    early.delete(url);
    const res = await known.catch(() => null);
    init.signal?.throwIfAborted();
    if (res?.ok) return res;
  }
  return send(url, init);
}

export async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await first(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  let body: Record<string, unknown> | null = null;
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    body = null;
  }
  if (!res.ok) {
    if (res.status === 401 && !AUTH_PATHS.has(url)) onUnauthorized?.();
    const msg = typeof body?.error === 'string' ? said(body.error, body.zh as string | undefined) : `HTTP ${res.status}`;
    const scriptErr =
      body && typeof body.kind === 'string' ? (body as unknown as ScriptError) : undefined;
    throw new ApiError(res.status, msg, scriptErr, body);
  }
  return body as unknown as T;
}

/** On these a 401 answers the form, it does not mean the session ended. */
const AUTH_PATHS = new Set(['/api/login', '/api/setup', '/api/password', '/api/logout', '/api/logout-all']);

export const json = (method: string, body: unknown, extra?: RequestInit): RequestInit => ({
  method,
  body: JSON.stringify(body),
  ...extra,
});
export const enc = encodeURIComponent;

// --- Session ---

export const getAuthStatus = (): Promise<AuthStatus> => request('/api/auth/status');
export const postLogout = (): Promise<{ ok: boolean }> => request('/api/logout', { method: 'POST' });
export const postLogoutAll = (): Promise<{ ok: boolean }> =>
  request('/api/logout-all', { method: 'POST' });

// --- State and documents ---

/** Browsers give all requests that outlive their page 64 kB together and refuse what goes beyond. */
const MOST_OUTLIVING = 60_000;
let outliving = 0;

/** Stores something. The request goes on when the page is closed or loaded again meanwhile, unless it is too large. */
async function save<T>(url: string, data: unknown): Promise<T> {
  const init = json('PUT', data, { headers: { 'X-Client-Id': CLIENT_ID } });
  const size = new TextEncoder().encode(String(init.body)).length;
  const keepalive = outliving + size <= MOST_OUTLIVING;
  if (keepalive) outliving += size;
  try {
    return await request<T>(url, { ...init, keepalive });
  } finally {
    if (keepalive) outliving -= size;
  }
}

export const getState = (): Promise<ServerState> => request('/api/state');
export const putState = (state: AppState, base: string): Promise<ServerState> => save(`/api/state${base ? `?base=${enc(base)}` : ''}`, state);

export async function listDocs<T>(kind: DocKind): Promise<Doc<T>[]> {
  // Without `full` the server only lists ids and sizes.
  return (await request<{ docs?: Doc<T>[] }>(`/api/docs/${kind}?full=1`)).docs ?? [];
}

/** Ids of the documents that exist, without their contents. */
export async function listDocIds(kind: DocKind): Promise<string[]> {
  return ((await request<{ docs?: Array<{ id: string }> }>(`/api/docs/${kind}`)).docs ?? []).map((d) => d.id);
}

export const getDoc = <T>(kind: DocKind, id: string): Promise<Doc<T>> =>
  request(`/api/docs/${kind}/${enc(id)}`);

export const putDoc = <T>(
  kind: DocKind,
  id: string,
  rev: number,
  data: T,
): Promise<Doc<T>> => save(`/api/docs/${kind}/${enc(id)}`, { rev, data });

export const deleteDoc = (kind: DocKind, id: string): Promise<unknown> =>
  request(`/api/docs/${kind}/${enc(id)}`, {
    method: 'DELETE',
    headers: { 'X-Client-Id': CLIENT_ID },
  });

// --- Market data ---

export interface BarsQuery {
  /** Bars strictly before this time */
  before?: number;
  from?: number;
  to?: number;
  limit?: number;
  session?: Session;
  adj?: Adj;
  /** Of something only passed by: the server does not keep it among the charts' own. */
  brief?: boolean;
  signal?: AbortSignal;
}

interface Shared {
  promise: Promise<BarsResponse>;
  users: number;
  abort: AbortController;
}
const barsInFlight = new Map<string, Shared>();

/** Cells that ask for the same bars at the same moment share one request. */
export function getBars(symbol: string, tf: string, q: BarsQuery = {}): Promise<BarsResponse> {
  const qs = new URLSearchParams({ symbol, tf });
  for (const k of ['before', 'from', 'to', 'limit'] as const) {
    const v = q[k];
    if (v !== undefined && v > 0) qs.set(k, String(Math.floor(v)));
  }
  if (q.session) qs.set('session', q.session);
  if (q.adj) qs.set('adj', q.adj);
  if (q.brief) qs.set('brief', '1');
  const url = `/api/bars?${qs.toString()}`;
  if (q.limit === 500 && !q.before && !q.from && !q.to && !q.brief) rememberBars(url);
  let entry = barsInFlight.get(url);
  if (!entry) {
    const abort = new AbortController();
    const promise = request<BarsResponse>(url, { signal: abort.signal }).finally(() => {
      if (barsInFlight.get(url)?.abort === abort) barsInFlight.delete(url);
    });
    entry = { promise, users: 0, abort };
    barsInFlight.set(url, entry);
  }
  const shared = entry;
  shared.users++;
  const { signal } = q;
  if (!signal) return shared.promise;
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      if (--shared.users === 0) {
        barsInFlight.delete(url);
        shared.abort.abort();
      }
      reject(new DOMException('Aborted', 'AbortError'));
    };
    if (signal.aborted) {
      onAbort();
      shared.promise.catch(() => undefined);
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    shared.promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbort));
  });
}

const symbolInfo = new Map<string, Promise<SymbolInfo>>();

/** Symbol facts change rarely, so each is asked for once per page. */
export function getSymbolInfo(symbol: string): Promise<SymbolInfo> {
  let p = symbolInfo.get(symbol);
  if (!p) {
    p = request<SymbolInfo>(`/api/symbol?symbol=${enc(symbol)}`);
    p.catch(() => symbolInfo.delete(symbol));
    symbolInfo.set(symbol, p);
  }
  return p;
}

/** Source and delay of the bars of one interval, as they are now. */
export function getSeriesInfo(symbol: string, tf: string): Promise<SymbolInfo> {
  return request<SymbolInfo>(`/api/symbol?symbol=${enc(symbol)}&tf=${enc(tf)}`);
}

// --- Indicators ---

export async function getIndicators(query = ''): Promise<IndicatorInfo[]> {
  const res = await request<{ indicators: IndicatorInfo[] }>(
    `/api/indicators${query ? `?q=${enc(query)}` : ''}`,
  );
  return res.indicators ?? [];
}

/** Only a request with the `rev` of an earlier result can be answered with an update of it. */
export function runIndicator(req: IndicatorRunRequest & { rev?: undefined }, signal?: AbortSignal): Promise<IndicatorRunResult>;
export function runIndicator(req: IndicatorRunRequest, signal?: AbortSignal): Promise<IndicatorRunResult | WSIndicatorUpdateMsg>;
export function runIndicator(req: IndicatorRunRequest, signal?: AbortSignal): Promise<IndicatorRunResult | WSIndicatorUpdateMsg> {
  return request('/api/indicator/run', json('POST', req, { signal }));
}

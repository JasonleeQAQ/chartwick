import type { ServerState } from '../core/store';
import { getLang } from '../core/i18n';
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
import type { SessionAnswer } from './ws';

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

/** Requests that may be broken off, as they are sent again; true for those that store something */
const underway = new Map<AbortController, boolean>();

/** The connection was lost: what is on its way would wait for minutes, and keep new requests from getting one of the browser's few connections. */
export function dropUnderway(stores = false): void {
  for (const [stop, store] of underway) if (store || !stores) stop.abort(new TypeError('the connection was lost'));
}

/** Until then a connection the browser still has from before a break may be dead without saying so. */
let wary = -Infinity;
let lost = false;
const WARY_MS = 20_000;
const ANSWER_MS = 4_000;
/** The live connection is gone, or there again. */
export function broken(on: boolean): void {
  if (on === lost) return;
  lost = on;
  // Not for as long as it is gone: where a socket never gets through, a long script would be asked for three times for good.
  wary = performance.now() + WARY_MS;
}

/** `limit`: milliseconds to wait for an answer, 0 for as long as it takes */
async function once(url: string, init: RequestInit, limit: number): Promise<Response> {
  const stop = new AbortController();
  const timer = limit > 0 ? setTimeout(() => stop.abort(new TypeError('no answer')), limit) : undefined;
  init.signal?.throwIfAborted();
  init.signal?.addEventListener('abort', () => stop.abort(init.signal?.reason));
  underway.set(stop, false);
  try {
    return await fetch(url, { ...init, signal: stop.signal });
  } finally {
    clearTimeout(timer);
    underway.delete(stop);
  }
}

/**
 * A device that changes its network drops the requests under way; those that change nothing are sent once more. Just
 * after a break none waits for long: one that is given up takes its dead connection with it, and the next gets a new one.
 */
async function send(url: string, init: RequestInit): Promise<Response> {
  if (!harmless(url, init)) return fetch(url, init);
  for (let tries = 1; ; tries++) {
    const limit = tries < 3 && performance.now() < wary ? ANSWER_MS * tries : 0;
    try {
      return await once(url, init, limit);
    } catch (err) {
      if (isAbort(err) || (tries > 1 && limit === 0)) throw err;
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}

/** Answers asked for before the program that needs them is there, by address. */
const early = new Map<string, Promise<Response>>();
const EARLY_MS = 10_000;
const LAST_BARS = 'chartwick.bars';

/** Answers that were on their way before the live bars were asked for. */
const before = new WeakSet<object>();
/** Bars that may have ended since: they are to be read once more. */
export const wasEarly = (answer: object): boolean => before.has(answer);

/**
 * Asks at once for what the page will need first, instead of one after the other. Each answer is used once, and soon.
 * False where nobody was signed in the last time: then there is nothing to ask for.
 */
export function askEarly(): boolean {
  let bars: string | null = null;
  try {
    bars = localStorage.getItem(LAST_BARS);
  } catch {
    // Without a storage nobody was here before.
  }
  if (!bars?.startsWith('/api/bars?')) return false;
  for (const url of ['/api/state', '/api/docs/layout?full=1', bars]) {
    const answer = fetch(url, { credentials: 'same-origin' });
    answer.catch(() => undefined);
    early.set(url, answer);
  }
  setTimeout(() => early.clear(), EARLY_MS);
  return true;
}

/** Nobody is signed in: neither what was asked for nor the symbol stays, and the next start asks for nothing early. */
export function forgetEarly(): void {
  early.clear();
  rememberBars('');
}

let last = '';
let saving = 0;
/** The first bars of a chart, to be asked for early the next time. Not while something is being stored: a page that loads meanwhile would be given what was there before. */
export function rememberBars(url: string): void {
  last = url;
  try {
    if (last && saving === 0) localStorage.setItem(LAST_BARS, last);
    else localStorage.removeItem(LAST_BARS);
  } catch {
    // Then the next start takes a little longer.
  }
}

/** The early answer, if it is a good one. Who no longer wants it does not wait for it. */
async function answered(known: Promise<Response>, signal?: AbortSignal | null): Promise<Response | null> {
  const gone = new Promise<null>((r) => signal?.addEventListener('abort', () => r(null), { once: true }));
  const res = await Promise.race([known.catch(() => null), gone]);
  signal?.throwIfAborted();
  return res?.ok ? res : null;
}

export async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const asked = (init?.method ?? 'GET') === 'GET' ? early.get(url) : undefined;
  early.delete(url);
  // Without one the request leaves at once: a page that is being closed has no later.
  const known = asked ? await answered(asked, init?.signal) : null;
  const res = known ?? await send(url, {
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
  if (known && body) before.add(body);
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

/**
 * The same for the socket after a break. The browser may still have connections that are dead without saying so, and
 * each further question takes another one. When the first of them fails nobody is there, and no more are sent.
 */
export function askSession(): Promise<SessionAnswer> {
  const stop = new AbortController();
  let timer: ReturnType<typeof setInterval> | undefined;
  return new Promise<SessionAnswer>((say) => {
    const ask = (): void =>
      void fetch('/api/auth/status', { credentials: 'same-origin', signal: stop.signal })
        .then(async (res) => {
          const { authenticated } = (await res.json()) as Partial<AuthStatus>;
          say(!res.ok || typeof authenticated !== 'boolean' ? 'none' : authenticated ? 'in' : 'out');
        })
        .catch(() => say('none'));
    let more = 3;
    timer = setInterval(() => (more-- > 0 ? ask() : say('late')), 1000);
    ask();
  }).finally(() => {
    clearInterval(timer);
    stop.abort();
  });
}

// --- State and documents ---

/** Browsers give all requests that outlive their page 64 kB together and refuse what goes beyond. */
const MOST_OUTLIVING = 60_000;
let outliving = 0;
/** What they store */
const onWay = new Set<unknown>();

/** On a connection that is dead without saying so a browser waits for many minutes, and with it all that is to be stored after. */
const storeWithin = (size: number): number => 20_000 + size / 20; // at 20 kB a second

/** Stores something. The request goes on when the page is closed or loaded again meanwhile, unless it is too large. */
async function save<T>(url: string, data: unknown, what = data): Promise<T> {
  const stop = new AbortController();
  const init = json('PUT', data, { headers: { 'X-Client-Id': CLIENT_ID }, signal: stop.signal });
  const size = new TextEncoder().encode(String(init.body)).length;
  const keepalive = outliving + size <= MOST_OUTLIVING;
  if (keepalive) {
    outliving += size;
    onWay.add(what);
  }
  const timer = setTimeout(() => stop.abort(new TypeError('no answer')), storeWithin(size));
  underway.set(stop, true);
  saving++;
  rememberBars(last);
  try {
    return await request<T>(url, { ...init, keepalive });
  } finally {
    clearTimeout(timer);
    underway.delete(stop);
    if (keepalive) outliving -= size;
    onWay.delete(what);
    saving--;
    rememberBars(last);
  }
}

/** Whether it is on its way to be stored, and arrives also when the page is closed now, if the connection is what it seems. */
export const outlives = (what: unknown): boolean => onWay.has(what);

export const getState = (): Promise<ServerState> => request('/api/state');
export const putState = (state: AppState, base: string): Promise<ServerState> => save(`/api/state${base ? `?base=${enc(base)}` : ''}`, state);

export async function listDocs<T>(kind: DocKind): Promise<Doc<T>[]> {
  // Without `full` the server only lists ids and sizes.
  return (await request<{ docs?: Doc<T>[] }>(`/api/docs/${kind}?full=1`)).docs ?? [];
}

/** The documents that exist, without their contents. */
export async function listDocRevs(kind: DocKind): Promise<Array<{ id: string; rev: number }>> {
  return (await request<{ docs?: Array<{ id: string; rev: number }> }>(`/api/docs/${kind}`)).docs ?? [];
}

export const getDoc = <T>(kind: DocKind, id: string): Promise<Doc<T>> =>
  request(`/api/docs/${kind}/${enc(id)}`);

export const putDoc = <T>(
  kind: DocKind,
  id: string,
  rev: number,
  data: T,
): Promise<Doc<T>> => save(`/api/docs/${kind}/${enc(id)}`, { rev, data }, data);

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
  // A replay must not be sent the present, not even early.
  if (q.limit === 500 && !q.before && !q.from) rememberBars(q.to ? '' : url);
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

/** With the name of the language that is shown, where there is one. */
export const inOwnLanguage = <T extends { name?: string; nameZh?: string }>(x: T): T => (x.nameZh && getLang() === 'zh' ? { ...x, name: x.nameZh } : x);

/** Symbol facts change rarely, so each is asked for once per page. */
export function getSymbolInfo(symbol: string): Promise<SymbolInfo> {
  let p = symbolInfo.get(symbol);
  if (!p) {
    p = request<SymbolInfo>(`/api/symbol?symbol=${enc(symbol)}`);
    p.catch(() => symbolInfo.delete(symbol));
    symbolInfo.set(symbol, p);
  }
  return p.then(inOwnLanguage);
}

/** Source and delay of the bars of one interval, as they are now. */
export function getSeriesInfo(symbol: string, tf: string): Promise<SymbolInfo> {
  return request<SymbolInfo>(`/api/symbol?symbol=${enc(symbol)}&tf=${enc(tf)}`).then(inOwnLanguage);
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

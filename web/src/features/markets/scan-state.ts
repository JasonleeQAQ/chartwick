import { deepEqual } from '../../core/equal';
import { Emitter, type Unsub } from '../../core/events';
import { prefs } from '../../core/store';
import { catalog } from '../../indicators/catalog';
import { keyOf } from '../../indicators/other-names';
import { ApiError, isAbort, request } from '../../net/api';
import { NO_LOOK, readLook, readSetup, type ScanColumn, type ScanLook, type ScanReply, type ScanRow, type ScanSetup } from './scan-model';

const KEY = 'markets.scan';
/** Indicators whose conditions and columns are remembered */
const LOOKS = 20;
interface Stored {
  setup?: unknown;
  /** By indicator, the newest last */
  looks?: Record<string, unknown>;
}
const stored = (): Stored => prefs.get<Stored | undefined>(KEY, undefined) ?? {};

/** What the page runs over what, and how each indicator's result is shown: the same on every device. */
export const scanSetup = {
  get: (): ScanSetup => readSetup(stored().setup),
  set: (part: Partial<ScanSetup>): void => prefs.set(KEY, { ...stored(), setup: { ...scanSetup.get(), ...part } }),
  look: (id = scanSetup.get().id): ScanLook => (id ? readLook(stored().looks?.[keyOf(stored().looks ?? {}, id)]) : NO_LOOK),
  setLook(part: Partial<ScanLook>): void {
    const { id } = scanSetup.get();
    if (!id) return;
    const key = keyOf(stored().looks ?? {}, id);
    const { [key]: _old, ...others } = stored().looks ?? {};
    const looks = Object.entries({ ...others, [key]: { ...scanSetup.look(id), ...part } }).slice(-LOOKS);
    prefs.set(KEY, { ...stored(), looks: Object.fromEntries(looks) });
  },
  on: (fn: () => void): Unsub => prefs.on(KEY, fn),
};

/** Runs scans one at a time and keeps the last result while the pages are closed. */
class Scanner {
  readonly events = new Emitter<{ changed: void }>();
  reply: ScanReply | null = null;
  rows: ScanRow[] = [];
  /** What the result is of */
  of: ScanSetup | null = null;
  /** Why it could not be asked for */
  error: Error | null = null;
  /** Columns of the indicator that is chosen, known before it has run */
  columns: ScanColumn[] = [];
  private columnsOf = '';
  private version: number | undefined;
  private stopRun: AbortController | null = null;

  get running(): boolean {
    return this.stopRun !== null;
  }

  /** Whether the result is of what is set now, and of the script as it is now */
  get current(): boolean {
    const now = scanSetup.get();
    return this.of !== null && deepEqual(this.of, now) && this.version === catalog.get(now.id)?.updatedAt;
  }

  /** Asks what can be compared, for conditions made before the first run. */
  async learn(): Promise<void> {
    const { id } = scanSetup.get();
    if (id === this.columnsOf) return;
    this.columnsOf = id;
    this.columns = [];
    if (!id) return;
    const got = await request<{ columns: ScanColumn[] | null }>(`/api/scans/columns?id=${encodeURIComponent(id)}`).catch(() => null);
    if (this.columnsOf !== id) return;
    // Asked again the next time when it did not work.
    if (!got) this.columnsOf = '';
    this.columns = got?.columns ?? [];
    this.events.emit('changed', undefined);
  }

  /** A script was changed: it may have other plots. */
  forget(): void {
    this.columnsOf = '';
    void this.learn();
  }

  stop(): void {
    this.stopRun?.abort();
  }

  async run(): Promise<void> {
    this.stop();
    const setup = scanSetup.get();
    if (!setup.id) return;
    const own = new AbortController();
    Object.assign(this, { stopRun: own, of: setup, version: catalog.get(setup.id)?.updatedAt, rows: [], reply: null, error: null });
    const tell = (): void => this.events.emit('changed', undefined);
    tell();
    try {
      const { list, first } = setup;
      let r = await request<ScanReply>('/api/scans', { method: 'POST', body: JSON.stringify({ id: setup.id, inputs: setup.inputs, tf: setup.tf, ...(list ? { list } : { first }) }) });
      const url = `/api/scans/${encodeURIComponent(r.id)}`;
      const end = (): void => void request(url, { method: 'DELETE' }).catch(() => undefined);
      if (own.signal.aborted) return end();
      own.signal.addEventListener('abort', end, { once: true });
      let rows: ScanRow[] = [];
      for (let missed = 0; ; ) {
        // Another one has begun.
        if (this.stopRun !== own) return;
        rows = [...rows, ...(r.rows ?? [])];
        [this.reply, this.rows, this.columns, this.columnsOf] = [r, rows, r.columns, setup.id];
        if (r.state !== 'queued' && r.state !== 'running') break;
        tell();
        try {
          r = await request<ScanReply>(`${url}?since=${r.seq}&from=${rows.length}`);
          missed = 0;
        } catch (err) {
          // A dropped connection does not end the scan; an answer of the server does.
          if (err instanceof ApiError || ++missed > 5) throw err;
          r = { ...r, rows: [] };
          await new Promise((ok) => setTimeout(ok, 1000 * missed));
        }
      }
    } catch (err) {
      if (this.stopRun === own && !isAbort(err)) this.error = err as Error;
    } finally {
      if (this.stopRun === own) {
        this.stopRun = null;
        tell();
      }
    }
  }
}
export const scanner = new Scanner();

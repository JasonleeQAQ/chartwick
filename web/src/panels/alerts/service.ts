import { Emitter } from '../../core/events';
import { debounce } from '../../core/scheduler';
import { bulkAlerts, clearAlertsLog, cloneAlert, createAlert, deleteAlertLog, getAlertsLog, getQuiet, listAlerts, loudUntil, patchAlert, setQuiet, updateAlert } from '../../net/api';
import { socket } from '../../net/market';
import type { AlertBulkAction, AlertItem, AlertLogEntry, AlertQuiet, AlertQuietNow, AlertUpsertInput } from '../../net/types';
import { announce } from './fired';
import { isPast, toInput } from './format';
import { alertPrefs } from './prefs';
import { unlockSound } from './sound';

const RECENT = 200;
/** Out of sight for so long, in ms, is having been away */
const AWAY = 30 * 60_000;

export interface LogChange {
  /** New at the top, or changed; missing when everything was read again */
  entry?: AlertLogEntry;
  fresh?: boolean;
}

function watchVisible(fn: (visible: boolean) => void): () => void {
  const on = (): void => fn(document.visibilityState !== 'hidden');
  document.addEventListener('visibilitychange', on);
  return () => document.removeEventListener('visibilitychange', on);
}

/** The alerts on the server, as this tab knows them. */
class Alerts {
  readonly events = new Emitter<{ changed: void; log: LogChange; unread: number; reveal: string; showLog: void; quiet: void; now: void }>();
  list: readonly AlertItem[] = [];
  /** The newest entries of the log, for the count of unread ones */
  recent: readonly AlertLogEntry[] = [];
  logTotal = 0;
  /** The server has a mail server set */
  email = false;
  /** The server sends nothing to anybody: a second installation on a copy of the data */
  silent = false;
  unread = 0;
  /** When alerts may make noise, and whether they may now; null until it is known */
  quiet: AlertQuietNow | null = null;
  /** What the clock of the server is ahead of ours, seconds */
  private ahead = 0;
  /** What fired in a quiet time is to be summed up at the next look at the log */
  private lookBack = true;
  private hiddenAt = 0;
  /** An alert the list should show as soon as it is there */
  reveal: string | null = null;
  /** The panel should begin with its log */
  wantLog = false;
  /** What a click on a fired alert does */
  onJump: (symbol: string, tf?: string, time?: number) => void = () => undefined;

  start(): () => void {
    void this.refresh();
    const soon = debounce(() => void this.refresh(), 150);
    const off = [
      socket.events.on('alertsChanged', soon),
      socket.events.on('alertFired', ({ event, alert }) => {
        if (this.recent.some((e) => e.id === event.id)) return;
        this.recent = [event, ...this.recent].slice(0, RECENT);
        this.logTotal++;
        if (alert) this.keep(alert);
        this.events.emit('log', { entry: event, fresh: true });
        this.count();
        announce(event, () => {
          this.markSeen(event.firedAt);
          this.onJump(event.symbol, event.tf);
        });
      }),
      socket.events.on('alertLog', ({ event }) => {
        this.recent = this.recent.map((e) => (e.id === event.id ? event : e));
        this.events.emit('log', { entry: event });
      }),
      // Also the first time: something may fire between the list and the connection.
      socket.events.on('status', (s) => {
        if (s === 'connected') soon();
      }),
      alertPrefs.onSeen(() => this.count()),
      unlockSound(),
      () => soon.cancel(),
      watchVisible((visible) => {
        if (!visible) this.hiddenAt = Date.now();
        else if (this.lookBack || Date.now() - this.hiddenAt >= AWAY) {
          this.lookBack = true;
          soon();
        }
      }),
    ];
    this.lookBack = true;
    return () => {
      off.forEach((f) => f());
      this.events.clear();
      this.list = [];
      this.recent = [];
      this.quiet = null;
      this.logTotal = this.unread = 0;
    };
  }

  async refresh(): Promise<void> {
    try {
      const [list, log, quiet] = await Promise.all([listAlerts(), getAlertsLog({ limit: RECENT }), getQuiet().catch(() => null)]);
      if (quiet) this.setQuietNow(quiet);
      this.email = list.email;
      this.silent = list.silent;
      this.set(list.alerts);
      this.recent = log.entries;
      this.logTotal = log.total;
      // What fired before this was ever looked at is history, not news.
      if (alertPrefs.seen() === 0) alertPrefs.setSeen(log.entries[0]?.firedAt ?? 1);
      if (alertPrefs.told() === 0) alertPrefs.setTold(Math.max(alertPrefs.seen(), this.now() - 86_400));
      this.events.emit('log', {});
      this.count();
      this.sumUp();
    } catch {
      // The next change or reconnect asks again.
    }
  }

  /** Asks only where the conditions stand: a line moves on with each bar, and nobody tells. */
  async refreshNow(): Promise<void> {
    const { alerts: list } = await listAlerts().catch(() => ({ alerts: null }));
    if (!list) return;
    const same = (a: AlertItem, b: AlertItem | undefined): boolean => a.id === b?.id && a.updatedAt === b.updatedAt && a.status === b.status && a.triggerCount === b.triggerCount;
    if (list.length !== this.list.length || !list.every((a, i) => same(a, this.list[i]))) return this.set(list);
    this.list = list;
    this.events.emit('now', undefined);
  }

  get = (id: string): AlertItem | undefined => this.list.find((a) => a.id === id);

  private set(list: readonly AlertItem[]): void {
    this.list = list;
    this.events.emit('changed', undefined);
  }

  private keep(a: AlertItem): void {
    this.set(this.get(a.id) ? this.list.map((x) => (x.id === a.id ? a : x)) : [a, ...this.list]);
  }

  // --- Quiet times --------------------------------------------------------------

  private setQuietNow(q: AlertQuietNow): void {
    if (this.quiet?.quiet && !q.quiet) this.lookBack = true;
    this.quiet = q;
    this.ahead = q.now - Date.now() / 1000;
    this.events.emit('quiet', undefined);
  }

  /** The time by the clock that decides whether it is quiet */
  now = (): number => Math.floor(Date.now() / 1000 + this.ahead);

  async setQuiet(q: AlertQuiet): Promise<void> {
    this.setQuietNow(await setQuiet(q));
  }

  /** Loud until then whatever the times say; 0 ends that. */
  async loudUntil(until: number): Promise<void> {
    this.setQuietNow(await loudUntil(until));
  }

  /** One notice of what fired in a quiet time: when that is over, or when somebody comes back to the page. */
  private sumUp(): void {
    if (!this.lookBack || document.visibilityState === 'hidden') return;
    this.lookBack = false;
    const told = alertPrefs.told();
    const list = this.recent.filter((e) => e.quiet && !e.problem && e.firedAt > told);
    if (list.length > 0) void import('./summary').then((m) => m.showSummary(list, this.now));
  }

  // --- The log --------------------------------------------------------------

  private count(): void {
    const seen = alertPrefs.seen();
    const n = this.recent.filter((e) => e.firedAt > seen).length;
    if (n === this.unread) return;
    this.unread = n;
    this.events.emit('unread', n);
  }

  /** Everything up to now, or up to an entry, has been looked at. */
  markSeen(until?: number): void {
    if (until === undefined) {
      until = this.recent[0]?.firedAt ?? 0;
      if (until > alertPrefs.told() && this.recent.some((e) => e.quiet)) alertPrefs.setTold(until); // the log itself has been read
    }
    if (until > alertPrefs.seen()) alertPrefs.setSeen(until);
  }

  async clearLog(): Promise<void> {
    await clearAlertsLog();
    await this.refresh();
  }

  async removeLog(ids: readonly string[]): Promise<void> {
    for (const id of ids) await deleteAlertLog(id);
    await this.refresh();
  }

  // --- Changes ----------------------------------------------------------------

  async save(input: AlertUpsertInput, id?: string): Promise<AlertItem> {
    const saved = id ? await updateAlert(id, input) : await createAlert(input);
    this.keep(saved);
    return saved;
  }

  async patch(id: string, p: Partial<AlertUpsertInput>): Promise<AlertItem> {
    const saved = await patchAlert(id, p);
    this.keep(saved);
    return saved;
  }

  async clone(id: string): Promise<AlertItem> {
    const made = await cloneAlert(id);
    this.keep(made);
    return made;
  }

  async bulk(action: AlertBulkAction, list: readonly AlertItem[]): Promise<void> {
    if (list.length === 0) return;
    await bulkAlerts(action, list.map((a) => a.id));
    await this.refresh();
  }

  /** Makes deleted alerts anew; their ids and counts are new too. Gives the new ones. */
  async restore(gone: readonly AlertItem[]): Promise<AlertItem[]> {
    const back: AlertItem[] = [];
    const now = Date.now() / 1000;
    for (const a of gone) {
      const over = a.expiresAt !== undefined && a.expiresAt > 0 && a.expiresAt <= now;
      // It has the prices it had: a split it has not met yet is still to be carried out, one it has met is not.
      const pricedAt = Math.max(a.pricedAt ?? a.updatedAt, a.split?.at ?? 0);
      back.push(await this.save({ ...toInput(a), pricedAt, enabled: a.enabled && !over && !isPast(a) }));
    }
    return back;
  }
}

export const alerts = new Alerts();

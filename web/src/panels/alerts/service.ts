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

export interface LogChange {
  /** New at the top, or changed; missing when everything was read again */
  entry?: AlertLogEntry;
  fresh?: boolean;
}

/** The alerts on the server, as this tab knows them. */
class Alerts {
  readonly events = new Emitter<{ changed: void; log: LogChange; unread: number; reveal: string; showLog: void; quiet: void }>();
  list: readonly AlertItem[] = [];
  /** The newest entries of the log, for the count of unread ones */
  recent: readonly AlertLogEntry[] = [];
  logTotal = 0;
  unread = 0;
  /** When alerts may make noise, and whether they may now; null until it is known */
  quiet: AlertQuietNow | null = null;
  /** What the clock of the server is ahead of ours, seconds */
  private ahead = 0;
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
    ];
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
      this.set(list);
      this.recent = log.entries;
      this.logTotal = log.total;
      // What fired before this was ever looked at is history, not news.
      if (alertPrefs.seen() === 0) alertPrefs.setSeen(log.entries[0]?.firedAt ?? 1);
      this.events.emit('log', {});
      this.count();
    } catch {
      // The next change or reconnect asks again.
    }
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

  // --- The log --------------------------------------------------------------

  private count(): void {
    const seen = alertPrefs.seen();
    const n = this.recent.filter((e) => e.firedAt > seen).length;
    if (n === this.unread) return;
    this.unread = n;
    this.events.emit('unread', n);
  }

  /** Everything up to now, or up to an entry, has been looked at. */
  markSeen(until = this.recent[0]?.firedAt ?? 0): void {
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
      back.push(await this.save({ ...toInput(a), enabled: a.enabled && !over && !isPast(a) }));
    }
    return back;
  }
}

export const alerts = new Alerts();

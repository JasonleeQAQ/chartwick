import { deepEqual } from '../../core/equal';
import { Emitter } from '../../core/events';
import { getLang } from '../../core/i18n';
import { ApiError } from '../../net/api';
import { alertPrefs } from '../../panels/alerts/prefs';
import { deletePush, getPush, putPush, testPush, type PushDevice, type PushResult } from './api';
import { barOf, isFor, keyBytes, surroundings, type PushBar } from './support';

/** What stands in the way of turning it on. */
export class PushBarred extends Error {
  constructor(readonly bar: PushBar) {
    super(bar);
  }
}

const isGone = (err: unknown): boolean => err instanceof ApiError && err.status === 404;

/** Missing where the page cannot be installed: over http, in private windows, while the program is written. */
async function manager(): Promise<PushManager | null> {
  if (!surroundings().able) return null;
  const has = await navigator.serviceWorker.getRegistration();
  return has ? ((await navigator.serviceWorker.ready).pushManager ?? null) : null;
}

/** The devices that get alerts without an open page, and whether this is one of them. */
class Push {
  readonly events = new Emitter<{ changed: void }>();
  devices: readonly PushDevice[] = [];
  /** '' while the server has not answered, or when it cannot send */
  key = '';
  /** The server sends nothing to anybody, and is not to be subscribed to */
  silent = false;
  /** This browser gets them */
  here = false;

  get bar(): PushBar | null {
    return barOf(surroundings());
  }

  private get own(): PushDevice | undefined {
    return this.devices.find((d) => d.current);
  }

  async refresh(): Promise<void> {
    const got = await getPush();
    this.key = got.key;
    this.silent = got.silent === true;
    if (!deepEqual(got.devices, this.devices)) this.devices = got.devices;
    this.here = this.own !== undefined && this.bar === null && Boolean(await (await manager())?.getSubscription());
    this.events.emit('changed', undefined);
  }

  /**
   * At the start of a page: tells the server of a new address the browser has got meanwhile, goes on
   * after a session that ran out, and lets go of what was turned off from elsewhere.
   */
  async resume(): Promise<void> {
    await this.refresh();
    if (this.silent || this.bar !== null || Notification.permission !== 'granted') return;
    const m = await manager();
    let s = (await m?.getSubscription()) ?? null;
    if (m && this.own && !(s && isFor(this.key, s))) s = await this.subscribe(m);
    if (!s) return;
    try {
      await putPush(s, getLang(), true);
      await this.refresh();
    } catch (err) {
      if (isGone(err)) await s.unsubscribe();
    }
  }

  private async subscribe(m: PushManager): Promise<PushSubscription> {
    const old = await m.getSubscription();
    if (old && isFor(this.key, old)) return old;
    await old?.unsubscribe();
    return m.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(this.key) });
  }

  /** Called by a click: browsers only ask for the permission then. */
  async turnOn(): Promise<void> {
    if (this.bar) throw new PushBarred(this.bar);
    if ((await Notification.requestPermission()) !== 'granted') throw new PushBarred('denied');
    const m = await manager();
    if (!m) throw new PushBarred('missing');
    await putPush(await this.subscribe(m), getLang(), false);
    // Whoever turns it on wants the next alert there, unless they have said otherwise.
    alertPrefs.offerPush();
    await this.refresh();
  }

  async turnOff(): Promise<void> {
    if (this.own) await this.remove(this.own);
  }

  async remove(d: PushDevice): Promise<void> {
    try {
      await deletePush(d.id);
    } catch (err) {
      if (!isGone(err)) throw err;
    }
    if (d.current) await (await (await manager())?.getSubscription())?.unsubscribe();
    await this.refresh();
  }

  async test(d: PushDevice): Promise<PushResult> {
    try {
      return await testPush(d.id);
    } catch (err) {
      if (!isGone(err)) throw err;
      return { ok: false, gone: true };
    } finally {
      await this.refresh().catch(() => undefined);
    }
  }
}

export const push = new Push();

import { chartStrip } from '../../app/slots';
import type { ChartController } from '../../chart/controller';
import { charts } from '../../chart/host';
import { docs } from '../../core/docs';
import { Emitter } from '../../core/events';
import { t } from '../../core/i18n';
import { debounce } from '../../core/scheduler';
import { prefs } from '../../core/store';
import { workspace } from '../../layout/workspace';
import { getBars } from '../../net/api';
import { toast } from '../../ui/toast';
import { firstTime } from './feed';
import { pickBar } from './picker';
import { ReplaySession, SPEEDS, type ReplayState } from './session';
import { readTab, vetReplay, writeTab } from './tab';

/** Of this tab, so that a reload finds the replay before the first chart is made. */
/** The last replay, for any device */
const DOC = 'replay';

export const replay = new ReplaySession({
  fetch: getBars,
  charts: () => charts.all(),
  layout: () => workspace.id,
  now: () => Date.now() / 1000,
});

export const formatSpeed = (n: number): string => String(n);

/** Choosing the first bar. */
class ReplayUi {
  readonly events = new Emitter<{ changed: void }>();
  private stop: (() => void) | null = null;

  get picking(): boolean {
    return this.stop !== null;
  }

  pick(): void {
    this.cancel();
    this.stop = pickBar(
      replay.on && !replay.all ? charts.all().filter(replay.has) : charts.all(),
      (c, time) => {
        this.stop = null;
        void replay.start(c, time, { all: wantsAll() });
        this.events.emit('changed', undefined);
      },
      () => {
        this.stop = null;
        this.events.emit('changed', undefined);
      },
    );
    this.events.emit('changed', undefined);
  }

  cancel(): void {
    if (!this.stop) return;
    this.stop();
    this.stop = null;
    this.events.emit('changed', undefined);
  }
}
export const replayUi = new ReplayUi();

export const wantsAll = (): boolean => (replay.on ? replay.all : prefs.get<boolean>('replayAll', false));

export async function startReplay(c: ChartController, time: number): Promise<boolean> {
  replayUi.cancel();
  return replay.start(c, time, { all: wantsAll() });
}

/** Time of the oldest bar there is. */
export async function firstBar(c: ChartController): Promise<number | null> {
  const from = await firstTime(getBars, c.symbol, c.tf, c.session, Date.now() / 1000);
  if (from === null) return null;
  const res = await getBars(c.symbol, c.tf, { from, limit: 60, session: c.session, adj: c.adj });
  // Something must be to the left of the first step.
  return res.t[Math.min(res.t.length - 1, 30)] ?? null;
}

export async function randomBar(c: ChartController): Promise<number | null> {
  const res = await getBars(c.symbol, c.tf, { limit: 5000, session: c.session, adj: c.adj });
  const n = res.t.length;
  if (n < 10) return null;
  const from = Math.min(100, Math.floor(n / 4));
  const to = n - Math.min(50, Math.floor(n / 4));
  return res.t[from + Math.floor(Math.random() * (to - from))];
}

// --- Storing ---------------------------------------------------------------------

let last: ReplayState | null = null;
export const lastReplay = (): ReplayState | null => last;

const saveDoc = debounce((s: ReplayState) => {
  void docs.put('misc', DOC, s).catch(() => undefined);
}, 1500);

export function registerReplayService(): () => void {
  const speed = prefs.get<number>('replaySpeed', 1);
  if (SPEEDS.some((x) => x === speed)) replay.setSpeed(speed);
  const stored = readTab();
  if (stored) replay.restore(stored);
  // Not the whole list: the pictures are of this kind too.
  docs
    .ids('misc')
    .then((ids) => (ids.includes(DOC) ? docs.get<unknown>('misc', DOC) : null))
    .then(
      (d) => (last ??= vetReplay(d?.data)),
      () => undefined,
    );

  let strip: (() => void) | null = null;
  const show = (): void => {
    const want = replay.on || replayUi.picking;
    if (want && !strip) {
      strip = chartStrip.register({
        id: 'replay',
        order: 10,
        create: (host) => {
          let undo: (() => void) | null = null;
          let gone = false;
          void import('./strip').then((m) => {
            if (!gone) undo = m.createReplayStrip(host);
          });
          return () => {
            gone = true;
            undo?.();
          };
        },
      });
    } else if (!want && strip) {
      strip();
      strip = null;
    }
  };
  const store = (): void => {
    const s = replay.snapshot();
    writeTab(s);
    if (s) {
      last = s;
      saveDoc(s);
    } else saveDoc.flush();
  };
  const off = [
    replay.events.on('changed', () => {
      show();
      store();
    }),
    replay.events.on('time', store),
    replay.events.on('notice', (n) => toast({ title: t(n.key, n.vars) })),
    replayUi.events.on('changed', show),
    workspace.events.on('cells', () => {
      replayUi.cancel();
      replay.tidy();
    }),
  ];
  show();
  return () => {
    replayUi.cancel();
    strip?.();
    off.forEach((f) => f());
  };
}

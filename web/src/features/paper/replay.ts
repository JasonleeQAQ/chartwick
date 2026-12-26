import type { ChartController } from '../../chart/controller';
import { charts } from '../../chart/host';
import { t } from '../../core/i18n';
import { getBars } from '../../net/api';
import type { Bar } from '../../net/types';
import { confirmDialog } from '../../ui/dialog';
import { toast } from '../../ui/toast';
import { grainsOf } from '../replay/feed';
import { replay } from '../replay/service';
import { ReplayFeeder, skipped } from './feeder';
import { errorText } from './format';
import { sizeOf } from './math';
import { paper } from './service';
import type { Feed, PaperAccount } from './types';
import { Unseen, type Like } from './unseen';

/** Accounts of the last replays that are kept: so many can run at once, on several devices, without one ending another's trades. */
const MOST_REPLAYS = 4;
/** The account of this tab, for its next replay */
const TAB = 'chartwick.replay.account';

let making: Promise<PaperAccount> | null = null;

const busy = (a: PaperAccount): boolean => a.orders.length > 0 || Object.keys(a.positions).length > 0;
/** Has the engine been given a time since the last reset? */
const used = (a: PaperAccount): boolean => busy(a) || (a.clock ?? 0) > 0;
const wantedOf = (a: PaperAccount): Set<string> => new Set([...Object.keys(a.positions), ...a.orders.map((o) => o.symbol)]);

/** The account a replay trades with. */
export function ensureReplayAccount(): Promise<PaperAccount> {
  const known = paper.replayAccount;
  if (known) return Promise.resolve(known);
  making ??= choose().finally(() => (making = null));
  return making;
}

const tabAccount = (): string => {
  try {
    return sessionStorage.getItem(TAB) ?? '';
  } catch {
    return '';
  }
};

const bind = (a: PaperAccount): PaperAccount => {
  try {
    sessionStorage.setItem(TAB, a.id);
  } catch {
    // Then its next replay takes another one.
  }
  replay.bind(a.id, a.resetAt);
  return a;
};

/** For a new replay: that of this tab, a further one with the rules of the last, or the one that was not used for longest. */
async function choose(): Promise<PaperAccount> {
  if (!paper.loaded) await paper.load();
  const all = paper.replays();
  const last = all[0] as PaperAccount | undefined;
  const rules = last && { name: last.name, currency: last.currency, start: last.start, settings: last.settings };
  const own = all.find((a) => a.id === tabAccount());
  if (own) return bind(used(own) ? (await paper.reset(own.id)).account : own);
  if (all.length < MOST_REPLAYS) {
    try {
      return bind(await paper.create({ kind: 'replay', ...rules }));
    } catch (err) {
      // There may be as many accounts as there can be.
      if (!last) throw err;
    }
  }
  return bind((await paper.reset(all[all.length - 1].id, rules)).account);
}

const wire = (bars: readonly Bar[]): Feed['bars'] => bars.map((b) => ({ t: b.time, o: b.open, h: b.high, l: b.low, c: b.close }));

const feeder = new ReplayFeeder(
  async (f) => {
    const a = paper.replayAccount;
    if (a) await paper.bars(a, f);
  },
  (err) => {
    replay.pause();
    toast({ title: t('common.failed', { error: errorText(err) }), kind: 'error' });
  },
);

const unseen = new Unseen(getBars, () => Date.now() / 1000);
/** Up to when the bars of a symbol are on their way: an order may be sent while the replay goes on, and is known only later. */
const fed = new Map<string, number>();

/** The last bar a chart shows: its close is the price an order meets now. */
async function present(c: ChartController): Promise<Feed | undefined> {
  // Else an order just after a jump, or on another symbol, would meet the price of before.
  await replay.settled(c);
  await feeder.flush();
  const last = c.data.allSourceBars().at(-1);
  if (!last || c.stale) return undefined;
  fed.set(c.symbol, replay.time);
  // One second at the present time: a mark, not a bar an older order could still be filled by.
  const { close } = last;
  return { symbol: c.symbol, size: 1, bars: [{ t: replay.time - 1, o: close, h: close, l: close, c: close }] };
}

const like = (): Like | null => {
  const c = replay.leader();
  const f = c && replay.feedOf(c);
  return f ? { tf: f.tf, grain: f.grain, session: f.session, adj: f.adj } : null;
};

/** One chart for each symbol, that of the replay first: its bars end where a jump does. */
const seen = (): Map<string, ChartController> => {
  const lead = replay.leader();
  const list = charts.all().filter(replay.has).sort((x, y) => Number(y === lead) - Number(x === lead));
  const out = new Map<string, ChartController>();
  for (const c of list) if (!out.has(c.symbol)) out.set(c.symbol, c);
  return out;
};

/** Bars that were not shown one by one: orders are filled by them all the same. */
const over = (symbol: string, x: Like, lead: boolean, from: number, to: number): Promise<Feed[]> => {
  const small = grainsOf(x.tf);
  const fine = small.includes(x.grain) ? x.grain : (small[0] ?? '');
  return skipped(getBars, { symbol, tf: x.tf, fine, lead, session: x.session, adj: x.adj }, from, to);
};
const jumped = (...a: Parameters<typeof over>): void => feeder.later(over(...a));

/** A bar that had begun before counts only from there on: the interval got longer in the middle of it, and the engine would leave it out. */
const begun = (bars: readonly Bar[], since: number): boolean => bars.length > 0 && bars[0].time < since;

/** What the account has not had of the time up to now: the page was closed while bars were on their way, or before it knew the account. */
function catchUp(a: PaperAccount): void {
  const x = like();
  if (!x) return;
  for (const symbol of wantedOf(a)) {
    const from = a.checked?.[symbol] ?? a.clock ?? 0;
    fed.set(symbol, replay.time);
    if (from > 0 && from < replay.time) jumped(symbol, x, false, from, replay.time);
  }
}

function forward(a: PaperAccount, from: number, to: number, jump: boolean): void {
  const x = like();
  const on = seen();
  const wanted = wantedOf(a);
  const begin = (symbol: string): number => Math.min(from, (wanted.has(symbol) && fed.get(symbol)) || from);
  if (jump) unseen.clear();
  else unseen.keep((s) => wanted.has(s) && !on.has(s));
  if (!x) return;
  for (const [symbol, c] of on) {
    const since = begin(symbol);
    const { size, bars } = jump ? { size: 0, bars: [] } : replay.steps(c, since, to);
    if (jump || begun(bars, since)) {
      if (wanted.has(symbol)) jumped(symbol, { ...x, tf: c.tf, session: c.session, adj: c.adj }, replay.leader() === c, since, to);
    } else {
      // A bar that is not over yet is given when it is.
      if (bars.length === 0) continue;
      const list = wire(bars);
      feeder.add({ symbol, size: sizeOf(list, size, to), bars: list });
    }
    fed.set(symbol, to);
  }
  for (const symbol of wanted) {
    if (on.has(symbol)) continue;
    if (jump) {
      jumped(symbol, x, false, begin(symbol), to);
      fed.set(symbol, to);
    } else feeder.later(along(symbol, x, begin(symbol), to));
  }
}

async function along(symbol: string, x: Like, from: number, to: number): Promise<Feed[]> {
  const { size, bars, since } = await unseen.steps(symbol, x, from, to);
  if (bars.length === 0) return [];
  fed.set(symbol, to);
  if (begun(bars, since)) return over(symbol, x, false, since, to);
  const list = wire(bars);
  return [{ symbol, size: sizeOf(list, size, to), bars: list }];
}

/** Trading inside a replay: its account gets the bars the replay goes through, and starts over with it. */
export function registerReplayTrading(): () => void {
  paper.feed = present;

  const forget = (): void => {
    feeder.clear();
    unseen.clear();
    fed.clear();
  };

  replay.reached = (s) => {
    const a = paper.get(s.account ?? '');
    return a && a.resetAt === s.since ? (a.clock ?? 0) : 0;
  };
  replay.guard = async (to) => {
    await feeder.flush();
    const now = paper.replayAccount;
    if (!now || !used(now)) return true;
    if (to === null) {
      if ((await paper.history(now)).fills.length === 0) return true;
      const { showResult } = await import('./result');
      return showResult(now);
    }
    const ok = await confirmDialog({ title: t('paper.back.title'), message: t('paper.back.ask'), confirm: t('paper.back.ok') });
    if (ok) {
      forget();
      await paper.reset(now.id);
    }
    return ok;
  };

  /** A replay that began anew gets a fresh account; one that goes on keeps the one it had. */
  const begin = async (restored: boolean): Promise<void> => {
    forget();
    const s = replay.snapshot();
    if (!s) return;
    const had = paper.get(s.account ?? '');
    // Older pages had one account for all, and did not say which.
    const old = restored && s.account === undefined ? paper.replays().at(0) : undefined;
    const a = had && (restored || had.resetAt === s.since) ? had : old;
    if (a) catchUp(bind(a));
    else {
      replay.bind(undefined);
      await ensureReplayAccount();
    }
  };

  let was = false;
  const look = (restored: boolean): void => {
    if (!paper.loaded) return;
    const fresh = replay.on && !was;
    was = replay.on;
    if (fresh) void begin(restored).catch(() => undefined);
  };
  let restored = replay.on;
  const off = [
    replay.events.on('time', ({ from, to, jump }) => {
      const a = paper.replayAccount;
      if (to > from && from > 0 && a && busy(a)) forward(a, from, to, jump);
    }),
    replay.events.on('changed', () => {
      if (!replay.on) restored = false;
      look(restored);
    }),
    paper.events.on('changed', () => {
      look(restored);
      // Started over by hand: it is still that of this replay.
      const a = paper.replayAccount;
      if (a) replay.bind(a.id, a.resetAt);
    }),
  ];
  return () => {
    paper.feed = null;
    replay.guard = null;
    replay.reached = null;
    off.forEach((f) => f());
  };
}

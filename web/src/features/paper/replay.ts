import type { ChartController } from '../../chart/controller';
import { charts } from '../../chart/host';
import { t } from '../../core/i18n';
import { intervalSeconds } from '../../core/time';
import type { Bar } from '../../net/types';
import { confirmDialog } from '../../ui/dialog';
import { toast } from '../../ui/toast';
import { replay } from '../replay/service';
import { errorText } from './format';
import { sizeOf } from './math';
import { paper } from './service';
import type { Feed, PaperAccount } from './types';

/** Bars sent at once; the server takes 5,000 in a megabyte. */
const PART = 2000;

let making: Promise<PaperAccount> | null = null;

/** The account a replay trades with. */
export function ensureReplayAccount(): Promise<PaperAccount> {
  const known = paper.replayAccount;
  if (known) return Promise.resolve(known);
  making ??= paper.create({ kind: 'replay' }).finally(() => (making = null));
  return making;
}

const busy = (a: PaperAccount): boolean => a.orders.length > 0 || Object.keys(a.positions).length > 0;
/** Has the engine been given a time since the last reset? */
const used = (a: PaperAccount): boolean => busy(a) || (a.clock ?? 0) > 0;

const wire = (bars: readonly Bar[]): Feed['bars'] => bars.map((b) => ({ t: b.time, o: b.open, h: b.high, l: b.low, c: b.close }));

/** Bars on their way to the server, by symbol. One request at a time: at ten steps a second they are sent together. */
class ReplayFeeder {
  private waiting: Feed[] = [];
  private sending: Promise<void> | null = null;

  add(f: Feed): void {
    const last = this.waiting.filter((w) => w.symbol === f.symbol).at(-1);
    if (last && last.size === f.size) last.bars.push(...f.bars);
    else this.waiting.push({ ...f, bars: [...f.bars] });
    void this.flush();
  }

  clear(): void {
    this.waiting = [];
  }

  flush(): Promise<void> {
    this.sending ??= this.run().finally(() => {
      this.sending = null;
      if (this.waiting.length > 0) void this.flush();
    });
    return this.sending;
  }

  private async run(): Promise<void> {
    while (this.waiting.length > 0) {
      const list = this.waiting;
      this.waiting = [];
      const a = paper.replayAccount;
      if (!a) return;
      for (const f of list) {
        for (let i = 0; i < f.bars.length; i += PART) {
          try {
            await paper.bars(a, { ...f, bars: f.bars.slice(i, i + PART) });
          } catch (err) {
            replay.pause();
            toast({ title: t('common.failed', { error: errorText(err) }), kind: 'error' });
            return;
          }
        }
      }
    }
  }
}

const feeder = new ReplayFeeder();

/** The last bar a chart shows: its close is the price an order meets now. */
async function present(c: ChartController): Promise<Feed | undefined> {
  await feeder.flush();
  const last = c.data.allSourceBars().at(-1);
  if (!last) return undefined;
  // One second at the present time: a mark, not a bar an older order could still be filled by.
  const { close } = last;
  return { symbol: c.symbol, size: 1, bars: [{ t: replay.time - 1, o: close, h: close, l: close, c: close }] };
}

/** Trading inside a replay: its account gets the bars the replay goes through, and starts over with it. */
export function registerReplayTrading(): () => void {
  paper.feed = present;

  const reset = async (): Promise<void> => {
    feeder.clear();
    const a = paper.replayAccount;
    if (a && used(a)) await paper.reset(a.id);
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
    if (ok) await reset();
    return ok;
  };

  let was = replay.on;
  const off = [
    replay.events.on('time', ({ from, to, jump }) => {
      const a = paper.replayAccount;
      if (!to || !from || !a || !busy(a)) return;
      if (jump) {
        // Forward past bars that were not shown: orders are filled by them all the same.
        if (to > from) for (const c of charts.all()) if (replay.has(c) && (a.positions[c.symbol] || a.orders.some((o) => o.symbol === c.symbol))) void skip(c, from, to);
        return;
      }
      const done = new Set<string>();
      for (const c of charts.all()) {
        if (!replay.has(c) || done.has(c.symbol)) continue;
        const { size, bars } = replay.steps(c, from, to);
        if (bars.length === 0) continue;
        done.add(c.symbol);
        const list = wire(bars);
        feeder.add({ symbol: c.symbol, size: sizeOf(list, size, to), bars: list });
      }
    }),
    replay.events.on('changed', () => {
      // A new replay starts with a fresh account; a reload goes on with the one it had.
      if (replay.on && !was && paper.loaded) void reset().catch(() => undefined);
      was = replay.on;
    }),
  ];
  return () => {
    paper.feed = null;
    replay.guard = null;
    off.forEach((f) => f());
  };
}

/** Bars between two times of a jump, of the chart's own size. */
async function skip(c: ChartController, from: number, to: number): Promise<void> {
  const { getBars } = await import('../../net/api');
  const res = await getBars(c.symbol, c.tf, { from, to: to - 1, limit: 5000, session: c.session, adj: c.adj }).catch(() => null);
  if (!res || !replay.on) return;
  const bars = res.t.map((x, i) => ({ t: x, o: res.o[i], h: res.h[i], l: res.l[i], c: res.c[i] })).filter((b) => b.t >= from && b.t < to);
  if (bars.length > 0) feeder.add({ symbol: c.symbol, size: sizeOf(bars, intervalSeconds(c.tf), to), bars });
}

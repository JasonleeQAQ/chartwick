import type { Adj, Bar, Session } from '../../net/types';
import { ReplayFeed, type FetchBars } from '../replay/feed';

/** Which bars are read for a symbol: as on the chart that leads the replay */
export interface Like {
  tf: string;
  grain: string;
  session: Session | undefined;
  adj: Adj | undefined;
}

/**
 * Bars of symbols that have a position or orders and are on no chart of the replay. They are read along without being
 * seen: a stop holds also when somebody looks at another chart.
 */
export class Unseen {
  /** `at`: up to when its bars were given; one that is not over yet is given when it is. */
  private known = new Map<string, { feed: ReplayFeed | null; at: number; turn: Promise<unknown> }>();

  constructor(
    private readonly fetch: FetchBars,
    private readonly now: () => number,
  ) {}

  /** The bars that were over by `to` and are not given yet, the first time those after `from`. */
  steps(symbol: string, like: Like, from: number, to: number): Promise<{ size: number; bars: Bar[]; since: number }> {
    const x = this.known.get(symbol) ?? { feed: null, at: from, turn: Promise.resolve() };
    this.known.set(symbol, x);
    const next = x.turn.then(async () => {
      let { feed } = x;
      if (!feed || feed.tf !== like.tf || feed.grain !== like.grain || feed.session !== like.session || feed.adj !== like.adj) {
        const { adj } = like;
        x.feed = feed = new ReplayFeed((s, tf, q) => this.fetch(s, tf, adj ? { ...q, adj } : q), symbol, like.tf, like.session, like.grain, this.now, adj);
      }
      const since = x.at;
      await feed.ensure(since);
      await feed.reach(to);
      const got = feed.steps(since, to);
      if (got.bars.length > 0) x.at = to;
      return { ...got, since };
    });
    x.turn = next.catch(() => undefined);
    return next;
  }

  /** The bars of all others are not wanted any more. */
  keep(symbols: (s: string) => boolean): void {
    for (const s of [...this.known.keys()]) if (!symbols(s)) this.known.delete(s);
  }

  clear(): void {
    this.known.clear();
  }
}

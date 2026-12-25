import { Emitter } from '../core/events';
import { getIndicators } from '../net/api-first';
import type { IndicatorInfo } from '../net/types';
import { currentId, setOtherNames } from './other-names';
import { FINANCIALS } from './option-names';

/** The list of indicators and scripts that exist, read once and again after a script changed. */
class Catalog {
  readonly events = new Emitter<{ changed: void }>();
  private list: Promise<IndicatorInfo[]> | null = null;
  private known = new Map<string, IndicatorInfo>();

  load(): Promise<IndicatorInfo[]> {
    if (!this.list) {
      this.list = getIndicators().then(async ({ indicators: l = [], names }) => {
        setOtherNames(names);
        if (l.some((i) => i.id === FINANCIALS)) await import('./offers').catch(() => undefined);
        return l;
      });
      this.list.then(
        (l) => (this.known = new Map(l.map((i) => [i.id, i]))),
        () => (this.list = null),
      );
    }
    return this.list;
  }

  /** What can be put on a chart, with some scripts once for each thing they draw: see offers.ts */
  async offers(): Promise<IndicatorInfo[]> {
    const [l, { offers }] = await Promise.all([this.load(), import('./offers')]);
    return offers(l);
  }

  /** What is known without asking */
  get(id: string): IndicatorInfo | undefined {
    return this.known.get(currentId(id));
  }

  /** The user's own scripts, as far as they are known */
  users(): IndicatorInfo[] {
    return Array.from(this.known.values()).filter((i) => i.kind === 'user');
  }

  invalidate(): void {
    this.list = null;
    this.events.emit('changed', undefined);
    // Menus ask get(), which does not load anything.
    void this.load().catch(() => undefined);
  }
}

export const catalog = new Catalog();


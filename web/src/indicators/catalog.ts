import { Emitter } from '../core/events';
import { prefs } from '../core/store';
import { getIndicators } from '../net/api-first';
import type { IndicatorInfo } from '../net/types';
import { FINANCIALS } from './option-names';

/** The list of indicators and scripts that exist, read once and again after a script changed. */
class Catalog {
  readonly events = new Emitter<{ changed: void }>();
  private list: Promise<IndicatorInfo[]> | null = null;
  private known = new Map<string, IndicatorInfo>();

  load(): Promise<IndicatorInfo[]> {
    if (!this.list) {
      this.list = getIndicators().then(async (l) => {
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
    return this.known.get(id);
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

const FAVORITES = 'indicatorFavorites';
export const favorites = {
  has: (id: string): boolean => prefs.get<string[]>(FAVORITES, []).includes(id),
  toggle(id: string): void {
    const now = prefs.get<string[]>(FAVORITES, []);
    prefs.set(FAVORITES, now.includes(id) ? now.filter((x) => x !== id) : [...now, id]);
  },
};

const RECENT = 'indicatorRecent';
/** The last ones put on a chart, newest first */
export const recent = {
  list: (): string[] => prefs.get<string[]>(RECENT, []),
  add(id: string): void {
    prefs.set(RECENT, [id, ...recent.list().filter((x) => x !== id)].slice(0, 8));
  },
};

export const isUserScript = (id: string): boolean => id.startsWith('user:');

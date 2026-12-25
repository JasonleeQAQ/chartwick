import { docs } from '../../core/docs';
import { deepEqual } from '../../core/equal';
import { Emitter } from '../../core/events';
import type { Doc } from '../../net/types';
import { market, MARKETS, type MarketId } from './market';
import { presetIds, presetScreen, queryOf, readScreen, type PresetId, type Screen } from './model';
import { recentIds, screen as shown } from './state';

export interface SavedScreen {
  name: string;
  screen: Screen;
  /** Left out for stocks, as it was before there were others */
  market?: MarketId;
  /** What it asks the server, for the alerts on it; an earlier version leaves it out */
  ask?: string;
}

export function askOf(s: Screen): string {
  const p = new URLSearchParams(queryOf(s, { offset: 0, limit: 1 }));
  p.delete('offset');
  p.delete('limit');
  return p.toString();
}

/** Screens the user has given a name, on the server. */
class Screens {
  readonly events = new Emitter<{ changed: void }>();
  private docs: Array<Doc<SavedScreen>> = [];
  private started = false;

  /** Those of the market that is shown */
  list(): Array<Doc<SavedScreen>> {
    if (!this.started) {
      this.started = true;
      docs.onChange('screener', () => void this.load());
      void this.load();
    }
    return this.docs.filter((d) => (d.data.market ?? 'stocks') === market.id);
  }

  get = (id: string): Doc<SavedScreen> | undefined => this.docs.find((d) => d.id === id);

  async load(): Promise<void> {
    const all = await docs.list<Partial<SavedScreen> | null>('screener').catch(() => null);
    if (!all) return;
    this.docs = all
      .filter((d) => typeof d.data?.name === 'string' && d.data.name !== '')
      .map((d) => {
        // Of a market that is not offered now, too: else it would become one of the US stocks when it is saved again.
        const of = (Object.keys(MARKETS) as MarketId[]).find((m) => m !== 'stocks' && m === d.data?.market);
        return { ...d, data: { name: String(d.data?.name), screen: readScreen(d.data?.screen, MARKETS[of ?? 'stocks']), ...(of ? { market: of } : {}), ...(typeof d.data?.ask === 'string' ? { ask: d.data.ask } : {}) } };
      })
      .sort((a, b) => a.data.name.localeCompare(b.data.name));
    this.events.emit('changed', undefined);
  }

  /** One of the same name is replaced. Gives its id. */
  async save(name: string, screen: Screen): Promise<string> {
    await this.load();
    const id = this.list().find((d) => d.data.name === name)?.id ?? `s-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    await docs.put<SavedScreen>('screener', id, { name, screen, ask: askOf(screen), ...(market.id === 'stocks' ? {} : { market: market.id }) });
    await this.load();
    return id;
  }

  /** Puts another screen under the name it has. */
  async replace(id: string, screen: Screen): Promise<void> {
    const d = this.get(id);
    if (!d) return;
    await docs.put<SavedScreen>('screener', id, { ...d.data, screen, ask: askOf(screen) });
    await this.load();
  }

  async rename(id: string, name: string): Promise<void> {
    const d = this.get(id);
    if (!d) return;
    await docs.put<SavedScreen>('screener', id, { ...d.data, name });
    await this.load();
  }

  /** The server can look at it by itself: one that an earlier version saved says now what it asks. */
  async ready(id: string): Promise<void> {
    const d = this.get(id);
    if (d && d.data.ask !== askOf(d.data.screen)) await this.replace(id, d.data.screen);
  }

  async remove(id: string): Promise<void> {
    await docs.del('screener', id);
    await this.load();
  }
}

export const screens = new Screens();

/** What the screen on the page was opened as, and whether it is not that any more */
export function openedAs(): { preset?: PresetId; own?: Doc<SavedScreen>; changed: boolean } {
  const preset = presetIds(market.now).find((p) => shown.id === `preset:${p}`);
  const own = preset ? undefined : screens.list().find((d) => d.id === shown.id);
  const was = preset ? presetScreen(preset, market.now) : own?.data.screen;
  return { preset, own, changed: was !== undefined && !deepEqual({ ...shown.get() }, { ...was }) };
}

/** The screens opened last that are still there */
export const recent = {
  list: (): Array<{ preset: PresetId } | { id: string; name: string }> =>
    recentIds.get().flatMap((x): Array<{ preset: PresetId } | { id: string; name: string }> => {
      const preset = presetIds(market.now).find((p) => x === `preset:${p}`);
      if (preset) return [{ preset }];
      const own = screens.get(x);
      return own ? [{ id: x, name: own.data.name }] : [];
    }),
  add: (id: string): void => recentIds.add(id),
  clear: (): void => recentIds.clear(),
};

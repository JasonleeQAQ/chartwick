import { addMessages, getLang, t } from '../../core/i18n';
import { Emitter, type Unsub } from '../../core/events';
import { request } from '../../net/api';
import { ABROAD, type AbroadId } from './tabs';

/** What the server says of a market whose shares its owner has listed (docs/EXTRAS.md) */
export interface Offer {
  market: string;
  count: number;
  source: string;
  date: string;
  /** Which shares they are, in a few words */
  covers?: string;
  coversZh?: string;
  /** Whose members are marked */
  indices: ReadonlyArray<{ id: string; name: string }>;
  industries: readonly string[];
  /** Whether it says of what sector the shares are */
  sectors: boolean;
}

/** A page does not wait longer than this for the answer; then these markets are there the next time it is opened. */
const PATIENCE_MS = 5_000;

const events = new Emitter<{ changed: void }>();
let all: Partial<Record<AbroadId, Offer>> = {};
let asked: Promise<void> | null = null;

/** The markets of other countries that are offered. A page asks (`load`) before it is made. */
export const offers = {
  get: (id: AbroadId): Offer | undefined => all[id],
  ids: (): AbroadId[] => ABROAD.filter((id) => all[id]),
  set(list: readonly Offer[]): void {
    all = Object.fromEntries(ABROAD.flatMap((id) => list.filter((o) => o.market === id).map((o) => [id, o])));
    // An id means the same index in every list.
    const names = Object.fromEntries(list.flatMap((o) => o.indices.flatMap(({ id, name }) => [[`mkt.index.${id}`, name], [`heat.set.${id}`, name]])));
    addMessages({ en: names, zh: names });
    events.emit('changed', undefined);
  },
  on: (fn: () => void): Unsub => events.on('changed', fn),
  /** Asks once in a page load, and again after a question that failed. */
  load(): Promise<void> {
    asked ??= request<{ markets: Offer[] }>('/api/markets/abroad').then(
      (r) => offers.set(r.markets),
      () => void (asked = null),
    );
    return Promise.race([asked, new Promise<void>((r) => setTimeout(r, PATIENCE_MS))]);
  },
};

/** Which shares the lists have: "Hong Kong: …; Tokyo: …" */
export const coversText = (): string =>
  offers
    .ids()
    .map((id) => {
      const o = offers.get(id);
      const what = (getLang() === 'zh' && o?.coversZh) || o?.covers;
      return t('mkt.covers.place', { place: t(`mkt.place.${id}`), what: what ?? t('mkt.covers.count', { n: (o?.count ?? 0).toLocaleString('en-US') }) });
    })
    .join(t('mkt.covers.and'));

import { t } from '../core/i18n';
import { searchPlaces } from '../net/api';
import type { SearchLimits, SearchPlaces } from '../net/types';
import { h } from '../ui/dom';
import { icon } from '../ui/icons';
import { openMenu, type MenuItem } from '../ui/menu';
import { toast } from '../ui/toast';

type Limit = Pick<SearchLimits, 'exchange' | 'source'>;

let known: Promise<SearchPlaces> | null = null;
const places = (): Promise<SearchPlaces> =>
  (known ??= searchPlaces().catch((err: Error) => {
    known = null;
    throw err;
  }));

export interface PlacePicker {
  el: HTMLButtonElement;
  now(): Limit;
  /** Kind of all symbols there, '' for several or no limit */
  kind(): string;
  clear(): void;
}

/** The chip that limits a symbol search to one exchange, or to one source of prices. */
export function placePicker(changed: () => void): PlacePicker {
  let limit: Limit = {};
  let kind = '';
  const el: HTMLButtonElement = h('button', { type: 'button', class: 'chip search-place', 'aria-haspopup': 'menu' });
  const show = (): void => {
    const name = limit.exchange ?? limit.source;
    el.setAttribute('aria-pressed', String(name !== undefined));
    el.replaceChildren(h('span', null, name ?? t('search.places.all')), icon('chevron-down'));
  };
  const choose = (to: Limit, of = ''): void => {
    limit = to;
    kind = of;
    show();
    changed();
  };
  const items = ({ exchanges, sources }: SearchPlaces): MenuItem[] => {
    // One with symbols of several kinds stands where most of them are.
    const kinds = [...new Set(exchanges.map((e) => e.kind || 'stock'))];
    return [
      { id: 'place.all', label: t('search.places.all'), checked: !limit.exchange && !limit.source, run: () => choose({}) },
      ...kinds.flatMap((k): MenuItem[] => [
        { header: t(`kind.${k}`) },
        ...exchanges
          .filter((e) => (e.kind || 'stock') === k)
          .map((e) => ({ id: 'place.exchange', label: e.name, checked: limit.exchange === e.name, run: () => choose({ exchange: e.name }, e.kind) })),
      ]),
      { header: t('search.places.sources') },
      ...sources.map((s) => ({ id: 'place.source', label: s.name, checked: limit.source === s.name, run: () => choose({ source: s.name }, s.kind) })),
    ];
  };
  el.addEventListener('click', (ev) => {
    const selectFirst = ev.detail === 0;
    places().then(
      (p) => el.isConnected && openMenu(el, items(p), { sheet: true, title: t('search.places'), selectFirst }),
      (err: Error) => toast({ title: t('search.failed', { error: err.message }), kind: 'error' }),
    );
  });
  show();
  return { el, now: () => limit, kind: () => kind, clear: () => (limit = {}, (kind = ''), show()) };
}

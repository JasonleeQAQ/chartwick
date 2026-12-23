import { Emitter, type Unsub } from '../../core/events';
import { t } from '../../core/i18n';
import { h, isPhone, isTouch } from '../../ui/dom';
import { createSplitter } from '../../ui/splitter';
import type { WatchView } from '../watchlist/view';

/** Whether and how high belongs to the device, as with the panels (panels/registry.ts). */
const KEY = 'chartwick.details';
const HEIGHT = 320;
const LEAST = 120;

interface Place {
  on?: boolean;
  height?: number;
}

function read(): Place {
  try {
    const o = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Record<keyof Place, unknown>> | null;
    return { on: typeof o?.on === 'boolean' ? o.on : undefined, height: typeof o?.height === 'number' ? o.height : undefined };
  } catch {
    return {};
  }
}

let place = read();
const events = new Emitter<{ changed: void }>();

function store(part: Place): void {
  place = { ...place, ...part };
  try {
    localStorage.setItem(KEY, JSON.stringify(place));
  } catch {
    // Without storage it is as by default the next time.
  }
  events.emit('changed', undefined);
}

export const below = {
  /** A small screen has room for the list only. */
  get on(): boolean {
    return place.on ?? !(isTouch() || isPhone());
  },
  toggle: (): void => store({ on: !below.on }),
};

/** The details of the chart's symbol below the watchlist, with an edge that can be dragged. */
export function detailsBelow(v: WatchView): Unsub {
  const host = v.rows.el.parentElement;
  if (!host) return () => undefined;
  const room = h('div', { class: 'dt-below', role: 'region', 'aria-label': t('panel.details') });
  const most = (): number => Math.max(LEAST, host.clientHeight - 170);
  const size = (px: number): number => Math.round(Math.max(LEAST, Math.min(px, most())));
  const apply = (px: number): void => room.style.setProperty('--dt-size', `${px}px`);
  let from = 0;
  let now = place.height ?? HEIGHT;
  const edge = createSplitter({
    axis: 'y',
    className: 'dt-edge',
    onStart: () => (from = room.clientHeight),
    onDrag: (d) => apply((now = size(from - d))),
    onEnd: () => store({ height: now }),
    onReset: () => {
      now = HEIGHT;
      store({ height: undefined });
      apply(now);
    },
  });
  host.append(edge, room);
  apply(now);
  let end: (() => void) | null = null;
  let gone = false;
  const sync = (): void => {
    edge.hidden = room.hidden = !below.on;
    if (!below.on || end) return;
    end = () => undefined;
    void import('./view').then((m) => {
      if (!gone) end = m.createDetails(room).destroy;
    });
  };
  sync();
  const off = events.on('changed', sync);
  return () => {
    gone = true;
    off();
    end?.();
    edge.remove();
    room.remove();
  };
}

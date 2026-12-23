import { commands } from '../../core/commands';
import { Disposer, type Unsub } from '../../core/events';
import { t } from '../../core/i18n';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import './display-messages';
import './icons';
import { isHotList, watchlists } from './service';
import type { WatchView } from './view';

/** A finger that has gone this far to the left opens the row. */
const OPEN = 40;
const SLOP = 10;

/** On a touch screen a row pushed to the left shows buttons that flag it or take it out of the list. */
export function swiping(v: WatchView): Unsub {
  const off = new Disposer();
  let press: { id: number; row: HTMLElement; x: number; y: number; going: boolean } | null = null;
  let open: { row: HTMLElement; acts: HTMLElement } | null = null;

  const close = (): void => {
    if (!open) return;
    open.acts.remove();
    open.row.classList.remove('swiped');
    open = null;
  };
  const show = (row: HTMLElement): void => {
    close();
    const symbol = row.dataset.symbol ?? '';
    const act = (command: string, label: string, name: string, cls: string): HTMLElement =>
      h(
        'button',
        {
          type: 'button',
          class: cls,
          data: { command },
          on: {
            click: (ev) => {
              ev.stopPropagation();
              close();
              commands.run(command, { symbol });
            },
          },
        },
        icon(name),
        h('span', null, t(label)),
      );
    const flagged = row.dataset.flag !== undefined;
    const acts = h('span', { class: 'wl-swipe' }, act('watchlist.flag', flagged ? 'watch.unflag' : 'watch.flag', flagged ? 'flag-off' : 'flag', 'wl-swipe-flag'), isHotList(watchlists.active()?.id) ? null : act('watchlist.remove', 'watch.swipe.remove', 'trash', 'wl-swipe-remove'));
    row.classList.add('swiped');
    row.append(acts);
    open = { row, acts };
  };

  off.listen(v.rows.el, 'pointerdown', (ev) => {
    const el = ev.target as Element;
    if (open && !open.acts.contains(el)) close();
    const row = el.closest<HTMLElement>('.wl-row');
    if (ev.pointerType !== 'mouse' && row && !el.closest('.wl-swipe')) press = { id: ev.pointerId, row, x: ev.clientX, y: ev.clientY, going: false };
  });
  off.listen(window, 'pointermove', (ev) => {
    if (!press || ev.pointerId !== press.id) return;
    const [dx, dy] = [ev.clientX - press.x, ev.clientY - press.y];
    if (!press.going) {
      if (Math.hypot(dx, dy) < SLOP) return;
      // Up and down scrolls; a row that was lifted first is being dragged.
      if (-dx < Math.abs(dy) * 1.5 || press.row.classList.contains('lifted')) return void (press = null);
      press.going = true;
    }
    if (dx < -OPEN && open?.row !== press.row) show(press.row);
    else if (dx > -OPEN / 2) close();
  });
  for (const type of ['pointerup', 'pointercancel'] as const) off.listen(window, type, (ev) => press?.id === ev.pointerId && (press = null));
  off.listen(v.rows.el, 'scroll', close);
  off.add(close);
  return () => off.dispose();
}

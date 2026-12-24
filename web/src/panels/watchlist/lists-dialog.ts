import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { store } from '../../core/store';
import type { Watchlist } from '../../net/types';
import { menuTarget } from '../../ui/contextmenu';
import { button, openDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import './display-messages';
import { HOT, HOT_MARKETS, hotId } from './hot';
import './icons';
import './later-messages';
import { favorites, recent } from './lists';
import { count } from './model';
import { isFlagList, isHotList, watchlists, type Colour } from './service';
import { COLOUR } from './colours';

/** All lists: to search, open, mark as favourites, and to rename, copy or delete without opening them. */
export function openListsDialog(): void {
  const input = h('input', { type: 'text', class: 'search-input', placeholder: t('watch.dialog.search'), autocomplete: 'off', spellcheck: false, data: { autofocus: '' }, 'aria-label': t('watch.dialog.search') });
  const list = h('div', { class: 'wl-lists', role: 'listbox', 'aria-label': t('watch.openDialog') });
  let shown: Watchlist[] = [];
  let at = 0;

  const open = (w: Watchlist): void => {
    dlg.close();
    commands.run('watchlist.switch', { id: w.id });
  };
  const mark = (i: number): void => {
    list.querySelector('.selected')?.classList.remove('selected');
    at = Math.max(0, Math.min(i, shown.length - 1));
    const el = list.querySelectorAll('.wl-list')[at];
    el?.classList.add('selected');
    el?.scrollIntoView({ block: 'nearest' });
  };
  const act = (command: string, name: string, tip: string, w: Watchlist): HTMLElement =>
    h(
      'button',
      {
        type: 'button',
        class: 'icon-btn sm',
        tip: t(tip).replace('…', ''),
        data: { command },
        disabled: !commands.enabled(command, { id: w.id }),
        on: {
          click: (ev) => {
            ev.stopPropagation();
            commands.run(command, { id: w.id });
          },
          keydown: (ev) => ev.stopPropagation(),
        },
      },
      icon(name),
    );
  const row = (w: Watchlist): HTMLElement => {
    const star = favorites.has(w.id);
    const hot = isHotList(w.id);
    const own = !isFlagList(w.id) && !hot;
    const current = w.id === watchlists.active()?.id;
    const el = h(
      'div',
      { class: `wl-list${current ? ' current' : ''}${star ? ' starred' : ''}`, role: 'option', 'aria-selected': String(current), data: { list: w.id } },
      act('watchlist.favorite', star ? 'star-full' : 'star', star ? 'watch.favorite.off' : 'watch.favorite', w),
      h('span', { class: 'wl-list-name' }, w.name || t('watch.unnamed')),
      !own && !hot && h('span', { class: 'wl-list-colour', style: { background: COLOUR[w.id.slice(5) as Colour] } }),
      current && icon('check'),
      !hot && h('span', { class: 'wl-list-count muted' }, count(w) === 1 ? t('watch.dialog.one') : t('watch.dialog.count', { n: count(w) })),
      h('span', { class: 'wl-list-acts' }, own && act('watchlist.rename', 'pencil', 'watch.rename', w), act('watchlist.copy', 'copy', 'watch.copy', w), own && act('watchlist.delete', 'trash', 'watch.delete', w)),
    );
    el.addEventListener('click', () => open(w));
    menuTarget(el, () => ({ target: 'watchlist.item', ids: [w.id], title: w.name }));
    return el;
  };
  const draw = (): void => {
    const q = input.value.trim().toLowerCase();
    const fits = (w: Watchlist): boolean => w.name.toLowerCase().includes(q);
    const stars = favorites.list().filter(fits);
    const used = recent.list();
    const place = (w: Watchlist): number => (used.includes(w) ? used.indexOf(w) : used.length);
    const others = watchlists.all().filter((w) => !favorites.has(w.id) && fits(w)).sort((a, b) => place(a) - place(b));
    const flagged = watchlists.flagged().filter((w) => !favorites.has(w.id) && fits(w));
    const hots = HOT_MARKETS.flatMap((m) => HOT[m].flatMap((top) => watchlists.get(hotId(m, top)) ?? [])).filter((w) => !favorites.has(w.id) && fits(w));
    shown = [...stars, ...others, ...flagged, ...hots];
    list.replaceChildren(
      ...(stars.length > 0 ? [h('div', { class: 'menu-header' }, t('watch.favorites'))] : []),
      ...stars.map(row),
      ...(others.length > 0 ? [h('div', { class: 'menu-header' }, t('watch.dialog.all'))] : []),
      ...others.map(row),
      ...(flagged.length > 0 ? [h('div', { class: 'menu-header' }, t('watch.flags'))] : []),
      ...flagged.map(row),
      ...(hots.length > 0 ? [h('div', { class: 'menu-header' }, t('watch.hot'))] : []),
      ...hots.map(row),
      ...(shown.length === 0 ? [h('div', { class: 'empty' }, t('watch.dialog.none'))] : []),
    );
    mark(at);
  };

  input.addEventListener('input', () => {
    at = 0;
    draw();
  });
  const onKey = (ev: KeyboardEvent): void => {
    if (ev.key === 'ArrowDown') mark(at + 1);
    else if (ev.key === 'ArrowUp') mark(at - 1);
    else if (ev.key === 'Enter' && shown[at]) open(shown[at]);
    else return;
    ev.preventDefault();
  };
  input.addEventListener('keydown', onKey);
  const off = [store.subscribe((s) => s.watchlists, draw), store.subscribe((s) => s.prefs, draw)];
  const dlg = openDialog({
    title: t('watch.openDialog').replace('…', ''),
    className: 'wl-dialog',
    body: h('div', { class: 'wl-dialog-body' }, h('div', { class: 'search-head' }, icon('search'), input), list),
    footer: [
      button(t('watch.new').replace('…', ''), () => {
        dlg.close();
        commands.run('watchlist.new');
      }),
      button(t('watch.import').replace('…', ''), () => {
        dlg.close();
        commands.run('watchlist.import');
      }),
    ],
    onClose: () => off.forEach((f) => f()),
  });
  draw();
}

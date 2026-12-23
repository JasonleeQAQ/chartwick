import { commands } from '../../core/commands';
import { shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { formatLocal } from '../../core/time';
import type { AlertLogEntry } from '../../net/types';
import { subjectOf } from '../../panels/alerts/event';
import { firedNote, firedTitle } from '../../panels/alerts/format';
import { alertPrefs } from '../../panels/alerts/prefs';
import { alerts } from '../../panels/alerts/service';
import { panels } from '../../panels/registry';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { openPopover } from '../../ui/popover';
import { notices, type Notice } from './log';
import './messages';

const SHOWS = ['all', 'alerts', 'messages'] as const;
type Shows = (typeof SHOWS)[number];
let shows: Shows = 'all';

/** Alerts that fired and messages that were shown, by time. */
export function openNotices(anchor: HTMLElement): void {
  const seen = alertPrefs.seen();
  /** New ones stay marked while the list is open. */
  const fresh = new Set(notices.list.filter((n) => !n.read).map((n) => n.id));
  const rows = h('div', { class: 'notice-rows', tabIndex: -1 });
  const run = (id: string, arg?: unknown): void => {
    pop?.close();
    commands.run(id, arg);
  };

  const line = (o: { at: number; icon: string; title: string; texts: Array<string | undefined>; bad?: boolean; fresh: boolean; click?: () => void }): HTMLElement =>
    h(
      'button',
      { type: 'button', class: `notice${o.fresh ? ' unread' : ''}${o.bad ? ' bad' : ''}${o.click ? '' : ' still'}`, on: { click: () => o.click?.() } },
      icon(o.icon),
      h('span', { class: 'notice-text' }, h('strong', null, o.title), o.texts.filter(Boolean).map((x) => h('span', null, x))),
      h('time', { class: 'muted' }, formatLocal(o.at)),
    );
  const ofAlert = (e: AlertLogEntry): HTMLElement => {
    const title = firedTitle(e);
    const el = line({
      at: e.firedAt,
      icon: 'alarm',
      title,
      texts: [e.message === title ? undefined : e.message, [`${subjectOf(e)}${e.tf ? ` ${e.tf}` : ''}`, ...firedNote(e)].join(' · ')],
      bad: Boolean(e.problem),
      fresh: e.firedAt > seen,
      click: () => run('alert.open', { symbol: e.symbol, tf: e.tf, time: e.barTime ?? e.firedAt }),
    });
    el.dataset.alert = e.id;
    menuTarget(el, () => ({ target: 'alert.logRow', ids: [e.id], data: { entries: [e], query: {} }, title: `${subjectOf(e)} · ${formatLocal(e.firedAt)}` }));
    return el;
  };
  const ofNotice = (n: Notice): HTMLElement => {
    const el = line({
      at: n.at,
      icon: n.bad ? 'warning' : 'info',
      title: n.times > 1 ? `${n.title} (×${n.times})` : n.title,
      texts: [n.body, n.note],
      bad: n.bad,
      fresh: fresh.has(n.id),
      click: notices.action(n.id) && (() => run('notices.act', { id: n.id })),
    });
    el.dataset.notice = n.id;
    menuTarget(el, () => ({ target: 'notice', ids: [n.id], title: n.title }));
    return el;
  };

  const tabs = h('div', { class: 'notice-tabs', role: 'tablist' });
  const clear = h('button', { type: 'button', class: 'icon-btn sm', tip: t('notices.clear'), data: { act: 'clear' }, on: { click: () => commands.run('notices.clear') } }, icon('eraser'));
  const draw = (): void => {
    tabs.replaceChildren(
      ...SHOWS.map((id) =>
        h('button', { type: 'button', class: `btn sm${id === shows ? ' active' : ''}`, role: 'tab', 'aria-selected': String(id === shows), data: { shows: id }, on: { click: () => ((shows = id), draw()) } }, t(`notices.${id}`)),
      ),
    );
    clear.hidden = shows === 'alerts' || notices.list.length === 0;
    for (const n of notices.list) if (!n.read) fresh.add(n.id);
    const all = [
      ...(shows === 'messages' ? [] : alerts.recent.map((e) => ({ at: e.firedAt, make: () => ofAlert(e) }))),
      // The alerts have whole seconds.
      ...(shows === 'alerts' ? [] : notices.list.map((n) => ({ at: Math.floor(n.at), make: () => ofNotice(n) }))),
    ].sort((a, b) => b.at - a.at);
    const top = rows.scrollTop;
    rows.replaceChildren(...(all.length > 0 ? all.map((x) => x.make()) : [h('div', { class: 'empty' }, t('notices.none'))]));
    rows.scrollTop = top;
    pop?.reposition();
    // The rows stay marked while this is open.
    alerts.markSeen();
    notices.markRead();
  };
  const el = h(
    'div',
    { class: 'notices' },
    h('div', { class: 'notice-head' }, tabs, h('span', { class: 'spacer' }), clear),
    rows,
    h('div', { class: 'notice-foot' }, h('button', { type: 'button', class: 'btn sm', data: { act: 'panel' }, on: { click: () => (pop?.close(), panels.open('alerts')) } }, t('notices.more'))),
  );
  menuTarget(el, () => ({ target: 'notice.list', title: t('notices.title') }));
  const off = [alerts.events.on('log', () => draw()), notices.events.on('changed', () => draw())];
  let pop: ReturnType<typeof openPopover> = null;
  draw();
  pop = openPopover(anchor, el, {
    align: 'end',
    label: t('notices.title'),
    onClose: () => off.forEach((f) => f()),
  });
  if (!pop) return off.forEach((f) => f());
  rows.querySelector<HTMLElement>('.notice')?.focus({ preventScroll: true });
}

import { charts } from '../../chart/host';
import { commands } from '../../core/commands';
import { Disposer } from '../../core/events';
import { formatPrice } from '../../core/format';
import { t } from '../../core/i18n';
import { said } from '../../core/said';
import { debounce } from '../../core/scheduler';
import { formatLocal } from '../../core/time';
import { workspace } from '../../layout/workspace';
import { getAlertsLog } from '../../net/api';
import type { AlertLogEntry, AlertLogQuery } from '../../net/types';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { subjectOf } from './event';
import { deliveryText, mailText, firedNote, firedTitle } from './format';
import type { PanelTab } from './list-tab';
import { alertPrefs } from './prefs';
import './quiet-messages';
import { bindRows, Selection } from './selection';
import './silent-messages';
import { alerts } from './service';

const PAGE = 100;

/** What fired, newest first; the server searches and filters, as the log may be long. */
export function createLogTab(): PanelTab {
  const off = new Disposer();
  let text = '';
  let entries: AlertLogEntry[] = [];
  let total = 0;
  let want = PAGE;
  let seq = 0;
  let failed = '';
  /** Up to when it had been looked at before the tab was opened: later ones stay marked while it is open. */
  const seen = alertPrefs.seen();
  const body = h('div', { class: 'alert-scroll', data: { list: 'log' } });
  const el = h('div', { class: 'alert-tab' }, body);
  const mark = (): void => {
    for (const row of body.querySelectorAll<HTMLElement>('[data-row]')) row.classList.toggle('selected', sel.ids.has(row.dataset.row ?? ''));
  };
  const sel = new Selection(() => entries.map((e) => e.id), mark);

  const query = (): AlertLogQuery => {
    const v = alertPrefs.view();
    const c = charts.active();
    return { q: text || undefined, symbol: v.logSymbol ? c?.symbol : undefined, tf: v.logTf ? c?.tf : undefined, type: v.logType || undefined };
  };

  const row = (e: AlertLogEntry): HTMLElement => {
    const { logHide } = alertPrefs.view();
    const hook = e.webhook;
    const card = h(
      'div',
      { class: `alert-card${e.firedAt > seen ? ' unread' : ''}`, tabIndex: 0, data: { row: e.id, log: e.id } },
      h(
        'div',
        { class: 'alert-top' },
        h('span', { class: 'alert-symbol' }, subjectOf(e)),
        e.tf ? h('span', { class: 'muted' }, e.tf) : null,
        h('span', { class: 'spacer' }),
        e.quiet ? h('span', { class: 'alert-status', tip: t('alert.quiet.logged'), data: { quiet: e.id } }, icon('bell-off')) : null,
        h('span', { class: 'alert-meta' }, formatLocal(e.firedAt)),
      ),
      e.name && !logHide.includes('name') ? h('div', { class: 'alert-name' }, e.name) : null,
      logHide.includes('message') ? null : h('div', { class: e.problem ? 'alert-bad' : 'alert-summary' }, (e.problem?.zh ? said(e.message, `${t('alert.status.error')}：${e.problem.zh}`) : e.message) || firedTitle(e)),
      firedNote(e).length > 0 ? h('div', { class: 'alert-meta', data: { note: e.id } }, firedNote(e).join(' · ')) : null,
      logHide.includes('values') || e.problem || e.type === 'time' || e.type === 'event' || e.type === 'company' || e.type === 'script' || e.type === 'strategy'
        ? null
        : h('div', { class: 'alert-meta' }, t('alert.log.values', { value: formatPrice(e.value ?? e.price), level: formatPrice(e.level) })),
      e.unsent ? h('div', { class: 'alert-meta', data: { unsent: e.id } }, icon('bell-off', 'alert-hook-icon'), t('alert.unsent')) : null,
      hook && !e.unsent && !logHide.includes('webhook') ? h('div', { class: hook.status === 'failed' ? 'alert-bad' : 'alert-meta' }, icon('link', 'alert-hook-icon'), deliveryText(hook)) : null,
      e.email && !e.unsent && !logHide.includes('webhook') ? h('div', { class: e.email.status === 'failed' ? 'alert-bad' : 'alert-meta', data: { mail: e.id } }, icon('send', 'alert-hook-icon'), mailText(e.email)) : null,
    );
    menuTarget(card, () => {
      const ids = new Set(sel.about(e.id));
      return {
        target: 'alert.logRow',
        ids: [...ids],
        data: { entries: entries.filter((x) => ids.has(x.id)), query: query() },
        title: ids.size > 1 ? t('alert.selected', { n: ids.size }) : `${subjectOf(e)} · ${formatLocal(e.firedAt)}`,
      };
    });
    return card;
  };

  const draw = (): void => {
    const top = body.scrollTop;
    sel.prune();
    const filtered = Object.values(query()).some((v) => v !== undefined);
    const empty = failed ? t('alert.log.failed', { error: failed }) : t(filtered ? 'alert.log.none.match' : 'alert.log.none');
    body.replaceChildren(
      ...(entries.length > 0 ? entries.map(row) : [h('div', { class: 'empty' }, empty)]),
      ...(total > entries.length ? [h('button', { type: 'button', class: 'btn alert-more', on: { click: more } }, t('alert.log.more'))] : []),
    );
    body.scrollTop = top;
    mark();
  };
  const visible = (): boolean => el.offsetParent !== null && document.visibilityState === 'visible';
  const look = (): void => {
    if (visible()) alerts.markSeen();
  };
  const load = async (): Promise<void> => {
    const mine = ++seq;
    try {
      const r = await getAlertsLog({ ...query(), limit: want });
      if (mine !== seq) return;
      [entries, total, failed] = [r.entries, r.total, ''];
    } catch (err) {
      if (mine !== seq) return;
      [entries, total, failed] = [[], 0, (err as Error).message];
    }
    draw();
    look();
  };
  const more = (): void => {
    want += PAGE;
    void load();
  };
  const again = debounce(() => void load(), 150);

  bindRows(body, sel, {
    open: (id) => {
      const e = entries.find((x) => x.id === id);
      if (e && !e.symbol && e.url) return void commands.run('news.openStory', { url: e.url });
      if (e) commands.run('alert.open', { symbol: e.symbol, tf: e.tf, time: e.barTime ?? e.firedAt });
    },
    remove: (ids) => commands.run('alert.log.remove', { ids }),
  });
  void load();
  document.addEventListener('visibilitychange', look);
  off.add(
    alerts.events.on('log', ({ entry, fresh }) => {
      if (entry && !fresh) {
        // Only the state of its webhook has changed.
        entries = entries.map((e) => (e.id === entry.id ? entry : e));
        return draw();
      }
      again();
    }),
    alertPrefs.onView(() => void load()),
    workspace.events.on('active', () => {
      const v = alertPrefs.view();
      if (v.logSymbol || v.logTf) again();
    }),
    () => document.removeEventListener('visibilitychange', look),
    () => {
      again.cancel();
      seq++;
    },
  );
  return {
    el,
    search: (q) => {
      text = q;
      want = PAGE;
      again();
    },
    query,
    destroy: () => off.dispose(),
  };
}

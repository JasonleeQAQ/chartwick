import { charts } from '../../chart/host';
import { commands } from '../../core/commands';
import { Disposer } from '../../core/events';
import { formatPct, formatPrice, shortSymbol } from '../../core/format';
import { t } from '../../core/i18n';
import { said } from '../../core/said';
import { formatLocal } from '../../core/time';
import { workspace } from '../../layout/workspace';
import { quotes } from '../../net/market';
import type { AlertItem, AlertStatus } from '../../net/types';
import { menuTarget } from '../../ui/contextmenu';
import { h, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { alertName, alertSummary, expiryText, isPast, momentOf, movingText, nearestLevel, targetName, triggerText } from './format';
import { toggleLook } from './menus';
import { arrange } from './order';
import { alertPrefs } from './prefs';
import './quiet-messages';
import { bindRows, Selection } from './selection';
import { alerts } from './service';

export interface PanelTab {
  el: HTMLElement;
  search(text: string): void;
  /** What the panel's menu and export need to know */
  query(): object;
  destroy(): void;
}

const LOOK: Record<AlertStatus, string> = { active: 'alarm', paused: 'pause', triggered: 'check', expired: 'clock', error: 'warning' };

const small = (command: string, name: string, tip: string, arg?: unknown): HTMLElement =>
  h('button', { type: 'button', class: 'icon-btn sm', tip: t(tip), data: { command }, on: { click: () => commands.run(command, arg) } }, icon(name));

export function createListTab(): PanelTab {
  const off = new Disposer();
  let text = '';
  let shown: AlertItem[] = [];
  const body = h('div', { class: 'alert-scroll', data: { list: 'alerts' } });
  const bar = h('div', { class: 'alert-bulk', hidden: true });
  const el = h('div', { class: 'alert-tab' }, body, bar);
  const sel = new Selection(
    () => shown.map((a) => a.id),
    () => mark(),
  );
  const now = (): number => Date.now() / 1000;

  const mark = (): void => {
    for (const row of body.querySelectorAll<HTMLElement>('[data-row]')) row.classList.toggle('selected', sel.ids.has(row.dataset.row ?? ''));
    const ids = [...sel.ids];
    bar.hidden = ids.length < 2;
    if (bar.hidden) return;
    const arg = { ids };
    bar.replaceChildren(
      h('span', null, t('alert.selected', { n: ids.length })),
      h('span', { class: 'spacer' }),
      small('alert.pause', 'pause', 'alert.pause', arg),
      small('alert.resume', 'play', 'alert.resume', arg),
      small('alert.clone', 'copy', 'alert.clone.many', arg),
      small('alert.delete', 'trash', 'common.delete', arg),
      h('button', { type: 'button', class: 'icon-btn sm', tip: t('common.close'), on: { click: () => sel.clear() } }, icon('x')),
    );
  };

  const distance = (a: AlertItem): string => {
    const last = quotes.get(a.symbol)?.last;
    if (last === undefined) return '';
    // One that is over waits for nothing any more.
    const level = a.enabled || a.status === 'paused' ? nearestLevel(a, last) : null;
    const moving = a.enabled || a.status === 'paused' ? movingText(a) : '';
    if (level === null || last === 0) return [formatPrice(last), moving].filter(Boolean).join(' · ');
    return [moving, away(level, last)].filter(Boolean).join(' · ');
  };
  const away = (level: number, last: number): string => {
    return t('alert.distance', { price: formatPrice(last), pct: formatPct((level - last) / last) });
  };

  const row = (a: AlertItem): HTMLElement => {
    const arg = { ids: [a.id] };
    const { hide } = alertPrefs.view();
    const look = toggleLook(a);
    const bad = Object.keys(a.symbolErrors ?? {});
    const card = h(
      'div',
      { class: `alert-card status-${a.status}`, tabIndex: 0, data: { row: a.id, alert: a.id } },
      h(
        'div',
        { class: 'alert-top' },
        h('span', { class: 'alert-status', tip: t(`alert.status.${a.status}`) }, icon(LOOK[a.status])),
        h('span', { class: 'alert-symbol' }, targetName(a)),
        a.watchlist ? icon('list', 'alert-kind') : null,
        a.notify.loud ? h('span', { class: 'alert-status', tip: t('alert.loud'), data: { loud: a.id } }, icon('bell')) : null,
        a.tf ? h('span', { class: 'muted' }, a.tf) : null,
        h('span', { class: 'spacer' }),
        h('span', { class: 'alert-acts' }, a.enabled || !isPast(a) ? small('alert.toggle', look.icon, look.label, arg) : null, small('alert.edit', 'pencil', 'alert.edit', arg), small('alert.delete', 'trash', 'alert.delete', arg)),
      ),
      a.name && !hide.includes('name') ? h('div', { class: 'alert-name' }, a.name) : null,
      h('div', { class: 'alert-summary' }, alertSummary(a)),
      a.message && !hide.includes('message') ? h('div', { class: 'alert-note' }, a.message) : null,
      hide.includes('meta')
        ? null
        : h(
            'div',
            { class: 'alert-meta' },
            triggerText(a),
            ' · ',
            h('span', { title: a.expiresAt ? formatLocal(a.expiresAt) : '', data: { expiry: a.id } }, expiryText(a, now())),
            a.triggerCount ? ` · ${t('alert.meta.fired', { n: a.triggerCount })}` : '',
          ),
      !hide.includes('price') && a.symbol ? h('div', { class: 'alert-meta', data: { distance: a.id } }, distance(a)) : null,
      a.error ? h('div', { class: 'alert-bad' }, said(a.error.message, a.error.zh)) : null,
      a.hint ? h('div', { class: 'alert-meta', data: { hinted: a.id } }, said(a.hint.message, a.hint.zh)) : null,
      bad.length > 0 ? h('div', { class: 'alert-bad' }, `${t('alert.status.error')}: ${bad.map(shortSymbol).join(', ')}`) : null,
    );
    menuTarget(card, () => {
      const ids = sel.about(a.id);
      return { target: 'alert.item', ids, data: a, title: ids.length > 1 ? t('alert.selected', { n: ids.length }) : alertName(a) };
    });
    return card;
  };

  let unsub = (): void => undefined;
  const draw = (): void => {
    shown = arrange(alerts.list, alertPrefs.view(), text, charts.active()?.symbol);
    sel.prune();
    const active = body.contains(document.activeElement) ? document.activeElement : null;
    const at = active?.closest<HTMLElement>('[data-row]')?.dataset.row;
    const top = body.scrollTop;
    body.replaceChildren(...(shown.length > 0 ? shown.map(row) : [h('div', { class: 'empty' }, t(alerts.list.length > 0 ? 'alert.none.match' : 'alert.none'))]));
    body.scrollTop = top;
    if (at) body.querySelector<HTMLElement>(`[data-row="${CSS.escape(at)}"]`)?.focus({ preventScroll: true });
    mark();
    const old = unsub;
    unsub = quotes.subscribe(new Set(shown.map((a) => a.symbol).filter(Boolean)), prices);
    old();
  };
  /** The list was read again, and only where the conditions stand has changed. */
  const moved = (): void => {
    shown = shown.map((a) => alerts.get(a.id) ?? a);
    prices(shown);
  };
  const follow = (): void => {
    countdown();
    if (++rounds % 2 === 0 && document.visibilityState === 'visible' && shown.some((a) => a.now)) void alerts.refreshNow();
  };
  let rounds = 0;
  const prices = (items: ReadonlyArray<{ symbol: string }>): void => {
    const fresh = new Set(items.map((q) => q.symbol));
    for (const a of shown) {
      if (!fresh.has(a.symbol)) continue;
      const cell = body.querySelector(`[data-distance="${CSS.escape(a.id)}"]`);
      if (cell) setText(cell, distance(a));
    }
  };
  const countdown = (): void => {
    for (const a of shown) {
      const cell = a.expiresAt || momentOf(a) !== null ? body.querySelector(`[data-expiry="${CSS.escape(a.id)}"]`) : null;
      if (cell) setText(cell, expiryText(a, now()));
    }
  };

  const reveal = (id: string): void => {
    alerts.reveal = null;
    if (alerts.get(id) && !shown.some((a) => a.id === id)) {
      // It is there, but filtered out.
      text = '';
      alertPrefs.setView({ onlySymbol: false, status: '', type: '' });
      draw();
    }
    sel.click(id);
    const at = body.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`);
    at?.scrollIntoView({ block: 'nearest' });
    at?.focus({ preventScroll: true });
  };

  bindRows(body, sel, {
    open: (id) => {
      const a = alerts.get(id);
      if (a?.symbol) commands.run('alert.open', { symbol: a.symbol, tf: a.tf });
    },
    edit: (id) => commands.run('alert.edit', { ids: [id] }),
    remove: (ids, force) => commands.run('alert.delete', { ids, force }),
  });
  const timer = window.setInterval(follow, 30_000);
  draw();
  // After the tab is on the page: only then can it scroll.
  queueMicrotask(() => alerts.reveal && reveal(alerts.reveal));
  off.add(
    alerts.events.on('changed', draw),
    alerts.events.on('reveal', reveal),
    alerts.events.on('now', moved),
    alertPrefs.onView(draw),
    workspace.events.on('active', () => {
      if (alertPrefs.view().onlySymbol) draw();
    }),
    () => window.clearInterval(timer),
    () => unsub(),
  );
  return {
    el,
    search: (q) => {
      text = q;
      draw();
    },
    query: () => ({}),
    destroy: () => off.dispose(),
  };
}

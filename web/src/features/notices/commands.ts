import { copyText } from '../../chart/commands';
import { commands, type Command } from '../../core/commands';
import { contextMenus } from '../../core/contextmenu';
import { t } from '../../core/i18n';
import { deliveryText, firedTitle } from '../../panels/alerts/format';
import { alerts } from '../../panels/alerts/service';
import { toastLog } from '../../ui/toast';
import { notices, type Notice } from './log';
import './messages';
import './notices.css';

const of = (raw: unknown): Notice | undefined => notices.list.find((n) => n.id === (raw as { id?: string } | undefined)?.id);
export const textOf = (n: Notice): string => [n.title, n.body, n.note].filter(Boolean).join('\n');

const bell = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-open="notices"]');

const list: Command[] = [
  {
    id: 'notices.open',
    title: 'notices.title',
    category: 'view',
    icon: 'bell',
    run: async () => {
      const { openNotices } = await import('./view');
      const at = bell();
      openNotices(at?.offsetParent ? at : (document.querySelector<HTMLElement>('.topbar') ?? document.body));
    },
  },
  { id: 'notices.clear', title: 'notices.clear', category: 'view', icon: 'eraser', when: () => notices.list.length > 0, run: () => notices.clear() },
  { id: 'notices.act', title: 'notices.act', category: 'view', icon: 'external', hidden: true, when: (raw) => notices.action(of(raw)?.id ?? '') !== undefined, run: (raw) => notices.action(of(raw)?.id ?? '')?.() },
  { id: 'notices.copy', title: 'notices.copy', category: 'view', icon: 'copy', hidden: true, when: (raw) => of(raw) !== undefined, run: (raw) => copyText(textOf(of(raw)!)) },
  { id: 'notices.remove', title: 'notices.remove', category: 'view', icon: 'trash', hidden: true, when: (raw) => of(raw) !== undefined, run: (raw) => notices.remove(of(raw)!.id) },
];

/** What is new is counted at the bell. */
function count(): void {
  const el = bell();
  if (!el) return;
  const n = alerts.unread + notices.unread;
  if (n > 0) el.dataset.count = n > 99 ? '99+' : String(n);
  else delete el.dataset.count;
  el.setAttribute('aria-label', n > 0 ? `${t('notices.title')} (${t('notices.unread', { n })})` : t('notices.title'));
}

export function registerNotices(): () => void {
  toastLog.add = (o) => notices.add(o);
  toastLog.forget = () => notices.clear();
  const failed = new Set<string>();
  const off = [
    commands.register(list),
    contextMenus.register('notice', (x) => {
      const arg = { id: x.ids?.[0] };
      const act = commands.enabled('notices.act', arg) && { command: 'notices.act', arg };
      return [
        { id: 'use', order: 10, items: [act, { command: 'notices.copy', arg }] },
        { id: 'remove', order: 90, items: [{ command: 'notices.remove', arg, danger: true }, { command: 'notices.clear', danger: true }] },
      ];
    }),
    contextMenus.register('notice.list', () => [
      { id: 'open', order: 10, items: [{ command: 'panel.alerts' }, { command: 'alert.settings' }] },
      { id: 'remove', order: 90, items: [commands.enabled('notices.clear') && { command: 'notices.clear', danger: true }] },
    ]),
    notices.events.on('changed', count),
    alerts.events.on('unread', count),
    alerts.events.on('log', ({ entry }) => {
      // Of a webhook that did not get through nothing pops up; it is told here.
      if (entry?.webhook?.status !== 'failed' || failed.has(entry.id)) return;
      failed.add(entry.id);
      notices.add({ title: t('notices.hook', { name: firedTitle(entry) }), body: deliveryText(entry.webhook), kind: 'error' });
    }),
  ];
  count();
  return () => {
    toastLog.add = null;
    off.reverse().forEach((f) => f());
  };
}

import { commands } from '../../core/commands';
import { Emitter } from '../../core/events';
import { t } from '../../core/i18n';
import { formatLocal } from '../../core/time';
import { ApiError } from '../../net/api';
import { menuTarget } from '../../ui/contextmenu';
import { button, confirmDialog, openDialog } from '../../ui/dialog';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { toast } from '../../ui/toast';
import { deviceOf } from './agent';
import { deleteSession, getSessions, type SessionInfo } from './api';
import { deviceName } from './name';
import './sessions.css';

const events = new Emitter<{ changed: void }>();

export async function endSession(s: SessionInfo): Promise<void> {
  const device = deviceName(s.agent);
  const title = t('sessions.end');
  if (!(await confirmDialog({ title, message: t('sessions.end.ask', { device }), confirm: title, danger: true }))) return;
  try {
    await deleteSession(s.id);
    toast({ title: t('sessions.ended', { device }) });
  } catch (err) {
    toast(err instanceof ApiError && err.status === 404 ? { title: t('sessions.gone') } : { title: t('common.failed', { error: (err as Error).message }), kind: 'error' });
  }
  events.emit('changed', undefined);
}

/** The browsers that are signed in, this one first; the others can be signed out one by one. */
export function openSessions(): void {
  const rows = h('div', { class: 'sessions', role: 'list' }, h('p', { class: 'muted' }, t('common.loading')));
  const row = (s: SessionInfo): HTMLElement => {
    const name = deviceName(s.agent);
    const el = h(
      'div',
      { class: 'session-row', role: 'listitem', tabIndex: 0, data: { session: s.id } },
      icon(deviceOf(s.agent).phone ? 'phone' : 'computer'),
      h(
        'div',
        { class: 'session-text' },
        h('strong', null, name, s.current && h('span', { class: 'session-tag this' }, t('sessions.this')), s.online && !s.current && h('span', { class: 'session-tag' }, t('sessions.online'))),
        h('span', null, [t('sessions.used', { time: formatLocal(s.lastUsedAt) }), s.address && t('sessions.from', { address: s.address })].filter(Boolean).join(' ')),
        h('span', { class: 'muted' }, `${t('sessions.since', { time: formatLocal(s.createdAt) })} · ${t('sessions.until', { time: formatLocal(s.expiresAt, false) })}`),
      ),
      !s.current && h('button', { type: 'button', class: 'btn sm', 'aria-label': `${t('sessions.end')}: ${name}`, on: { click: () => commands.run('account.session.end', { session: s }) } }, t('account.logout')),
    );
    menuTarget(el, () => ({ target: 'session', data: s, title: name }));
    return el;
  };
  const list = async (): Promise<void> => {
    try {
      const all = await getSessions();
      rows.replaceChildren(...all.map(row), ...(all.length < 2 ? [h('p', { class: 'muted' }, t('sessions.only'))] : []));
    } catch (err) {
      rows.replaceChildren(h('p', { class: 'form-error' }, t('common.failed', { error: (err as Error).message })));
    }
  };
  const run = (id: string): void => {
    dlg.close();
    commands.run(id);
  };
  void list();
  const off = events.on('changed', () => void list());
  const dlg = openDialog({
    title: t('sessions.title'),
    className: 'dialog-small sessions-dialog',
    body: h('div', { class: 'dialog-body' }, rows, h('p', { class: 'muted' }, t('sessions.help'))),
    footer: [button(t('account.password'), () => run('account.password')), h('span', { class: 'spacer' }), button(t('account.logoutAll'), () => run('account.logoutAll'), 'danger')],
    onClose: off,
  });
}

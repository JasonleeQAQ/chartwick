import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { formatLocal } from '../../core/time';
import type { AlertDelivery } from '../../net/types';
import '../../panels/alerts/editor-messages';
import { alerts } from '../../panels/alerts/service';
import '../../panels/alerts/silent-messages';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { toast } from '../../ui/toast';
import { deviceOf } from '../sessions/agent';
import '../sessions/icons';
import { deviceName } from '../sessions/name';
import '../sessions/sessions.css';
import type { PushDevice, PushResult } from './api';
import './messages';
import './push.css';
import { push, PushBarred } from './service';

const failed = (err: unknown): void => void toast({ title: t('common.failed', { error: (err as Error).message }), kind: 'error' });

function why(error: string | undefined, code: number | undefined): string {
  if (error === 'silent') return t('alert.unsent');
  if (error === 'http_status') return t('push.error', { error: `HTTP ${code}` });
  return t(`alert.hook.${(error ?? 'network') as NonNullable<AlertDelivery['error']>}`);
}

export async function sendTest(d: PushDevice): Promise<void> {
  const device = deviceName(d.agent);
  let r: PushResult;
  try {
    r = await push.test(d);
  } catch (err) {
    return failed(err);
  }
  if (r.ok) toast({ title: t('push.test.ok', { device }), body: t('push.test.ok.body') });
  else if (r.gone) toast({ title: t('push.test.gone', { device }), kind: 'error' });
  else toast({ title: t('push.test.failed', { device }), body: why(r.error, r.status), kind: 'error' });
}

export async function removeDevice(d: PushDevice): Promise<void> {
  try {
    await push.remove(d);
    toast({ title: t('push.removed', { device: deviceName(d.agent) }) });
  } catch (err) {
    failed(err);
  }
}

function row(d: PushDevice): HTMLElement {
  const name = deviceName(d.agent);
  const act = (command: string, title: string): HTMLElement =>
    h('button', { type: 'button', class: 'btn sm', 'aria-label': `${t(title)}: ${name}`, data: { command }, on: { click: () => commands.run(command, { device: d }) } }, t(title));
  const el = h(
    'div',
    { class: 'session-row push-row', role: 'listitem', tabIndex: 0, data: { push: d.id } },
    icon(deviceOf(d.agent).phone ? 'phone' : 'computer'),
    h(
      'div',
      { class: 'session-text' },
      h('strong', null, name, d.current && h('span', { class: 'session-tag this' }, t('sessions.this'))),
      h('span', { class: 'muted' }, `${d.sentAt ? t('push.sent', { time: formatLocal(d.sentAt) }) : t('push.unsent')} · ${t('push.via', { service: d.service })}`),
      d.failedAt !== undefined && h('span', { class: 'alert-bad' }, t('push.failed', { time: formatLocal(d.failedAt), error: why(d.error, d.code) })),
    ),
    h('div', { class: 'push-acts' }, act('push.test', 'push.test'), act('push.remove', 'push.remove')),
  );
  menuTarget(el, () => ({ target: 'push.device', data: d, title: name }));
  return el;
}

/** Alerts without an open page: this device, the others, and which alerts. `el` goes into the alert settings. */
export function pushSection(): { el: HTMLElement; stop(): void } {
  let trouble = '';
  let busy = false;
  let listed: readonly PushDevice[] | null = null;
  const note = h('div', { class: 'push-note', role: 'status' });
  const turn = h('button', { type: 'button', class: 'btn', on: { click: () => void toggle() } });
  const list = h('div', { class: 'sessions push-list', role: 'list' });
  const count = h('span', { class: 'grow' });
  const every = h('button', { type: 'button', class: 'btn sm', data: { push: 'all' }, on: { click: () => void mark() } });
  const marks = h('div', { class: 'push-marks' }, count, every);

  const show = (): void => {
    const bar = push.bar;
    turn.textContent = t(push.here ? 'push.off' : 'push.on');
    turn.classList.toggle('primary', !push.here);
    turn.hidden = !push.key || bar !== null;
    turn.disabled = busy;
    note.textContent = trouble || (push.silent ? t('alert.silent') : bar ? t(`push.no.${bar}`) : push.here ? t('push.here') : '');
    note.classList.toggle('alert-bad', trouble !== '');
    note.hidden = note.textContent === '';
    // Only when they changed: the focus is on one of them, or a finger.
    const now = push.key ? push.devices : null;
    if (listed !== now) {
      const focused = list.contains(document.activeElement) ? document.activeElement?.getAttribute('aria-label') : null;
      list.replaceChildren(...(now?.length === 0 ? [h('p', { class: 'muted' }, t('push.none'))] : (now ?? []).map(row)));
      if (focused) list.querySelector<HTMLElement>(`[aria-label="${CSS.escape(focused)}"]`)?.focus();
      listed = now;
    }
    const n = alerts.list.filter((a) => a.notify.push).length;
    const all = alerts.list.length;
    marks.hidden = all === 0 || (n === 0 && push.devices.length === 0);
    count.textContent = t('push.count', { n, all });
    every.textContent = t(n < all ? 'push.all' : 'push.nobody');
    every.disabled = busy;
  };
  const during = async (work: () => Promise<void>): Promise<void> => {
    [busy, trouble] = [true, ''];
    show();
    try {
      await work();
    } catch (err) {
      trouble = err instanceof PushBarred ? t(`push.no.${err.bar}`) : err instanceof DOMException ? t('push.refused', { error: err.message }) : t('common.failed', { error: (err as Error).message });
    }
    busy = false;
    show();
  };
  const toggle = (): Promise<void> => during(() => (push.here ? push.turnOff() : push.turnOn()));
  const mark = (): Promise<void> =>
    during(() => {
      const without = alerts.list.filter((a) => !a.notify.push);
      return without.length > 0 ? alerts.bulk('push', without) : alerts.bulk('no_push', alerts.list);
    });

  const off = [push.events.on('changed', show), alerts.events.on('changed', show)];
  show();
  push.refresh().catch((err: Error) => {
    trouble = t('push.no.server', { error: err.message });
    show();
  });
  return {
    el: h('section', { class: 'push', 'aria-label': t('push.title') }, h('div', { class: 'form-group' }, t('push.title')), h('p', { class: 'muted' }, t('push.help')), h('div', { class: 'push-turn' }, turn, note), list, marks),
    stop: () => off.forEach((f) => f()),
  };
}

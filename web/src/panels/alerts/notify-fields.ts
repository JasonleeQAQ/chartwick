import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { push } from '../../features/push/service';
import { testAlertEmail, testWebhook } from '../../net/api';
import type { AlertDelivery, AlertNotify } from '../../net/types';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { check, field, plain, select, textField } from './controls';
import { deliveryText, mailText } from './format';
import './quiet-messages';
import { alerts } from './service';
import './silent-messages';
import { playSound, SOUNDS } from './sound';

const SECONDS = [0, 5, 10, 30, 60];

/** Popup, push, sound and webhook of an alert, with a way to try the last two. */
export function notifyFields(o: { value(): AlertNotify; change(v: AlertNotify, quiet?: boolean): void; message(): string }): { el(): HTMLElement } {
  let result: AlertDelivery | { error: string } | 'busy' | null = null;
  /** Kept while the box is unticked, so that ticking it again brings the address back. */
  let address = '';
  let mailed = '';

  const sound = (): HTMLElement => {
    const n = o.value();
    const s = n.sound;
    const id = s && s.id in SOUNDS ? s.id : 'bell';
    const box = check('sound', t('alert.n.sound'), Boolean(s), (on) => {
      o.change({ ...n, sound: on ? { id: 'bell', seconds: 0 } : undefined });
      if (on) playSound('bell', 0, true);
    });
    if (!s) return h('div', { class: 'alert-line' }, box);
    return h(
      'div',
      { class: 'alert-line' },
      box,
      select('sound.id', t('alert.n.sound'), plain(Object.keys(SOUNDS).map((v) => ({ value: v, label: t(`alert.sound.${v}`) }))), id, (v) => {
        o.change({ ...n, sound: { ...s, id: v } });
        playSound(v, 0, true);
      }),
      select('sound.seconds', t('alert.n.seconds'), plain([...new Set([...SECONDS, s.seconds ?? 0])].sort((a, b) => a - b).map((v) => ({ value: String(v), label: v === 0 ? t('alert.n.once') : t('alert.span.s', { n: v }) }))), String(s.seconds ?? 0), (v) =>
        o.change({ ...n, sound: { ...s, seconds: Number(v) } }),
      ),
      h('button', { type: 'button', class: 'icon-btn', tip: t('alert.n.play'), data: { f: 'sound.play' }, on: { click: () => playSound(id, 0, true) } }, icon('play')),
    );
  };

  const devices = (): HTMLElement => {
    const n = o.value();
    const box = check('push', t('alert.n.push'), n.push === true, (on) => o.change({ ...o.value(), push: on }));
    if (!n.push || !push.key || push.devices.length > 0) return h('div', { class: 'alert-line' }, box);
    const setUp = h('button', { type: 'button', class: 'btn sm', data: { f: 'push.setup' }, on: { click: () => commands.run('alert.settings') } }, t('alert.n.pushSetUp'));
    return h('div', { class: 'alert-line' }, box, h('span', { class: 'muted' }, t('push.none')), setUp);
  };

  /** Only where the server can send any. */
  const email = (): HTMLElement | null => {
    if (!alerts.email) return null;
    const n = o.value();
    const box = check('email', t('alert.n.email'), n.email === true, (on) => o.change({ ...o.value(), email: on || undefined }));
    if (!n.email) return h('div', { class: 'alert-line' }, box);
    const note = h('span', { class: 'muted', role: 'status', data: { f: 'email.note' } }, mailed || t('alert.n.emailHint'));
    const run = async (): Promise<void> => {
      test.disabled = true;
      note.textContent = t('alert.mail.pending');
      mailed = await testAlertEmail().then(mailText, (err: Error) => err.message);
      note.textContent = mailed;
      test.disabled = false;
    };
    const test = h('button', { type: 'button', class: 'btn sm', data: { f: 'email.test' }, on: { click: () => void run() } }, t('alert.n.test'));
    return h('div', { class: 'alert-line' }, box, note, test);
  };

  const webhook = (): HTMLElement => {
    const n = o.value();
    address = n.webhook?.url ?? address;
    const box = check('webhook', t('alert.n.webhook'), Boolean(n.webhook), (on) => o.change({ ...n, webhook: on ? { url: address } : undefined }));
    if (!n.webhook) return h('div', { class: 'alert-line' }, box);
    const note = h('div', { class: 'alert-hook-note muted', role: 'status', data: { f: 'webhook.note' } });
    const show = (): void => {
      note.className = `alert-hook-note ${result && typeof result === 'object' && ('error' in result || ('status' in result && result.status === 'failed')) ? 'alert-bad' : 'muted'}`;
      note.textContent = result === null ? t('alert.n.webhookHint') : result === 'busy' ? t('alert.hook.pending') : 'status' in result ? deliveryText(result) : result.error;
      test.disabled = result === 'busy';
    };
    const run = async (): Promise<void> => {
      result = 'busy';
      show();
      try {
        result = await testWebhook(address.trim(), o.message());
      } catch (err) {
        result = { error: (err as Error).message };
      }
      show();
    };
    const url = textField('webhook.url', t('alert.n.webhook'), n.webhook.url, (v) => {
      address = v;
      result = null;
      show();
      o.change({ ...o.value(), webhook: { url: v } }, true);
    }, { placeholder: 'https://', type: 'url' });
    const test = h('button', { type: 'button', class: 'btn', data: { f: 'webhook.test' }, on: { click: () => void run() } }, t('alert.n.test'));
    show();
    return h('div', { class: 'alert-hook' }, box, h('div', { class: 'alert-line' }, url, test), note);
  };

  /** Only where it says something: there are quiet times, or it was set while there were. */
  const loud = (): HTMLElement | null => {
    const n = o.value();
    if (!alerts.quiet?.on && !n.loud) return null;
    return h('div', { class: 'alert-line' }, check('loud', t('alert.n.loud'), n.loud === true, (on) => o.change({ ...o.value(), loud: on || undefined })));
  };

  return {
    el: () => field(t('alert.f.notify'), alerts.silent ? h('div', { class: 'muted', role: 'note', data: { f: 'silent' } }, t('alert.silent')) : null, h('div', { class: 'alert-line' }, check('popup', t('alert.n.popup'), o.value().popup, (popup) => o.change({ ...o.value(), popup }))), devices(), email(), sound(), webhook(), loud()),
  };
}

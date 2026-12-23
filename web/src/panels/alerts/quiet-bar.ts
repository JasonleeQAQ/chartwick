import { contextMenus } from '../../core/contextmenu';
import { t } from '../../core/i18n';
import { menuTarget } from '../../ui/contextmenu';
import { h, setText } from '../../ui/dom';
import { icon } from '../../ui/icons';
import { quietState } from './quiet';
import './quiet-messages';
import { alerts } from './service';

/** The bell in the head of the panel, and a line below it that says until when alerts are quiet. */
export function quietBar(): { bell: HTMLElement; line: HTMLElement; destroy(): void } {
  const bell = h('button', { type: 'button', class: 'icon-btn alert-bell', data: { command: 'alert.quiet' } });
  const text = h('span', { class: 'alert-quiet-text' });
  const until = h('button', { type: 'button', class: 'btn sm', data: { f: 'quiet.until' } }, t('alert.quiet.until'));
  const line = h('div', { class: 'alert-quiet', hidden: true, role: 'status' }, icon('bell-off'), text, h('span', { class: 'spacer' }), until);

  const context = () => ({ target: 'alert.quiet' as const, title: t('alert.quiet') });
  const open = (el: HTMLElement) => (): void => {
    const r = el.getBoundingClientRect();
    contextMenus.open({ ...context(), x: r.left, y: r.bottom, origin: 'mouse' });
  };
  bell.addEventListener('click', open(bell));
  until.addEventListener('click', open(until));

  let was = '';
  const draw = (): void => {
    const now = alerts.now();
    const s = quietState(alerts.quiet, now);
    const words = s ? t(s.label, s.vars) : '';
    const look = `${s?.quiet}|${s?.excepted}|${words}`;
    if (look === was) return;
    was = look;
    bell.replaceChildren(icon(s?.quiet ? 'bell-off' : 'bell'));
    bell.classList.toggle('quiet', s?.quiet ?? false);
    bell.dataset.tip = s ? words : t('alert.quiet');
    bell.setAttribute('aria-label', s ? words : t('alert.quiet'));
    line.hidden = !s || (!s.quiet && !s.excepted);
    line.classList.toggle('loud', s?.excepted ?? false);
    line.querySelector('.icon')?.replaceWith(icon(s?.excepted ? 'bell' : 'bell-off'));
    setText(text, words);
  };
  draw();
  // "22:30" becomes "Thu 22:30" at midnight, and an exception ends.
  const timer = window.setInterval(draw, 30_000);
  const off = [alerts.events.on('quiet', draw), menuTarget(bell, context), menuTarget(line, context), () => window.clearInterval(timer)];
  return { bell, line, destroy: () => off.forEach((f) => f()) };
}

import { t } from '../core/i18n';
import { emptyLink } from '../core/start';
import { h } from '../ui/dom';
import './card-messages';

const button = (label: string, run: () => void, cls = ''): HTMLButtonElement => h('button', { type: 'button', class: `btn ${cls}`, on: { click: run } }, label);

export const card = (title: string, ...body: Array<Node | string>): HTMLElement =>
  h('div', { class: 'auth-wrap' }, h('div', { class: 'auth-card' }, h('h1', { class: 'auth-title' }, title), body));

/** These two are here from the start: they must show when nothing more can be loaded. */
export function showOffline(root: HTMLElement, error: string, retry: () => void, more: Node[] = []): void {
  root.replaceChildren(card('Chartwick', h('p', { class: 'form-error' }, t('auth.offline', { error })), button(t('common.retry'), retry, 'primary'), ...more));
}

/** The connection works, but the page cannot be built: everything stored is left alone. */
export function showBroken(root: HTMLElement, error: string): void {
  root.replaceChildren(
    card(
      t('auth.broken'),
      h('p', { class: 'muted' }, t('auth.broken.text')),
      h('p', { class: 'form-error' }, error),
      button(t('common.retry'), () => location.reload(), 'primary'),
      button(t('auth.broken.empty'), () => location.assign(emptyLink())),
    ),
  );
}

import { t } from '../core/i18n';
import type { Unsub } from '../core/events';
import { panels } from '../panels/registry';
import { h } from '../ui/dom';
import { icon } from '../ui/icons';
import { dressed } from './dock';

/** Where the panel would cover the chart, a button in its head puts it beside. One without a head gets one there, to be pulled down by, too. */
function dress(host: HTMLElement): void {
  let head = host.querySelector('.panel-head');
  if (head?.querySelector('.beside-btn')) return;
  if (!head) {
    const own = panels.get(host.dataset.panel ?? '');
    head = h('div', { class: 'panel-head bare' }, own ? h('span', { class: 'panel-title' }, t(own.title)) : null, h('span', { class: 'spacer' }));
    host.prepend(head);
  }
  head.append(h('button', { type: 'button', class: 'icon-btn beside-btn', tip: t('panel.beside'), data: { command: 'panel.beside' }, on: { click: () => panels.setBeside(!panels.beside) } }, icon('panes')));
}

export function registerBeside(): Unsub {
  dressed.up = dress;
  // One that is still being made is not empty for long: it comes through `dressed`.
  for (const host of document.querySelectorAll<HTMLElement>('.dock-right > .panel')) if (host.firstChild) dress(host);
  return () => void (dressed.up = null);
}

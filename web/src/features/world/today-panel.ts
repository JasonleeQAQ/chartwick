import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import type { PanelInstance } from '../../panels/registry';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import '../markets/hot-panel.css';
import './messages';
import { createToday, type Card } from './today';
import './world.css';

/** What is announced about the economy in these days, beside the chart; the whole calendar is a click away. */
export function createTodayPanel(host: HTMLElement): PanelInstance {
  const place = h('div', { class: 'today-panel' });
  let card: Card | null = null;
  const show = (on: boolean): void => {
    if (on === (card !== null)) return;
    card?.destroy();
    card = on ? createToday() : null;
    place.replaceChildren(...(card ? [card.el] : []));
  };
  host.append(
    h(
      'div',
      { class: 'panel-head' },
      h('span', { class: 'panel-title' }, t('panel.calendar')),
      h('span', { class: 'spacer' }),
      h('button', { type: 'button', class: 'icon-btn', tip: t('cal.open'), data: { command: 'calendar.open' }, on: { click: () => commands.run('calendar.open', { part: 'economic' }) } }, icon('maximize')),
    ),
    place,
  );
  show(true);
  return { shown: show, destroy: () => show(false) };
}

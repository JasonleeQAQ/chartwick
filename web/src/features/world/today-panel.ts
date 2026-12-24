import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { prefs } from '../../core/store';
import { ownMenu } from '../../panels/own-menu';
import type { PanelInstance } from '../../panels/registry';
import { h } from '../../ui/dom';
import { icon } from '../../ui/icons';
import '../calendar/page-messages';
import '../markets/hot-panel.css';
import './messages';
import { createReports } from './reports';
import { createToday, type Card } from './today';
import './world.css';

const PARTS = ['economic', 'earnings'] as const;
type Part = (typeof PARTS)[number];
const KEY = 'panel.calendar';
const partNow = (): Part => PARTS.find((p) => p === prefs.get<unknown>(KEY, '')) ?? 'economic';

/** What the next days bring, beside the chart: figures of the economy, or reports of the companies in the lists. The whole calendar is a click away. */
export function createTodayPanel(host: HTMLElement): PanelInstance {
  const place = h('div', { class: 'today-panel' });
  const choice = h('div', { class: 'hot-markets', role: 'group', 'aria-label': t('panel.calendar') });
  let card: Card | null = null;
  let part = partNow();
  let on = false;
  const draw = (): void => {
    choice.replaceChildren(...PARTS.map((p) => h('button', { type: 'button', class: `hot-market${p === part ? ' on' : ''}`, 'aria-pressed': String(p === part), data: { part: p }, on: { click: () => prefs.set(KEY, p) } }, t(`cal.part.${p}`))));
    card?.destroy();
    card = on ? (part === 'economic' ? createToday() : createReports()) : null;
    place.replaceChildren(...(card ? [card.el] : []));
  };
  const show = (now: boolean): void => {
    if (now === on) return;
    on = now;
    draw();
  };
  host.append(
    h(
      'div',
      { class: 'panel-head' },
      h('span', { class: 'panel-title' }, t('panel.calendar')),
      h('span', { class: 'spacer' }),
      choice,
      h('button', { type: 'button', class: 'icon-btn', tip: t('cal.open'), data: { command: 'calendar.open' }, on: { click: () => commands.run('calendar.open', { part }) } }, icon('maximize')),
    ),
    place,
  );
  const off = prefs.on(KEY, () => {
    if (partNow() === part) return;
    part = partNow();
    place.scrollTop = 0;
    draw();
  });
  show(true);
  const offMenu = ownMenu('calendar', 'calendar.list');
  return {
    shown: show,
    destroy: () => {
      off();
      offMenu();
      show(false);
    },
  };
}

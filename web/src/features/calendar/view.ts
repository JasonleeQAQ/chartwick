import { t } from '../../core/i18n';
import { menuTarget } from '../../ui/contextmenu';
import { h, isPhone, setText } from '../../ui/dom';
import type { View } from '../markets/page';
import type { Status } from '../markets/status';
import './calendar.css';
import { Kept, returnTo } from '../markets/place';
import { createCompanies } from './companies';
import { createDividends } from './dividends';
import { createEconomic } from './economic';
import { registerCalendarMenus } from './menus';
import './page-messages';
import type { Frame, Sheet } from './parts';
import { createForecasts } from './forecasts';
import { createListings } from './listings';
import { goal, lastPart, PARTS, type Part } from './state';

const MAKE: Record<Part, (f: Frame) => Sheet> = {
  economic: createEconomic,
  earnings: (f) => createCompanies(f, 'reports'),
  dividends: createDividends,
  splits: (f) => createCompanies(f, 'splits'),
  listings: createListings,
  forecasts: createForecasts,
};

/** What each calendar was left at */
const left = new Kept<{ own: unknown; top: number }>();

/** What is announced by date: the economy, and the companies' reports, dividends and splits. */
export function createCalendar(status: Status): View {
  let sheet: Sheet | null = null;
  let part: Part | null = null;
  let giveUp = (): boolean => false;
  const notice = h('div', { class: 'mk-notice', role: 'alert', hidden: true });
  const tools = h('div', { class: 'cal-tools' });
  const scroll = h('div', { class: 'cal-scroll', tabIndex: -1 });
  const say = (text: string): void => {
    notice.hidden = text === '';
    setText(notice, text);
  };
  const leave = (): void => {
    const before = part && left.get(part)?.top;
    if (part && sheet) left.set(part, { own: sheet.keep?.(), top: giveUp() ? (before ?? 0) : scroll.scrollTop });
    sheet?.destroy();
    sheet = null;
  };
  /** `anew`: for a certain time, not where one was */
  const show = (to: Part, anew = false): void => {
    if (to === part) return;
    leave();
    const was = anew ? undefined : left.get(to);
    part = to;
    lastPart.set(to);
    say('');
    status.plain('');
    scroll.scrollTop = 0;
    sheet = MAKE[to]({ status, say, kept: was?.own });
    // On a phone the week has a line of its own, and the filters another.
    const [first, ...rest] = sheet.tools;
    const week = first?.classList.contains('cal-nav');
    tools.replaceChildren(...(week ? [first] : []), h('div', { class: 'cal-filters' }, week ? rest : sheet.tools));
    scroll.replaceChildren(sheet.el);
    giveUp = returnTo(el, '.cal-scroll', was?.top ?? 0);
    for (const [id, b] of chips) {
      b.classList.toggle('on', id === to);
      b.setAttribute('aria-selected', String(id === to));
    }
  };
  const chips = PARTS.map((id) => [id, h('button', { type: 'button', class: 'cal-part', role: 'tab', data: { part: id }, on: { click: () => show(id) } }, t(`cal.part.${id}`))] as const);
  const el = h('div', { class: 'mk-view cal' }, h('div', { class: 'mk-bar cal-bar' }, h('div', { class: 'cal-parts', role: 'tablist' }, chips.map(([, b]) => b)), tools), notice, scroll);
  menuTarget(el, () => ({ target: 'calendar.list', title: part ? t(`cal.part.${part}`) : undefined }));

  const follow = (): void => {
    const g = goal.take();
    if (!g) return;
    show(g.part ?? part ?? lastPart.get(), g.at !== undefined);
    if (g.at === undefined) return;
    giveUp();
    sheet?.show?.(g.at);
  };
  const off = [registerCalendarMenus(() => sheet), goal.events.on('set', follow)];
  follow();
  if (!part) show(lastPart.get());
  if (!isPhone()) requestAnimationFrame(() => scroll.isConnected && document.activeElement === document.body && scroll.focus({ preventScroll: true }));
  return {
    el,
    refresh: () => sheet?.refresh(),
    destroy: () => {
      off.forEach((x) => x());
      leave();
    },
  };
}

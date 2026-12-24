import { isPhone } from '../../ui/dom';
import type { View } from '../markets/page';
import type { Status } from '../markets/status';
import { askedOf } from './commands';
import { createNewsList } from './list';

/** The news among the pages about the market */
export function createNewsPage(status: Status): View {
  const list = createNewsList('page', (text) => status.plain(text));
  list.el.classList.add('mk-view');
  if (!isPhone()) requestAnimationFrame(() => list.el.isConnected && document.activeElement === document.body && list.el.querySelector<HTMLElement>('.nw-scroll')?.focus({ preventScroll: true }));
  return { ...list, place: () => JSON.stringify(askedOf('page')) };
}

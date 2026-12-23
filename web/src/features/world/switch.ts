import { commands } from '../../core/commands';
import { t } from '../../core/i18n';
import { h } from '../../ui/dom';
import '../economy/messages';

/** "World" has two pages: the prices of the markets, and the economies behind them. The bar of the tabs has no room for a twelfth name. */
export const pageSwitch = (now: 'world' | 'economy'): HTMLElement =>
  h(
    'div',
    { class: 'mk-markets wd-switch', role: 'group', 'aria-label': t('mkt.tab.world') },
    (['world', 'economy'] as const).map((tab) =>
      h('button', { type: 'button', class: `mk-market${tab === now ? ' active' : ''}`, 'aria-pressed': String(tab === now), data: { page: tab }, on: { click: () => commands.run('markets.view', { tab }) } }, t(tab === 'world' ? 'mkt.prices.world' : 'mkt.tab.economy')),
    ),
  );

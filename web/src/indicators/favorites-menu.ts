import { charts } from '../chart/host';
import { t } from '../core/i18n';
import { commandItem, compactItems, openMenu } from '../ui/menu';
import { catalog } from './catalog';
import { favorites } from './chosen';
import { titleOf } from './catalog-groups';
import './later-messages';
import './messages';

/** The indicators with a star, one click from the chart. */
export async function openFavoriteIndicators(anchor: HTMLElement): Promise<void> {
  const chart = charts.active() ?? undefined;
  const list = (await catalog.offers()).filter((i) => favorites.has(i.id));
  openMenu(
    anchor,
    compactItems([
      ...list.map((i) =>
        commandItem('indicator.add', {
          arg: { chart, id: i.id, name: i.name },
          label: titleOf(i),
          keys: undefined,
          actions: [{ icon: 'star-on', title: t('ind.favorite.drop'), run: () => favorites.toggle(i.id) }],
        }),
      ),
      'separator',
      commandItem('indicator.add', { arg: { chart } }),
    ]),
    { title: t('ind.cat.favorites') },
  );
}

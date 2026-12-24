import { chartTypes } from '../chart/types/menu';
import { charts } from '../chart/host';
import { sessionLabel } from '../chart/futures';
import { RANGES } from '../chart/nav/range-list';
import { zoneChoices } from '../chart/zones';
import { commands } from '../core/commands';
import { t } from '../core/i18n';
import { prefs } from '../core/store';
import { currentTheme } from '../core/theme';
import { INTERVAL_GROUPS } from '../core/time-input';
import { indicatorTemplates } from '../indicators/templates';
import { isLow, isPhone } from '../ui/dom';
import { commandItem, compactItems, openMenu, type MenuEntry, type MenuItem } from '../ui/menu';
import './later-messages';
import './messages';
import { pinned, pinnedTypes } from './pins';
import { sortIntervals, togglePin, togglePinType } from './pin-edits';

export const openLayouts = (anchor: HTMLElement): void => void import('../layout/picker').then((m) => m.openLayouts(anchor));
export const openFavorites = (anchor: HTMLElement): void => void import('../indicators/favorites-menu').then((m) => m.openFavoriteIndicators(anchor));
export const openArrangements = (anchor: HTMLElement): void => void import('../layout/picker').then((m) => m.openArrangements(anchor));

const ORDER = INTERVAL_GROUPS.flatMap((g) => g.items);

const intervalGroups = (): typeof INTERVAL_GROUPS => INTERVAL_GROUPS.filter((g) => g.title !== 'time.seconds' || charts.active()?.info?.hasSeconds !== false);

/** On a phone all of them are seen at once, those with a star first; holding one gives or takes the star. */
function intervalSheet(anchor: HTMLElement, own: string[], now: string | undefined): void {
  const chart = charts.active() ?? undefined;
  const tiles = (list: readonly string[]): MenuItem => ({
    tiles: compactItems(
      list.map((tf) =>
        commandItem('chart.interval', { arg: { tf }, label: tf, icon: undefined, checked: tf === now, about: () => ({ target: 'bar.part', chart, data: { bar: 'top', part: 'intervals', tf }, title: tf }) }),
      ),
    ) as MenuEntry[],
  });
  openMenu(
    anchor,
    compactItems([
      tiles(own),
      ...intervalGroups().flatMap((g): MenuItem[] => [{ header: g.title }, tiles(g.items)]),
      { header: 'nav.range' },
      { tiles: compactItems(RANGES.map((r) => commandItem(`chart.range.${r.id}`, { label: r.id, hint: t(`nav.${r.id}`), icon: undefined }))) as MenuEntry[] },
      'separator',
      commandItem('chart.interval', { label: 'app.interval.other', icon: 'plus' }),
    ]),
    { sheet: true, title: t('app.interval').replace('…', '') },
  );
}

export function openIntervals(anchor: HTMLElement): void {
  const now = charts.active()?.tf;
  const phone = isPhone();
  // One that was typed is listed while it is shown, so that it can get a star. A phone has no buttons for those
  // with a star, so they come first there.
  const own = sortIntervals([...new Set([...pinned(), ...(now ? [now] : [])])].filter((tf) => phone || !ORDER.includes(tf)));
  if (phone) return intervalSheet(anchor, own, now);
  const row = (tf: string): MenuItem | null =>
    commandItem('chart.interval', {
      arg: { tf },
      label: tf,
      icon: undefined,
      checked: tf === now,
      keys: undefined,
      actions: [{ icon: pinned().includes(tf) ? 'star-on' : 'star', title: t('app.interval.pin'), run: () => togglePin(tf) }],
    });
  openMenu(
    anchor,
    compactItems([
      commandItem('chart.interval', { label: 'app.interval.other', icon: 'plus' }),
      ...own.map(row),
      // Only coins have trades that are free to all, and so bars of seconds.
      ...intervalGroups().flatMap((g): Array<MenuItem | null> => [{ header: g.title }, ...g.items.map(row)]),
      // The status bar with these buttons is not there on a phone held sideways.
      ...(isLow() ? [{ header: 'nav.range' }, ...RANGES.map((r) => commandItem(`chart.range.${r.id}`, { icon: undefined }))] : []),
    ]),
    { sheet: true, title: t('app.interval').replace('…', '') },
  );
}

export function openChartTypes(anchor: HTMLElement): void {
  const items: Array<MenuItem | null> = [];
  let group = -1;
  // A phone has no buttons for those with a star: they come first, as with the intervals.
  const types = chartTypes();
  const first = isPhone() ? types.filter((d) => pinnedTypes().includes(d.id)) : [];
  for (const d of [...first.map((d) => ({ ...d, group: -2 })), ...types.filter((d) => !first.includes(d))]) {
    if (d.group !== group) items.push('separator');
    group = d.group;
    items.push(commandItem(`chart.type.${d.id}`, { actions: [{ icon: pinnedTypes().includes(d.id) ? 'star-on' : 'star', title: t('app.type.pin'), run: () => togglePinType(d.id) }] }));
  }
  openMenu(anchor, compactItems([...items, 'separator', commands.enabled('chart.typeOptions') && commandItem('chart.typeOptions')]), { sheet: true, title: t('menu.chartType') });
}

/** Saved sets of indicators: put one on the chart, save the present ones. */
export function openIndicatorTemplates(anchor: HTMLElement): void {
  const chart = charts.active() ?? undefined;
  const saved = indicatorTemplates.list().map((d) =>
    commandItem('indicator.template.apply', {
      arg: { chart, id: d.id },
      label: d.data.name,
      actions: [{ icon: 'trash', title: t('ind.tpl.delete'), danger: true, run: () => commands.run('indicator.template.delete', { id: d.id }) }],
      about: () => ({ target: 'indicator.template', chart, ids: [d.id], title: d.data.name }),
    }),
  );
  openMenu(anchor, compactItems([commandItem('indicator.template.save', { arg: { chart } }), 'separator', ...saved]), { sheet: true, title: t('ind.tpl') });
}

const accountItems = (): Array<MenuItem | null> => [
  // Only while the browser offers it
  commands.enabled('app.install') ? commandItem('app.install') : null,
  commandItem('backup.open'),
  commandItem('account.sessions'),
  commandItem('account.password'),
  commandItem('account.twostep'),
  commandItem('account.logout'),
  commandItem('account.logoutAll', { danger: true }),
];

const viewItems = (): Array<MenuItem | null> => [
  commandItem('app.palette'),
  commandItem('app.keys'),
  'separator',
  commandItem('app.theme', { icon: currentTheme() === 'light' ? 'moon' : 'sun' }),
  commandItem('app.theme.system'),
  { label: 'app.lang', icon: 'languages', submenu: compactItems([commandItem('app.lang.en', { icon: undefined }), commandItem('app.lang.zh', { icon: undefined })]) },
];

export function openAccount(anchor: HTMLElement): void {
  openMenu(anchor, compactItems([...viewItems(), 'separator', ...accountItems()]), { align: 'end' });
}

/** Everything the top bar has no room for on a phone: the pages and what is done every day in one look, the rest below. */
export function openAppMenu(anchor: HTMLElement): void {
  const chart = { chart: charts.active() ?? undefined };
  const tiles = (...list: Array<MenuEntry | null>): MenuItem => ({ tiles: list.filter((x) => x !== null) });
  openMenu(
    anchor,
    compactItems([
      tiles(
        commandItem('markets.open'),
        commandItem('markets.heatmap', { label: 'app.menu.heat' }),
        commandItem('panel.screen'),
        commandItem('markets.portfolio'),
        commandItem('panel.news'),
        commandItem('panel.calendar'),
        commandItem('panel.hot'),
        commandItem('panel.data'),
        commandItem('alert.create', { arg: chart }),
        commandItem('paper.order'),
        commandItem('replay.toggle', { label: 'app.replay' }),
        commandItem('chart.goTo', { arg: chart }),
      ),
      'separator',
      commandItem('chart.settings', { arg: chart }),
      { label: 'ind.tpl', icon: 'template', run: () => openIndicatorTemplates(anchor) },
      { label: 'layout.menu', icon: 'folder', run: () => openLayouts(anchor) },
      { label: 'layout.arrangement', icon: 'layout', run: () => openArrangements(anchor) },
      commandItem('chart.screenshot.save', { arg: chart }),
      { label: 'app.menu.panels', icon: 'panes', submenu: compactItems(['panel.scan', 'panel.depth', 'panel.output'].map((id) => commandItem(id))) },
      'separator',
      commandItem('notices.open'),
      commandItem('app.palette'),
      commandItem('app.theme', { icon: currentTheme() === 'light' ? 'moon' : 'sun' }),
      {
        label: 'app.menu.more',
        icon: 'settings',
        submenu: compactItems([commandItem('app.theme.system'), commandItem('app.fullscreen'), commandItem('app.lang.en', { icon: undefined }), commandItem('app.lang.zh', { icon: undefined }), 'separator', commandItem('app.keys')]),
      },
      { label: 'account.title', icon: 'user', submenu: compactItems(accountItems()) },
    ]),
    { sheet: true, title: t('app.menu'), align: 'end' },
  );
}

export function openZones(anchor: HTMLElement): void {
  openMenu(
    anchor,
    compactItems(zoneChoices().map((z) => commandItem('chart.zone', { arg: { zone: z.value }, label: z.label, keys: undefined }))),
    { align: 'end', sheet: true, title: t('app.zone') },
  );
}

/** Regular or extended hours, as in the chart's menus. */
export function openSessions(anchor: HTMLElement): void {
  const list = charts.active()?.info?.sessions ?? [];
  openMenu(anchor, compactItems(list.map((s) => commandItem('chart.session', { arg: { session: s }, label: sessionLabel(charts.active()?.info, s) }))), { align: 'end', title: t('cmd.session') });
}

import { chartTypes } from '../chart/types/registry';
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
import { isPhone } from '../ui/dom';
import { commandItem, compactItems, openMenu, type MenuItem } from '../ui/menu';
import './later-messages';
import './messages';
import { pinned, pinnedTypes, sortIntervals, togglePin, togglePinType } from './pins';

export const openLayouts = (anchor: HTMLElement): void => void import('../layout/picker').then((m) => m.openLayouts(anchor));
export const openFavorites = (anchor: HTMLElement): void => void import('../indicators/favorites-menu').then((m) => m.openFavoriteIndicators(anchor));
export const openArrangements = (anchor: HTMLElement): void => void import('../layout/picker').then((m) => m.openArrangements(anchor));

const ORDER = INTERVAL_GROUPS.flatMap((g) => g.items);

export function openIntervals(anchor: HTMLElement): void {
  const now = charts.active()?.tf;
  const phone = isPhone();
  // One that was typed is listed while it is shown, so that it can get a star. A phone has no buttons for those
  // with a star, so they come first there.
  const own = sortIntervals([...new Set([...pinned(), ...(now ? [now] : [])])].filter((tf) => phone || !ORDER.includes(tf)));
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
      ...INTERVAL_GROUPS.filter((g) => g.title !== 'time.seconds' || charts.active()?.info?.hasSeconds !== false).flatMap((g): Array<MenuItem | null> => [{ header: g.title }, ...g.items.map(row)]),
      // The status bar with these buttons is not on phones.
      ...(phone ? [{ header: 'nav.range' }, ...RANGES.map((r) => commandItem(`chart.range.${r.id}`, { icon: undefined }))] : []),
    ]),
    { sheet: true, title: t('app.interval').replace('…', '') },
  );
}

export function openChartTypes(anchor: HTMLElement): void {
  const items: Array<MenuItem | null> = [];
  let group = -1;
  for (const d of chartTypes()) {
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

/** Everything the top bar has no room for on a phone. */
export function openAppMenu(anchor: HTMLElement): void {
  const chart = { chart: charts.active() ?? undefined };
  openMenu(
    anchor,
    compactItems([
      commandItem('chart.settings', { arg: chart }),
      { label: 'ind.tpl', icon: 'template', run: () => openIndicatorTemplates(anchor) },
      commandItem('alert.create', { arg: chart }),
      commandItem('replay.toggle'),
      commandItem('paper.order'),
      commandItem('markets.open'),
      commandItem('chart.goTo', { arg: chart }),
      commandItem('edit.undo'),
      commandItem('edit.redo'),
      commandItem('chart.screenshot.save', { arg: chart }),
      'separator',
      { label: 'layout.menu', icon: 'folder', run: () => openLayouts(anchor) },
      { label: 'layout.arrangement', icon: 'layout', run: () => openArrangements(anchor) },
      commandItem('panel.news'),
      commandItem('panel.data'),
      commandItem('panel.hot'),
      commandItem('panel.scan'),
      commandItem('panel.calendar'),
      commandItem('panel.depth'),
      commandItem('panel.output'),
      'separator',
      ...viewItems(),
      commandItem('app.fullscreen'),
      commandItem('notices.open'),
      'separator',
      ...accountItems(),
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

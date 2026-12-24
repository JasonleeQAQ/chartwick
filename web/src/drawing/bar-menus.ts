import { charts } from '../chart/host';
import { commands } from '../core/commands';
import { contextMenus, type CommandEntry, type MenuContext, type MenuSection } from '../core/contextmenu';
import type { Unsub } from '../core/events';
import { panelEntry } from '../panels/registry';
import { drawingsOf } from './manager';
import { session } from './session';

/** A button of the bar at the left or of the favourites; its empty places name nothing. */
export interface DrawPlace {
  tool?: string;
  /** What the button runs when it is no tool */
  command?: string;
  /** In the bar of the favourites */
  favorites?: boolean;
}

export type BarEntries = Array<CommandEntry | 'separator'>;
const cmd = (name: string, look: Partial<CommandEntry> = {}): CommandEntry => ({ command: `drawing.${name}`, ...look });

export const magnetEntries = (): BarEntries => [cmd('magnet.weak'), cmd('magnet.strong'), 'separator', cmd('magnet.plots')];

export const hideEntries = (): BarEntries => [
  cmd('hideAll', { label: 'dr.hide.drawings' }),
  { command: 'indicator.hideAll', label: 'dr.hide.indicators', arg: { chart: charts.active() } },
  ...(commands.enabled('paper.hide') ? [{ command: 'paper.hide' }] : []),
  cmd('hideBoth'),
  'separator',
  cmd('showHidden'),
];

export const removeEntries = (): BarEntries => {
  const arg = { chart: charts.active() };
  const n = drawingsOf(arg.chart)?.removable().length ?? 0;
  return [
    cmd('removeAll', { arg, ...(n > 0 ? { label: n === 1 ? 'dr.removeOne' : 'dr.removeCount', vars: { n } } : {}), danger: true }),
    { command: 'indicator.removeAll', arg, danger: true },
    cmd('removeBoth', { arg, danger: true }),
    'separator',
    cmd('keepLocked'),
  ];
};

const favorite = (tool: string): CommandEntry =>
  cmd('favorite', { arg: { tool }, label: session.isFavorite(tool) ? 'dr.favorite.remove' : 'dr.favorite.add', icon: session.isFavorite(tool) ? 'star-on' : 'star', checked: false });

/** What was pressed first, then what holds for all drawings. */
function sections(x: MenuContext): MenuSection[] {
  const { tool, command, favorites } = (x.data ?? {}) as DrawPlace;
  const own: MenuSection = { id: 'tool', order: 10, items: tool ? [cmd(`tool.${tool}`), favorite(tool)] : [command !== undefined && { command }] };
  if (favorites) return [own, { id: 'bar', order: 90, items: [cmd('favbar.home'), cmd('favbar', { label: 'dr.favbar.hide', icon: 'eye-off', checked: false })] }];
  const rest = (...names: string[]): CommandEntry[] => names.map((n) => cmd(n)).filter((e) => e.command !== command && commands.enabled(e.command));
  return [
    own,
    { id: 'modes', order: 20, items: [{ label: 'dr.magnet', icon: 'magnet', submenu: magnetEntries() }, ...rest('keep', 'lockAll')] },
    { id: 'view', order: 30, items: [...rest('zoom', 'zoomBack', 'favbar'), panelEntry('objects')] },
    { id: 'all', order: 40, items: [{ label: 'dr.hideMenu', icon: 'eye', submenu: hideEntries() }, { label: 'dr.removeMenu', icon: 'trash', submenu: removeEntries() }] },
  ];
}

export const registerBarMenu = (): Unsub => contextMenus.register('draw.bar', sections);

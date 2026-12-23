import { charts } from '../chart/host';
import { CROSSHAIR_LINES } from '../chart/settings';
import { commands } from '../core/commands';
import { t } from '../core/i18n';
import { h } from '../ui/dom';
import { icon } from '../ui/icons';
import { commandItem, compactItems, openMenu, type MenuItem } from '../ui/menu';
import './drawing.css';
import { drawingsOf, type DrawingManager } from './manager';
import { openSymbols } from './picker';
import { GROUPS, tool, toolsOf, type ToolGroupId } from './registry';
import { session } from './session';

const active = (): DrawingManager | undefined => drawingsOf(charts.active());

/** Entry of a tool, with a star to keep it at hand. */
const toolItem = (id: string): MenuItem | null => {
  const fav = session.isFavorite(id);
  return commandItem(`drawing.tool.${id}`, {
    checked: session.tool === id,
    actions: [
      { icon: fav ? 'star-on' : 'star', title: t(fav ? 'dr.favorite.remove' : 'dr.favorite.add'), run: () => commands.run('drawing.favorite', { tool: id }) },
    ],
  });
};

function groupItems(group: ToolGroupId): MenuItem[] {
  const out: MenuItem[] = [];
  let section = '';
  for (const d of toolsOf(group)) {
    if (d.id === 'measure') continue;
    if (d.section !== section) out.push({ header: (section = d.section) });
    const item = toolItem(d.id);
    if (item) out.push(item);
  }
  return out;
}

const cursorItems = (): MenuItem[] => {
  const chart = charts.active();
  return compactItems([
    commandItem('drawing.cursor'),
    commandItem('drawing.eraser'),
    'separator',
    ...CROSSHAIR_LINES.map((lines) => chart && commandItem('chart.crosshair.lines', { arg: { chart, lines }, label: `set.crosshairLines.${lines}` })),
  ]);
};
const magnetItems = (): MenuItem[] => compactItems([commandItem('drawing.magnet.weak'), commandItem('drawing.magnet.strong'), 'separator', commandItem('drawing.magnet.plots')]);

const hideItems = (): MenuItem[] => {
  const c = charts.active();
  return compactItems([
    commandItem('drawing.hideAll', { label: 'dr.hide.drawings' }),
    commandItem('indicator.hideAll', { label: 'dr.hide.indicators', arg: { chart: c } }),
    commands.enabled('paper.hide') && commandItem('paper.hide'),
    commandItem('drawing.hideBoth'),
    'separator',
    commandItem('drawing.showHidden'),
  ]);
};

const removeItems = (): MenuItem[] => {
  const m = active();
  const n = m?.removable().length ?? 0;
  const arg = { chart: charts.active() };
  return compactItems([
    commandItem('drawing.removeAll', { arg, ...(n > 0 ? { label: t(n === 1 ? 'dr.removeOne' : 'dr.removeCount', { n }) } : {}), danger: true }),
    commandItem('indicator.removeAll', { arg, danger: true }),
    commandItem('drawing.removeBoth', { arg, danger: true }),
    'separator',
    commandItem('drawing.keepLocked'),
  ]);
};

/** All tools and modes as one menu: a sheet on phones. */
export function openPalette(anchor: HTMLElement): void {
  // One tap less for what is drawn again and again.
  const first = [...new Set([...session.favorites(), ...session.recentTools().slice(0, 3)])].map(toolItem);
  openMenu(
    anchor,
    compactItems([
      ...first,
      'separator',
      ...GROUPS.filter((g) => g !== 'icons' && toolsOf(g).length > 0).map((g): MenuItem => ({ label: `dr.group.${g}`, icon: tool(session.lastTool(g, toolsOf(g)[0].id))?.icon, submenu: () => groupItems(g) })),
      commandItem('drawing.symbols', { arg: { anchor } }),
      'separator',
      commandItem('drawing.tool.measure'),
      commandItem('drawing.eraser'),
      commandItem('drawing.zoom'),
      commandItem('drawing.zoomBack'),
      'separator',
      { label: 'dr.magnet', icon: 'magnet', submenu: magnetItems },
      commandItem('drawing.keep'),
      commandItem('drawing.lockAll'),
      { label: 'dr.hideMenu', icon: 'eye', submenu: hideItems },
      { label: 'dr.removeMenu', icon: 'trash', submenu: removeItems },
    ]),
    { sheet: true, title: t('dr.tools') },
  );
}

/** The bar at the left: one button per group with the tool used last, then the modes. */
export function createToolbar(host: HTMLElement): () => void {
  const marks: Array<() => void> = [];

  const make = (o: { name: string; tip(): string; keys?(): string | undefined; icon(): string; on(): boolean; click(el: HTMLElement): void; menu?(): MenuItem[]; open?(el: HTMLElement): void; title: string }): HTMLElement => {
    const btn = h('button', { type: 'button', class: 'draw-btn', data: { draw: o.name } });
    const open = (anchor: HTMLElement): void => o.open ? o.open(anchor) : void openMenu(anchor, o.menu?.() ?? [], { side: 'right', title: t(o.title), className: 'draw-flyout' });
    btn.addEventListener('click', () => o.click(btn));
    const wrap = h('div', { class: 'draw-slot' }, btn);
    if (o.menu || o.open) {
      const corner = h('button', { type: 'button', class: 'draw-more', 'aria-label': t(o.title), 'aria-haspopup': 'menu' }, icon('chevron-right'));
      corner.addEventListener('click', () => open(wrap));
      wrap.append(corner);
      btn.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        open(wrap);
      });
    }
    let shown = '';
    marks.push(() => {
      const name = o.icon();
      if (name !== shown) btn.replaceChildren(icon((shown = name)));
      btn.classList.toggle('active', o.on());
      btn.setAttribute('aria-pressed', String(o.on()));
      btn.setAttribute('aria-label', o.tip());
      btn.dataset.tip = o.tip();
      const keys = o.keys?.();
      if (keys) btn.dataset.tipKeys = keys;
      else delete btn.dataset.tipKeys;
    });
    return wrap;
  };

  const forCommand = (name: string, id: string, menu?: () => MenuItem[], look: { icon?: () => string } = {}): HTMLElement =>
    make({
      name,
      title: commands.get(id)?.title ?? id,
      tip: () => t(commands.get(id)?.title ?? id),
      keys: () => commands.get(id)?.keys?.[0],
      icon: look.icon ?? (() => commands.get(id)?.icon ?? ''),
      on: () => commands.get(id)?.checked?.() ?? false,
      click: () => commands.run(id),
      menu,
    });

  const forGroup = (g: ToolGroupId): HTMLElement => {
    const first = toolsOf(g).find((d) => d.id !== 'measure')?.id ?? '';
    const last = (): string => session.lastTool(g, first);
    return make({
      name: g,
      title: `dr.group.${g}`,
      tip: () => t(tool(last())?.title ?? ''),
      keys: () => tool(last())?.keys?.[0],
      icon: () => tool(last())?.icon ?? '',
      on: () => session.tool !== null && session.tool !== 'measure' && tool(session.tool)?.group === g,
      click: () => commands.run(`drawing.tool.${last()}`),
      // Symbols are chosen from a page of pictures, not from a list of names.
      ...(g === 'icons' ? { open: (el: HTMLElement) => openSymbols(el) } : { menu: () => groupItems(g) }),
    });
  };

  host.append(
    forCommand('cursor', 'drawing.cursor', cursorItems, { icon: () => (session.tool === 'eraser' ? 'draw-eraser' : 'draw-cursor') }),
    ...GROUPS.filter((g) => toolsOf(g).length > 0).map(forGroup),
    h('div', { class: 'draw-sep' }),
    forCommand('measure', 'drawing.tool.measure'),
    forCommand('zoom', 'drawing.zoom'),
    forCommand('zoomBack', 'drawing.zoomBack'),
    h('div', { class: 'draw-sep' }),
    forCommand('magnet', 'drawing.magnet', magnetItems, { icon: () => (session.magnetKind === 'strong' ? 'magnet-strong' : 'magnet') }),
    forCommand('keep', 'drawing.keep'),
    forCommand('lockAll', 'drawing.lockAll'),
    forCommand('hideAll', 'drawing.hideAll', hideItems),
    forCommand('favbar', 'drawing.favbar'),
    h('div', { class: 'draw-sep' }),
    make({ name: 'remove', title: 'dr.removeMenu', tip: () => t('dr.removeMenu'), icon: () => 'trash', on: () => false, click: (el) => void openMenu(el.parentElement ?? el, removeItems(), { side: 'right' }) }),
  );
  const zoomBack = host.querySelector<HTMLElement>('[data-draw="zoomBack"]')?.parentElement;
  const favbar = host.querySelector<HTMLElement>('[data-draw="favbar"]')?.parentElement;
  const mark = (): void => {
    marks.forEach((f) => f());
    if (zoomBack) zoomBack.hidden = !commands.enabled('drawing.zoomBack');
    if (favbar) favbar.hidden = session.favorites().length === 0;
  };
  mark();
  const off = [session.events.on('tool', mark), session.events.on('modes', mark)];
  return () => off.forEach((f) => f());
}

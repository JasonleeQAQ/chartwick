import type { ChartController } from '../chart/controller';
import type { Unsub } from '../core/events';
import { objectTree, type TreeDrop, type TreeItem } from '../panels/objecttree/tree';
import { drawingsOf, type DrawingManager } from './manager';
import type { Drawing } from './model';
import { tool } from './registry';
import { session } from './session';

const BARS = 'bars';

function items(c: ChartController): TreeItem[] {
  const m = drawingsOf(c);
  if (!m) return [];
  // The topmost drawing comes first, as in every program with layers.
  const out = m
    .list()
    .slice()
    .reverse()
    .map((d): TreeItem => {
      const ids = [d.id];
      const chosen = m.isSelected(d.id) && m.selected.length > 1;
      return {
        id: d.id,
        title: m.nameOf(d),
        icon: tool(d.tool)?.icon ?? 'pencil',
        pane: d.pane,
        visible: m.isShown(d),
        selected: m.isSelected(d.id),
        locked: Boolean(d.locked),
        group: d.group,
        menu: chosen ? { target: 'drawings', chart: c, pane: d.pane, ids: m.selected.slice() } : { target: 'drawing', chart: c, pane: d.pane, ids },
        arg: { chart: c, ids },
        hide: 'drawing.hide',
        lock: 'drawing.lock',
        remove: 'drawing.remove',
        copy: 'drawing.copy',
        cut: 'drawing.cut',
        paste: 'drawing.paste',
        open: 'drawing.settings',
        select: () => m.select(ids),
        rename: (name) => m.rename(d.id, name),
      };
    });
  for (const g of m.groups()) {
    const list = m.members(g.id);
    if (list.length === 0) continue;
    const ids = list.map((d) => d.id);
    const selected = ids.every(m.isSelected);
    // Chosen together with others, it is one of several, as a line is.
    const several = selected && m.selected.length > ids.length;
    out.push({
      id: g.id,
      isGroup: true,
      title: g.name,
      icon: 'folder',
      pane: list[0].pane,
      visible: list.some((d) => m.isShown(d)),
      selected,
      locked: list.every((d) => Boolean(d.locked)),
      group: g.parent,
      menu: { target: 'drawings', chart: c, pane: list[0].pane, ids: several ? m.selected.slice() : ids, data: several ? undefined : { group: g.id } },
      arg: { chart: c, ids },
      hide: 'drawing.hide',
      lock: 'drawing.lock',
      remove: 'drawing.remove',
      copy: 'drawing.copy',
      cut: 'drawing.cut',
      paste: 'drawing.paste',
      select: () => m.select(ids),
      rename: (name) => m.editGroup(g.id, { name: name.trim() || g.name }),
    });
  }
  return out;
}

/** Puts lines where they were dropped: into the group of that place, and into its layer. */
function drop(m: DrawingManager, dragged: string[], to: TreeDrop): void {
  const groups = new Set(m.groups().map((g) => g.id));
  const moving = dragged.flatMap((id) => (groups.has(id) ? m.members(id).map((d) => d.id) : [id]));
  const loose = dragged.filter((id) => !groups.has(id));
  const near = to.before ?? to.after ?? '';
  const target = m.get(near);
  const group = to.into ?? target?.group ?? m.groups().find((g) => g.id === near)?.parent;
  // A group cannot go into itself, nor into one that is inside it.
  const around = new Map(m.groups().map((g) => [g.id, g.parent]));
  for (let g = group; g; g = around.get(g)) if (g !== group && dragged.includes(g)) return;
  if (group && moving.some((id) => m.get(id)?.group === group) && dragged.includes(group)) return;
  m.c.undo.group('dr.do.order', () => {
    m.setGroup(loose, group);
    for (const id of dragged) if (groups.has(id) && id !== group) m.editGroup(id, { parent: group }, 'dr.do.group');
    const pane = to.pane;
    const away = moving.filter((id) => m.get(id)?.pane !== pane);
    if (away.length > 0) m.movePane(away, pane);
    const list = m.list().filter((d) => d.pane === pane);
    const split = list.findIndex((d) => d.z >= 0);
    const seq = list.map((d) => d.id);
    seq.splice(split < 0 ? seq.length : split, 0, BARS);
    const rest = seq.filter((id) => !moving.includes(id));
    const inside = (id: string): Drawing[] => m.members(id).filter((d) => !moving.includes(d.id));
    // The list shows the top first, the order here starts at the bottom.
    const above = to.before !== undefined;
    const anchor = target ? near : (above || to.into ? inside(to.into ?? near).at(-1) : inside(near)[0])?.id;
    const at = anchor ? rest.indexOf(anchor) + (above || to.into ? 1 : 0) : rest.length;
    const order = seq.filter((id) => moving.includes(id));
    m.applyOrder([...rest.slice(0, at), ...order, ...rest.slice(at)], BARS, 'dr.do.order');
  });
}

export const registerDrawingTree = (): Unsub =>
  objectTree.addSource({
    id: 'drawings',
    order: 20,
    items,
    watch: (c, changed) => {
      const off = [drawingsOf(c)?.events.on('changed', changed), session.events.on('selection', changed)];
      return () => off.forEach((f) => f?.());
    },
    selectMany: (c, ids) => {
      const m = drawingsOf(c);
      m?.select(ids.filter((id) => m.get(id)));
    },
    drop: (c, ids, to) => {
      const m = drawingsOf(c);
      if (m) drop(m, ids, to);
    },
  });

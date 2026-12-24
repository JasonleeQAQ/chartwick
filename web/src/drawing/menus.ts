import { indicatorsOf } from '../indicators/manager';
import { MAIN } from '../chart/panes';
import { DRAWING, DRAWING_TOUCH, shaped } from '../chart/menu-shape';
import { onMainScale, selectedTarget } from '../chart/target';
import { contextMenus, type ContextEntry, type MenuContext, type MenuSection } from '../core/contextmenu';
import { commands } from '../core/commands';
import type { Unsub } from '../core/events';
import { t } from '../core/i18n';
import { isTouch } from '../ui/dom';
import { readClip } from './clipboard';
import { panelEntry } from '../panels/registry';
import { canPin, type DrawArg } from './commands';
import { drawingsOf, type DrawingManager } from './manager';
import type { Drawing } from './model';
import { styleOf, tool, type ToolAction } from './registry';
import { session } from './session';
import { hasUserDefault, templates } from './templates';

const FONT_SIZES = [10, 12, 14, 16, 20, 24, 28, 32, 40];

type Look = Partial<ContextEntry>;
type Args = Partial<DrawArg> & { chart: unknown; ids: string[] };
const cmd = (name: string, arg: unknown, look: Look = {}): ContextEntry => ({ command: `drawing.${name}`, arg, ...look }) as ContextEntry;

/** Panes in words: the price chart, or what the first indicator in it is called. */
function paneName(m: DrawingManager, pane: string): string {
  if (pane === MAIN) return t('dr.pane.main');
  const im = indicatorsOf(m.c);
  const first = im?.list().find((i) => im.paneOf(i.key) === pane);
  return first && im ? im.title(first.key) : t('dr.pane.n', { n: m.c.panes.index(pane) + 1 });
}

function templateMenu(list: Drawing[], a: Args): ContextEntry | null {
  const id = list[0].tool;
  if (!list.every((d) => d.tool === id)) return null;
  const own = templates.of(id);
  const one = list.length === 1;
  return {
    label: 'dr.template',
    icon: 'template',
    submenu: [
      ...own.map((d) => cmd('template.apply', { ...a, template: d.id }, { label: d.data.name })),
      'separator',
      cmd('template.reset', a),
      one && !hasUserDefault(id) ? cmd('template.saveDefault', a) : cmd('template.clearDefault', a),
      ...(one ? [cmd('template.save', a)] : []),
      'separator',
      { label: 'dr.template.delete', submenu: own.map((d) => cmd('template.delete', { template: d.id }, { label: d.data.name })) },
    ],
  };
}

const orderMenu = (a: Args): ContextEntry => ({
  label: 'dr.order',
  icon: 'layers',
  submenu: (['front', 'back', 'forward', 'backward'] as const).map((to) =>
    cmd('order', { ...a, to }, { label: `dr.order.${to}`, icon: to === 'front' ? 'to-front' : to === 'back' ? 'to-back' : to === 'forward' ? 'arrow-up' : 'arrow-down' }),
  ),
});

const intervalMenu = (a: Args): ContextEntry => ({
  label: 'dr.intervals',
  icon: 'clock',
  submenu: (['currentAndAbove', 'currentAndBelow', 'current', 'all'] as const).map((mode) => cmd('intervals', { ...a, mode }, { label: `dr.intervals.${mode}` })),
});

const syncItems = (a: Args): ContextEntry[] => (['none', 'layout', 'global'] as const).map((mode) => cmd('sync', { ...a, mode }, { label: `dr.sync.${mode}` }));

const action = (a: ToolAction, arg: Args): ContextEntry =>
  a.submenu
    ? { label: a.label, icon: a.icon, submenu: a.submenu.map((s) => action(s, arg)) }
    : cmd('action', { ...arg, action: a.id }, { label: a.label, icon: a.icon, checked: a.checked });

/** What only some tools have, near the top of the menu. */
function special(m: DrawingManager, d: Drawing, a: Args, part?: string): Array<ContextEntry | null | false> {
  const def = tool(d.tool);
  const s = styleOf<Record<string, unknown>>(d);
  const ctx = m.context(d.pane);
  const levels = (ctx && d.pane === MAIN && def?.levels?.(d, ctx)) || [];
  const own = def?.editPart?.(d, part);
  const level = def?.points === 1 && def.axisPrices?.(d).length === 1;
  return [
    own ? cmd('text', { ...a, part }, { label: own.label ?? 'dr.table.edit' }) : null,
    Boolean(def?.text) && cmd('text', a, { label: def?.text === 'body' || d.text ? 'dr.text.edit' : 'dr.text.add' }),
    def?.group === 'icons' && cmd('symbol', a),
    ...(def?.menu?.(d, part) ?? []).map((x) => action(x, part ? { ...a, part } : a)),
    level && cmd('copyPrice', a, { vars: { price: ctx?.price(d.points[0].p) ?? '' } }),
    levels.length > 0 && {
      label: 'dr.copyLevel',
      icon: 'copy',
      submenu: levels.map(({ name, price }): ContextEntry => ({ command: 'price.copy', arg: { chart: m.c, price }, label: 'dr.copyLevel.of', vars: { name: t(name), price: m.c.formatPrice(price) } })),
    },
    Boolean(def?.stats) && cmd('copyStats', a),
    def?.points === 'path' && cmd('addPoint', a),
    def?.points === 'path' && a.at !== undefined && cmd('removePoint', a),
    'extendL' in s && cmd('extendL', a),
    'extendR' in s && cmd('extendR', a),
    'extendT' in s && cmd('extendT', a),
    'extendB' in s && cmd('extendB', a),
    canPin(d.tool) && cmd('pin', a),
    Boolean(def?.reanchor) && cmd('anchorAgain', a),
    d.tool === 'avwap' && cmd('asScript', a),
    // Only while it has not expired
    commands.enabled('drawing.payoff', a) && cmd('payoff', a),
    d.tool === 'image' && cmd('replaceImage', a),
  ];
}

/** Of more than three only the first and the prices stay in sight, so that the menu fits into a low window. */
function folded(items: Array<ContextEntry | null | false>): ContextEntry[] {
  const all = items.filter((i): i is ContextEntry => Boolean(i));
  if (all.length < 4) return all;
  const seen = all.filter((i, k) => k === 0 || ('submenu' in i && i.label === 'dr.copyLevel') || ('command' in i && i.command === 'drawing.payoff'));
  return [...seen, { label: 'dr.own', icon: 'pencil', submenu: all.filter((i) => !seen.includes(i)) }];
}

/** What was copied last, with how much it is */
function pasteItem(x: MenuContext): ContextEntry | null {
  const clip = readClip();
  return clip && cmd('paste', { chart: x.chart }, clip.items.length > 1 ? { label: 'dr.paste.n', vars: { n: clip.items.length } } : {});
}

/** One drawing: on the chart, behind ⋯ of the quick toolbar, or in the object tree. */
function single(m: DrawingManager, d: Drawing, x: MenuContext): MenuSection[] {
  const at = (x.data as { x?: number; y?: number; part?: string } | undefined) ?? {};
  const a: Args = { chart: m.c, ids: [d.id], ...(at.x !== undefined && at.y !== undefined ? { at: { x: at.x, y: at.y } } : {}) };
  const s = styleOf<Record<string, unknown>>(d);
  const panes = m.c.panes.ids();
  const toPanes = panes.some((p) => p !== d.pane) &&
    !tool(d.tool)?.screen &&
    !tool(d.tool)?.mainOnly && { label: 'dr.movePane', icon: 'panes', submenu: panes.filter((p) => p !== d.pane).map((toPane) => cmd('movePane', { ...a, toPane }, { label: paneName(m, toPane) })) };
  /** Its indicator has been taken away: it is seen nowhere until it is moved. */
  const lost = !panes.includes(d.pane);
  return [
    // A name of its own: the other one has its place under More.
    { id: 'lost', order: 5, items: [lost && toPanes && { ...toPanes, label: 'dr.movePane.lost' }] },
    { id: 'tool', order: 35, items: folded(special(m, d, a, at.part)) },
    {
      id: 'look',
      order: 60,
      items: [
        templateMenu([d], a),
        'dash' in s && { label: 'dr.lineStyle', submenu: (['solid', 'dashed', 'dotted'] as const).map((dash) => cmd('dash', { ...a, dash }, { label: `dr.dash.${dash}` })) },
        tool(d.tool)?.text === 'body' && { label: 'dr.fontSizes', submenu: FONT_SIZES.map((size) => cmd('fontSize', { ...a, size }, { label: String(size) })) },
        orderMenu(a),
        intervalMenu(a),
        !lost && toPanes,
      ],
    },
    { id: 'objects', order: 65, items: [!x.fromTree && panelEntry('objects'), x.fromTree && cmd('goTo', a), cmd('group', a), d.group !== undefined && cmd('leaveGroup', a)] },
    { id: 'copy', order: 75, items: [cmd('clone', a), cmd('cut', a), cmd('copy', a), x.fromTree && pasteItem(x), !x.fromTree && cmd('goTo', a)] },
    { id: 'sync', order: 80, items: syncItems(a) },
    {
      id: 'remove',
      order: 90,
      items: [
        x.fromTree && cmd('rename', a),
        cmd('lock', a, d.locked ? { label: 'dr.unlock', icon: 'unlock', checked: undefined } : { checked: undefined }),
        cmd('hide', a, d.hidden ? { label: 'dr.show', icon: 'eye' } : {}),
        cmd('remove', a, { danger: true }),
      ],
    },
    { id: 'settings', order: 100, items: [cmd('settings', a)] },
  ];
}

/** Several drawings, or a whole group of the object tree. */
function multi(m: DrawingManager, list: Drawing[], x: MenuContext): MenuSection[] {
  const { group, groups } = (x.data as { group?: string; groups?: string[] } | undefined) ?? {};
  const a: Args = { chart: m.c, ids: list.map((d) => d.id), ...(groups ? { groups } : {}) };
  const locked = list.every((d) => d.locked);
  const hidden = list.every((d) => d.hidden);
  return [
    { id: 'look', order: 60, items: [templateMenu(list, a), orderMenu(a), intervalMenu(a)] },
    {
      id: 'objects',
      order: 65,
      items: [!x.fromTree && panelEntry('objects'), cmd('group', group ? { ...a, groups: [group] } : a), group !== undefined && cmd('ungroup', { chart: m.c, group })],
    },
    { id: 'copy', order: 75, items: [cmd('clone', a), cmd('cut', { ...a, group }), cmd('copy', { ...a, group }), x.fromTree && pasteItem(x)] },
    { id: 'sync', order: 80, items: syncItems(a) },
    {
      id: 'remove',
      order: 90,
      items: [
        group !== undefined && cmd('rename', { chart: m.c, group }),
        cmd('lock', a, locked ? { label: 'dr.unlock', icon: 'unlock', checked: undefined } : { checked: undefined }),
        cmd('hide', a, hidden ? { label: 'dr.show', icon: 'eye' } : {}),
        cmd('remove', a, { danger: true }),
      ],
    },
    { id: 'settings', order: 100, items: [cmd('settings', a)] },
  ];
}

export function drawingSections(x: MenuContext): MenuSection[] {
  const m = drawingsOf(x.chart);
  const list = m?.many(x.ids ?? []) ?? [];
  if (!m || list.length === 0) return [];
  // The menu is about what it was opened on; that is selected, as a click would do.
  if (x.origin !== undefined && !list.every((d) => m.isSelected(d.id)) && list.some((d) => m.isShown(d))) m.select(list.filter((d) => m.isShown(d)).map((d) => d.id));
  return x.target === 'drawings' || list.length > 1 ? multi(m, list, x) : single(m, list[0], x);
}

/** The menu of what is selected on a chart */
export function selectionTarget(m: DrawingManager | undefined): Omit<MenuContext, 'x' | 'y' | 'origin'> | null {
  const list = m?.many(m.selected) ?? [];
  if (!m || list.length === 0) return null;
  const many = list.length > 1;
  return { target: many ? 'drawings' : 'drawing', chart: m.c, pane: list[0].pane, ids: list.map((d) => d.id), title: many ? t('dr.selected', { n: list.length }) : m.nameOf(list[0]) };
}

/** The value as the pane writes it */
const written = (x: MenuContext, price: number): string => (x.pane === undefined || x.pane === MAIN ? x.chart?.formatPrice(price) : drawingsOf(x.chart)?.context(x.pane)?.price(price)) ?? String(price);

/** Lines through the place the menu was opened at. */
function placeItems(x: MenuContext): ContextEntry[] {
  const c = x.chart;
  if (!c || c.data.length === 0) return [];
  const a = { chart: c, pane: x.pane ?? MAIN };
  const out: ContextEntry[] = [];
  if (x.price !== undefined && x.target !== 'chart.timeAxis' && onMainScale(x)) out.push(cmd('place', { ...a, tool: 'hline', price: x.price }, { label: 'dr.place.level', vars: { price: written(x, x.price) }, icon: 'draw-hline' }));
  if (x.time !== undefined && x.target !== 'chart.plus' && x.target !== 'chart.priceAxis') {
    // On a bar, as every line drawn by hand.
    const at = Math.round(c.time.timeToLogical(x.time) ?? 0);
    const time = c.data.bars[at]?.time ?? c.time.logicalToTime(at) ?? x.time;
    out.push(cmd('place', { ...a, tool: 'vline', time }, { label: 'dr.place.upright', vars: { time: c.formatTime(time) }, icon: 'draw-vline' }));
  }
  return out;
}

const removeLabel = (n: number): Look => ({ label: n === 1 ? 'dr.removeOne' : 'dr.removeCount', vars: { n }, danger: true });

export function registerDrawingMenus(): Unsub {
  const off = [
    contextMenus.register(['drawing', 'drawings'], drawingSections),
    ...(['drawing', 'drawings'] as const).map((target) => contextMenus.shape(target, (l) => shaped(isTouch() ? DRAWING_TOUCH : DRAWING, l))),
    selectedTarget((c) => selectionTarget(drawingsOf(c)), true),
    // The menu of an indicator selects it; as with a click, no drawing stays selected beside it, which Delete would take.
    contextMenus.register(['indicator', 'legend.indicator'], (x) => {
      if (x.origin !== undefined && session.selection.ids.length > 0) session.select(null, []);
      return [];
    }),
    contextMenus.register(['chart.empty', 'chart.pane', 'chart.series'], (x) => {
      const m = drawingsOf(x.chart);
      if (!m) return [];
      const a = { chart: x.chart };
      const list = m.list();
      const empty = x.target === 'chart.empty';
      return [
        { id: 'clipboard', order: 40, items: [pasteItem(x)] },
        {
          id: 'remove',
          order: 90,
          items: empty && list.length > 0
            ? [
                session.hideAll || list.some((d) => d.hidden) ? cmd('showHidden', a) : null,
                cmd('lockAll', a),
                cmd('hideAll', a),
                cmd('removeAll', a, removeLabel(m.removable().length)),
              ]
            : [],
        },
      ];
    }, { order: 10 }),
    contextMenus.register(['chart.empty', 'chart.pane', 'chart.plus', 'chart.priceAxis', 'chart.timeAxis'], (x) => [{ id: 'alert', order: 30, items: placeItems(x) }], { order: 60 }),
    contextMenus.register('objectTree.item', (x) => {
      const m = drawingsOf(x.chart);
      // On the empty part of the tree; lines have the menu of their object.
      if (!m || x.data) return [];
      const n = m.removable().length;
      const a = { chart: x.chart };
      return [
        { id: 'objects', order: 50, items: [m.list().some((d) => d.hidden) && cmd('showHidden', a), pasteItem(x)] },
        { id: 'remove', order: 90, items: [n > 0 && cmd('removeAll', a, removeLabel(n))] },
      ];
    }),
  ];
  return () => off.forEach((f) => f());
}

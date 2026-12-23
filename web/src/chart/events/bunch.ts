import { commands } from '../../core/commands';
import { contextMenus, type ContextEntry, type MenuContext } from '../../core/contextmenu';
import type { Unsub } from '../../core/events';
import { t } from '../../core/i18n';
import { menuTarget } from '../../ui/contextmenu';
import { h } from '../../ui/dom';
import { openPopover } from '../../ui/popover';
import { FONT } from '../theme';
import './events.css';
import './messages';

/** One of several marks that share a place on the chart. */
export interface BunchItem {
  sign: string;
  color: string;
  /** Not certain yet: drawn hollow */
  expected?: boolean;
  label: string;
  /** When it was */
  hint: string;
  /** What a right click on the mark alone would be about */
  menu: Omit<MenuContext, 'x' | 'y' | 'origin'>;
  /** What a click on it does */
  open(x: number, y: number): void;
}

/** Entries of the menu; all of them are in the list */
const MOST = 12;
/** Sections that say the same for each of them */
const SHARED = new Set(['look', 'settings']);

/** A mark that stands at a height of the chart: `dir` is where those of the same bar go on, `size` how far. */
export interface Stood {
  x: number;
  y: number;
  dir: 1 | -1;
  size: number;
}

/**
 * Marks at bars that would cover each other, together. The newest of them gives the place. More than `most`
 * on one bar are a bunch too. Those that have room stay as they are (`alone`).
 */
export function bunchStood<T extends Stood>(marks: readonly T[], width: number, most: number): { alone: T[]; bunches: T[][] } {
  const columns = new Map<string, T[]>();
  for (const m of marks) {
    const k = `${m.x}:${m.dir}`;
    const list = columns.get(k);
    if (list) list.push(m);
    else columns.set(k, [m]);
  }
  const groups: Array<{ first: T[]; all: T[]; joined: boolean }> = [];
  /** How far from the bar a column reaches */
  const reach = (list: readonly T[]): number => list.reduce((s, m) => s + m.size, 0);
  for (const list of [...columns.values()].sort((a, b) => b[0].x - a[0].x)) {
    const [m] = list;
    const near = groups.find(({ first: [f], first }) => {
      if (f.dir !== m.dir || f.x - m.x >= width) return false;
      const d = (m.y - f.y) * m.dir;
      return d < reach(first) && -d < reach(list);
    });
    if (near) {
      near.all.unshift(...list);
      near.joined = true;
    } else groups.push({ first: list, all: list.slice(), joined: false });
  }
  const many = (g: (typeof groups)[number]): boolean => g.joined || g.all.length > most;
  return { alone: groups.filter((g) => !many(g)).flatMap((g) => g.all), bunches: groups.filter(many).map((g) => g.all) };
}

/** Where the number of a bunch stands: at the bar of the newest. */
export function bunchMiddle(b: readonly Stood[]): { x: number; y: number } {
  const x = Math.max(...b.map((m) => m.x));
  const first = b.find((m) => m.x === x) as Stood;
  return { x, y: first.y + first.dir * 6 };
}

export const countText = (n: number): string => (n > 99 ? '99+' : String(n));

/** A number on a disc, with the rim of another behind it. */
export function drawCount(g: CanvasRenderingContext2D, at: { x: number; y: number }, n: number, look: { color: string; bg: string; expected?: boolean; on?: string }, r = 8): void {
  g.save();
  g.setLineDash([]);
  g.lineWidth = 1.5;
  g.strokeStyle = look.color;
  g.beginPath();
  g.arc(at.x + 2.5, at.y - 2.5, r, 0, Math.PI * 2);
  g.fillStyle = look.bg;
  g.fill();
  g.stroke();
  g.beginPath();
  g.arc(at.x, at.y, r, 0, Math.PI * 2);
  g.fillStyle = look.expected ? look.bg : look.color;
  g.fill();
  g.strokeStyle = look.on ?? (look.expected ? look.color : look.bg);
  g.stroke();
  g.fillStyle = look.expected ? look.color : '#ffffff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `600 ${n > 99 ? 8 : 10}px ${FONT}`;
  g.fillText(countText(n), at.x, at.y + 0.5);
  g.restore();
}

/** What a hit tester answers for a bunch. */
export const bunchTarget = (items: () => BunchItem[], n: number): { target: 'chart.marks'; data: () => BunchItem[]; title: string; cursor: string } => ({ target: 'chart.marks', data: items, title: t('ev.many', { n }), cursor: 'pointer' });

/** All of them, newest first; a click opens one, a right click has its menu. */
export function openBunch(items: readonly BunchItem[], x: number, y: number): void {
  let close = (): void => undefined;
  const rows = items.map((i) => {
    const el = h(
      'button',
      { type: 'button', class: 'mark-row', on: { click: () => (close(), i.open(x, y)) } },
      h('i', { style: i.expected ? { color: i.color, boxShadow: `inset 0 0 0 1.5px ${i.color}` } : { background: i.color } }, i.sign),
      h('span', null, i.label),
      h('time', null, i.hint),
    );
    menuTarget(el, () => i.menu);
    return el;
  });
  // What its menu does is about the chart: the list has served.
  const off = commands.events.on('ran', () => close());
  const pop = openPopover({ x, y }, h('div', { class: 'mark-list' }, h('div', { class: 'mark-head' }, t('ev.many', { n: items.length })), rows), { label: t('ev.many', { n: items.length }), transient: true, onClose: off });
  if (pop) close = pop.close;
  else off();
}

/** The menu of one of them, without what is about all. */
function own(x: MenuContext, i: BunchItem): ContextEntry {
  const submenu: Array<ContextEntry | 'separator'> = [];
  for (const s of contextMenus.sections({ ...x, ...i.menu })) {
    if (SHARED.has(s.id)) continue;
    if (submenu.length > 0) submenu.push('separator');
    for (const e of s.items) if (e) submenu.push(e);
  }
  return { label: i.label, hint: i.hint, submenu };
}

export function registerBunches(): Unsub {
  const itemsOf = (raw: unknown): BunchItem[] => (typeof raw === 'function' ? (raw as () => BunchItem[])() : []);
  const off = [
    commands.register({
      id: 'chart.marks.list',
      title: 'ev.list',
      category: 'chart',
      icon: 'list',
      hidden: true,
      when: (raw) => itemsOf((raw as { data?: unknown } | undefined)?.data).length > 0,
      run: (raw) => {
        const { data, x, y } = raw as { data: unknown; x: number; y: number };
        // Not before this command has ended, which would close it.
        setTimeout(() => openBunch(itemsOf(data), x, y));
      },
    }),
    contextMenus.register('chart.marks', (x) => {
      const items = itemsOf(x.data);
      if (items.length === 0) return [];
      return [
        { id: 'list', order: 10, items: [{ command: 'chart.marks.list', arg: { data: x.data, x: x.x, y: x.y } }] },
        { id: 'each', order: 20, items: items.slice(0, MOST).map((i) => own(x, i)) },
        ...contextMenus.sections({ ...x, ...items[0].menu }).filter((s) => SHARED.has(s.id)),
      ];
    }),
  ];
  return () => off.forEach((f) => f());
}

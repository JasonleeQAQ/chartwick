import { getLang } from '../../core/i18n';
import { h } from '../../ui/dom';
import { steps, svg } from './svg';

export interface Column {
  label: string;
  /** One for each series; null is not known */
  values: Array<number | null>;
  /** A guess: drawn hollow */
  faint?: boolean;
}

export interface Columns {
  el: HTMLElement;
  /** What the pointer is on, one for each column, over the whole height */
  slots: SVGElement[];
}

const RIGHT = 46;
const TOP = 6;
const BOTTOM = 16;

/** '2026-09-26' → "Sep ’26" */
export function monthOf(date: string, back = 0): string {
  const d = new Date(Date.parse(date) - back * 86_400_000);
  const year = String(d.getUTCFullYear()).slice(2);
  return getLang() === 'zh' ? `${year}/${d.getUTCMonth() + 1}` : `${d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })} ’${year}`;
}
/** Some periods end in the first days of the next month. */
export const quarterText = (end: string): string => monthOf(end, 7);
export const yearText = (end: string): string => String(new Date(Date.parse(end) - 7 * 86_400_000).getUTCFullYear());

/**
 * Columns next to each other from a common zero, or dots at their height. `pick` runs with the
 * column under the pointer, and with null when that leaves.
 */
export function columns(list: Column[], o: { width: number; height: number; classes: string[]; format(v: number): string; dots?: boolean; labels?: boolean; name: string; pick?(n: number | null): void }): Columns {
  const bottom = o.labels === false ? 4 : BOTTOM;
  const all = list.flatMap((c) => c.values.filter((v) => v !== null));
  let [min, max] = [Math.min(...all), Math.max(...all)];
  if (o.dots) {
    const room = (max - min || Math.abs(max) || 1) * 0.15;
    [min, max] = [min - room, max + room];
  } else [min, max] = [Math.min(0, min), Math.max(0, max)];
  if (!(max > min)) max = min + 1;
  const y = (v: number): number => TOP + ((max - v) / (max - min)) * (o.height - TOP - bottom);
  const inner = o.width - RIGHT;
  const slot = inner / Math.max(1, list.length);
  const size = o.classes.length;
  const bar = Math.max(2, Math.min(18, (slot * 0.72) / (o.dots ? 1 : size)));
  // As many labels as have room
  const every = Math.ceil(44 / slot);
  const slots: SVGElement[] = [];
  const groups = list.map((c, i) => {
    const mid = slot * (i + 0.5);
    const hit = svg('rect', { x: (slot * i).toFixed(1), y: '0', width: slot.toFixed(1), height: String(o.height), class: 'dt-hit' });
    const marks = c.values.flatMap((v, k) => {
      if (v === null) return [];
      const cls = `${o.classes[k]}${c.faint ? ' faint' : ''}`;
      if (o.dots) return [svg('circle', { cx: mid.toFixed(1), cy: y(v).toFixed(1), r: '4.5', class: cls })];
      const [a, b] = [y(Math.max(0, v)), y(Math.min(0, v))];
      return [svg('rect', { x: (mid + (k - size / 2) * bar + 0.5).toFixed(1), y: a.toFixed(1), width: Math.max(1, bar - 1).toFixed(1), height: Math.max(1, b - a).toFixed(1), rx: '1', class: cls })];
    });
    const text = o.labels !== false && (list.length - 1 - i) % every === 0 ? [svg('text', mid < 20 ? { x: '0', y: String(o.height - 4) } : { x: mid.toFixed(1), y: String(o.height - 4), 'text-anchor': 'middle' }, c.label)] : [];
    const g = svg('g', { class: 'dt-col' }, hit, ...marks, ...text);
    g.addEventListener('pointerenter', () => o.pick?.(i));
    slots.push(g);
    return g;
  });
  const picture = svg(
    'svg',
    { viewBox: `0 0 ${o.width} ${o.height}`, width: String(o.width), height: String(o.height), class: 'dt-columns', role: 'img', 'aria-label': o.name },
    ...steps(min, max, o.height > 90 ? 4 : 2).flatMap((v) => [
      svg('line', { x1: '0', x2: String(inner), y1: y(v).toFixed(1), y2: y(v).toFixed(1), class: v === 0 ? 'dt-zero' : 'dt-grid' }),
      svg('text', { x: String(inner + 4), y: (y(v) + 3.5).toFixed(1) }, o.format(v)),
    ]),
    ...groups,
  );
  picture.addEventListener('pointerleave', () => o.pick?.(null));
  return { el: h('div', { class: 'dt-picture' }, picture), slots };
}

/** The names of the series with their colours, and room for what the pointer is on. */
export function legend(series: Array<{ cls: string; text: string }>): HTMLElement {
  return h('div', { class: 'dt-legend' }, series.map((s) => h('span', null, h('i', { class: s.cls }), s.text)));
}

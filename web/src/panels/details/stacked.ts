import { h } from '../../ui/dom';
import type { Columns } from './columns';
import { steps, svg } from './svg';

export interface Piece {
  cls: string;
  from: number;
  to: number;
}
export interface Stack {
  label: string;
  pieces: Piece[];
  /** What all of it comes to; a mark at its height */
  total: number | null;
  /** The company has divided itself anew before this one. */
  fresh?: boolean;
  faint?: boolean;
}

const RIGHT = 46;
const TOP = 8;
const BOTTOM = 16;

/** Columns of pieces on top of each other, those below zero hanging from it. `pieces` are the marks of each column in the order given. */
export function stacks(list: Stack[], o: { width: number; height: number; format(v: number): string; name: string; pick?(n: number | null): void }): Columns & { pieces: SVGElement[][] } {
  const all = list.flatMap((s) => [...s.pieces.flatMap((p) => [p.from, p.to]), s.total ?? 0]);
  const min = Math.min(0, ...all);
  let max = Math.max(0, ...all);
  if (!(max > min)) max = min + 1;
  const y = (v: number): number => TOP + ((max - v) / (max - min)) * (o.height - TOP - BOTTOM);
  const inner = o.width - RIGHT;
  const slot = inner / Math.max(1, list.length);
  const bar = Math.max(4, Math.min(38, slot * 0.68));
  const every = Math.ceil(44 / slot);
  const pieces: SVGElement[][] = [];
  const slots = list.map((s, i) => {
    const mid = slot * (i + 0.5);
    const left = (mid - bar / 2).toFixed(1);
    const marks = s.pieces.map((p) => {
      const [a, b] = [y(Math.max(p.from, p.to)), y(Math.min(p.from, p.to))];
      // A gap of the surface between two, unless there is nothing left of the piece
      const gap = b - a > 3 ? 1.5 : 0;
      return svg('rect', { x: left, y: a.toFixed(1), width: bar.toFixed(1), height: Math.max(0.5, b - a - gap).toFixed(1), rx: gap ? '1.5' : '0', class: `dt-piece ${p.cls}${s.faint ? ' faint' : ''}` });
    });
    pieces.push(marks);
    const text = (list.length - 1 - i) % every === 0 ? [svg('text', mid < 20 ? { x: '0', y: String(o.height - 4) } : { x: mid.toFixed(1), y: String(o.height - 4), 'text-anchor': 'middle' }, s.label)] : [];
    const g = svg(
      'g',
      { class: 'dt-col' },
      svg('rect', { x: (slot * i).toFixed(1), y: '0', width: slot.toFixed(1), height: String(o.height), class: 'dt-hit' }),
      ...marks,
      ...(s.total === null ? [] : [svg('line', { x1: (mid - bar / 2 - 3).toFixed(1), x2: (mid + bar / 2 + 3).toFixed(1), y1: y(s.total).toFixed(1), y2: y(s.total).toFixed(1), class: 'dt-total' })]),
      ...(s.fresh && i > 0 ? [svg('line', { x1: (slot * i).toFixed(1), x2: (slot * i).toFixed(1), y1: '0', y2: String(o.height - BOTTOM), class: 'dt-fresh' })] : []),
      ...text,
    );
    g.addEventListener('pointerenter', () => o.pick?.(i));
    return g;
  });
  const picture = svg(
    'svg',
    { viewBox: `0 0 ${o.width} ${o.height}`, width: String(o.width), height: String(o.height), class: 'dt-columns dt-stacks', role: 'img', 'aria-label': o.name },
    ...steps(min, max, 4).flatMap((v) => [
      svg('line', { x1: '0', x2: String(inner), y1: y(v).toFixed(1), y2: y(v).toFixed(1), class: v === 0 ? 'dt-zero' : 'dt-grid' }),
      svg('text', { x: String(inner + 4), y: (y(v) + 3.5).toFixed(1) }, o.format(v)),
    ]),
    ...slots,
  );
  picture.addEventListener('pointerleave', () => o.pick?.(null));
  return { el: h('div', { class: 'dt-picture' }, picture), slots, pieces };
}

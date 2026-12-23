import { getLang, t } from '../../core/i18n';
import { steps, svg } from '../../panels/details/svg';
import { h } from '../../ui/dom';

export type Mode = 'above' | 'moves' | 'ends';
export const MODES: readonly Mode[] = ['above', 'moves', 'ends'];
export const SPANS = [20, 50, 200] as const;

/** One group over a year, as the server gives it */
export interface Course {
  group: string;
  days: string[];
  up: number[];
  down: number[];
  high: number[];
  low: number[];
  above20: Array<number | null>;
  above50: Array<number | null>;
  above200: Array<number | null>;
}

const PAD = { left: 4, right: 40, top: 8, bottom: 18 };

/** Runs of points without a gap, for a line each */
export function runs(values: ReadonlyArray<number | null>): Array<Array<[number, number]>> {
  const out: Array<Array<[number, number]>> = [];
  let open: Array<[number, number]> | null = null;
  values.forEach((v, i) => {
    if (v === null) open = null;
    else if (open) open.push([i, v]);
    else out.push((open = [[i, v]]));
  });
  return out;
}

/** The places where a month begins, but none right at the left */
export const monthStarts = (days: readonly string[]): number[] => days.flatMap((d, i) => (i > 0 && d.slice(0, 7) !== days[i - 1].slice(0, 7) ? [i] : []));

const monthText = (day: string): string => (getLang() === 'zh' ? `${Number(day.slice(5, 7))}月` : new Date(`${day}T00:00:00Z`).toLocaleString('en-US', { month: 'short', timeZone: 'UTC' }));

const share = (v: number | null): string => (v === null ? '—' : `${v.toFixed(1)}%`);

/** The course as lines or bars. What is under the pointer, else the last day, is told in the line above it. */
export function drawCourse(c: Course, mode: Mode, width: number, height: number, label: string): HTMLElement {
  const n = c.days.length;
  const [ups, downs] = mode === 'ends' ? [c.high, c.low] : [c.up, c.down];
  const [min, max] = mode === 'above' ? [0, 100] : [-Math.max(1, ...downs), Math.max(1, ...ups)];
  const inner = width - PAD.left - PAD.right;
  const slot = inner / n;
  const x = (i: number): number => PAD.left + (i + 0.5) * slot;
  const y = (v: number): number => PAD.top + ((max - v) / (max - min)) * (height - PAD.top - PAD.bottom);
  const at = (v: number): string => v.toFixed(1);
  const bars = (values: readonly number[], sign: 1 | -1): SVGElement => {
    const wide = Math.max(0.6, slot - (slot > 4 ? 2 : slot * 0.3));
    return svg('path', { class: sign > 0 ? 'br-up' : 'br-down', d: values.map((v, i) => (v > 0 ? `M${at(x(i) - wide / 2)} ${at(y(0))}V${at(y(sign * v))}h${wide.toFixed(2)}V${at(y(0))}z` : '')).join('') });
  };
  const months = monthStarts(c.days);
  const every = Math.ceil((months.length * 34) / inner);
  const cross = svg('line', { y1: String(PAD.top), y2: String(height - PAD.bottom), class: 'br-cross', visibility: 'hidden' });
  const picture = svg(
    'svg',
    { viewBox: `0 0 ${width} ${height}`, width: String(width), height: String(height), class: 'br-chart', role: 'img', tabindex: '0', 'aria-label': label },
    ...(mode === 'above' ? [0, 25, 50, 75, 100] : steps(min, max, 4)).flatMap((v) => [
      svg('line', { x1: String(PAD.left), x2: String(width - PAD.right), y1: at(y(v)), y2: at(y(v)), class: 'br-grid' }),
      svg('text', { x: String(width - PAD.right + 5), y: at(y(v) + 3.5) }, mode === 'above' ? `${v}%` : String(Math.abs(v))),
    ]),
    ...months.filter((_, k) => k % every === 0).map((i) => svg('text', { x: at(x(i)), y: String(height - 4), 'text-anchor': x(i) > width - PAD.right - 16 ? 'end' : 'start' }, monthText(c.days[i]))),
    ...(mode === 'above'
      ? SPANS.flatMap((span, k) => runs(c[`above${span}`]).map((run) => svg('polyline', { class: `br-line br-${k + 1}`, points: run.map(([i, v]) => `${at(x(i))},${at(y(v))}`).join(' ') })))
      : [bars(ups, 1), bars(downs, -1)]),
    cross,
  );

  const told = h('div', { class: 'br-told', 'aria-live': 'polite' });
  const key = (cls: string, name: string, value: string): HTMLElement => h('span', { class: 'br-key' }, h('i', { class: cls }), name, h('b', null, value));
  const tell = (i: number): void => {
    told.replaceChildren(
      h('span', { class: 'br-day' }, c.days[i]),
      ...(mode === 'above'
        ? SPANS.map((span, k) => key(`br-${k + 1}`, t('mkt.br.line', { n: span }), share(c[`above${span}`][i])))
        : [key('br-up', t(mode === 'ends' ? 'mkt.br.col.high' : 'mkt.br.up'), String(ups[i])), key('br-down', t(mode === 'ends' ? 'mkt.br.col.low' : 'mkt.br.down'), String(downs[i]))]),
    );
  };
  let shown = n - 1;
  const show = (i: number | null): void => {
    shown = Math.min(n - 1, Math.max(0, i ?? n - 1));
    if (i !== null) for (const k of ['x1', 'x2']) cross.setAttribute(k, at(x(shown)));
    cross.setAttribute('visibility', i === null ? 'hidden' : 'visible');
    tell(shown);
  };
  picture.addEventListener('pointermove', (ev) => {
    const box = picture.getBoundingClientRect();
    show(Math.floor((((ev.clientX - box.left) / box.width) * width - PAD.left) / slot));
  });
  picture.addEventListener('pointerleave', () => show(null));
  picture.addEventListener('blur', () => show(null));
  picture.addEventListener('keydown', (ev) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[ev.key];
    if (!step) return;
    ev.preventDefault();
    ev.stopPropagation();
    show(shown + step);
  });
  tell(shown);
  return h('div', null, told, picture);
}

import { svg } from '../../panels/details/svg';

/** A short piece of a line as it is drawn, in front of its name */
export function sample(of: { color: string; dash: readonly number[] }): SVGElement {
  const line = svg('line', { x1: '1', x2: '27', y1: '5', y2: '5', 'stroke-width': '2.5', ...(of.dash.length ? { 'stroke-dasharray': of.dash.join(' ') } : {}) });
  line.style.stroke = `var(${of.color})`;
  return svg('svg', { class: 'gr-sample', width: '28', height: '10', viewBox: '0 0 28 10', 'aria-hidden': 'true' }, line);
}

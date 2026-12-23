import { svg } from '../../panels/details/svg';
import { pointsOf } from '../markets/line';

const [W, H] = [84, 22];
/** A small history without a colour for up and down: more of a figure is not better or worse. */
export const spark = (values: readonly number[]): SVGElement | string =>
  values.length < 2 ? '' : svg('svg', { viewBox: `0 0 ${W} ${H}`, width: String(W), height: String(H), class: 'mk-line ec-spark', 'aria-hidden': 'true' }, svg('polyline', { points: pointsOf(values, W, H) }));

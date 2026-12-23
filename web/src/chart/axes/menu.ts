import type { ChartController } from '../controller';
import { t } from '../../core/i18n';
import type { Side } from '../scales';
import './messages';

export interface AxisChoice {
  scale: 'none';
  axis: string;
  label: string;
}

const nameOf = (axis: string): string => t(`axes.${axis.slice(0, -1) as Side}`, { n: axis.slice(-1) });

/** Further scales of a pane to pin something to: those there are, and a new one at each edge that has its own already. */
export function axisChoices(c: ChartController, pane: string, now = ''): AxisChoice[] {
  const { scales } = c;
  const there = scales.furthers().filter((f) => f.pane === pane);
  const alone = (side: Side): boolean => there.some((f) => f.axis === now && f.side === side && f.names.length === 1);
  const sides: Side[] = scales.hasSecond(pane) || there.some((f) => f.side === scales.secondSide()) ? [scales.side(), scales.secondSide()] : [scales.side()];
  return [
    ...there.map((f) => ({ axis: f.axis, label: nameOf(f.axis) })),
    // One that is alone on its axis would only get the same again.
    ...sides.filter((s) => !alone(s)).flatMap((s) => ((axis) => (axis ? [{ axis, label: t(`axes.new.${s}`) }] : []))(scales.newAxis(pane, s))),
  ].map((x) => ({ scale: 'none', ...x }));
}

/** One field of a form for scale and axis: `none:right2`. */
export const pinValue = (scale: string, axis: string | undefined): string => (scale === 'none' && axis ? `none:${axis}` : scale);
export function readPin<T extends string>(v: unknown): { scale: T; axis: string } {
  const [scale, axis = ''] = String(v).split(':');
  return { scale: scale as T, axis };
}
export const pinChoices = (c: ChartController, pane: string, now?: string): Array<{ value: string; label: string }> =>
  axisChoices(c, pane, now).map((x) => ({ value: pinValue('none', x.axis), label: x.label }));

export const axisName = (axis: string): string => nameOf(axis);

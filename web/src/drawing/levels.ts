import type { OptionSpec, Values } from '../ui/options';
import { withAlpha } from '../ui/color';

export interface Level {
  on: boolean;
  /** Value */
  v: number;
  /** Colour */
  c: string;
}

/** Levels live in an object (`l0`, `l1`, …) so that option paths such as 'levels.l3.v' reach them. */
export type Levels = Record<string, Level>;

const HUES = ['#787b86', '#f23645', '#ff9800', '#4caf50', '#089981', '#00bcd4', '#787b86', '#2962ff', '#f23645', '#9c27b0', '#e91e63'];

/** [value, on, colour?] → levels; colours repeat when missing. */
export function makeLevels(list: ReadonlyArray<readonly [number, boolean, string?]>): Levels {
  return Object.fromEntries(list.map(([v, on, c], i) => [`l${i}`, { on, v, c: c ?? HUES[i % HUES.length] }]));
}

/** One row per level: on/off, value, colour. */
export const levelProps = (levels: Levels, o: { key?: string; group?: string; value?: boolean } = {}): OptionSpec[] => {
  const key = o.key ?? 'levels';
  return Object.entries(levels).flatMap(([id, l]): OptionSpec[] => [
    { key: `${key}.${id}.on`, label: o.value === false ? String(l.v) : 'dr.level', kind: 'bool', group: o.group ?? 'dr.levels' },
    { key: `${key}.${id}.v`, label: 'dr.level.value', kind: 'number', step: 0.001, inline: true },
    { key: `${key}.${id}.c`, label: 'dr.color', kind: 'color', opacity: true, inline: true },
  ]);
};

/** Levels in use, by rising value. */
export const activeLevels = (levels: Levels): Level[] =>
  Object.values(levels)
    .filter((l) => l.on && Number.isFinite(l.v))
    .sort((a, b) => a.v - b.v);

/** All levels in one colour, when the user wants that. */
export const levelColor = (l: Level, s: { oneColor?: boolean; color?: string }): string =>
  s.oneColor && s.color ? s.color : l.c;

/** `opacity` in percent, as the settings show it. */
export const tint = (color: string, opacity: number): string => withAlpha(color, Math.max(0, Math.min(100, opacity)) / 100);

export const levelText = (v: number): string => String(Number(v.toFixed(4)));

export const fillLevelDefaults = (opacity = 15): Values => ({ fill: true, opacity });
export const fillLevelProps: OptionSpec[] = [
  { key: 'fill', label: 'dr.background', kind: 'bool' },
  { key: 'opacity', label: 'dr.opacity', kind: 'range', min: 0, max: 100, inline: true, when: (v) => v.fill === true },
];
